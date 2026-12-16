import { lstatSync, mkdirSync, rmdirSync, unlinkSync } from 'node:fs';
import { createConnection, createServer, type Socket } from 'node:net';
import path from 'node:path';
import { MAX_RESPONSE_BYTES } from '../mcp/tools.js';

export const REQUEST_BYTES = 1024;
export const READ_TIMEOUT_MS = 2_000;
const RESPONSE_BYTES = MAX_RESPONSE_BYTES + 512;
const MAX_CONNECTIONS = 16;
const windows = process.platform === 'win32';

export type ReadFrame = (frame: Buffer) => Promise<string>;
export interface ReadEndpoint { close(): void }

// Use a short path even if OUTOFORDER_HOME is deeply nested. The job-derived
// name is never reused. Only the owning UID can traverse the directory.
const socketDir = (name: string) => path.join('/tmp', name);
const unixSocket = (name: string) => path.join(socketDir(name), 'read.sock');
export const readAddress = (name: string) => windows ? `\\\\.\\pipe\\${name}` : unixSocket(name);

function privateDir(dir: string) {
  const info = lstatSync(dir);
  return info.isDirectory() && info.uid === process.geteuid?.() && (info.mode & 0o777) === 0o700;
}

export function removeStaleReadSocket(name: string) {
  if (windows) return; // Windows removes the pipe when its owning helper exits.
  const dir = socketDir(name);
  try {
    if (!privateDir(dir)) return;
    const file = unixSocket(name);
    try {
      if (!lstatSync(file).isSocket()) return;
      unlinkSync(file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    rmdirSync(dir);
  } catch { /* a closed, absent or unowned endpoint needs no cleanup */ }
}

function receive(socket: Socket, limit: number, onFrame: (line: Buffer) => void) {
  const chunks: Buffer[] = [];
  let size = 0;
  const onData = (chunk: Buffer) => {
    const end = chunk.indexOf(10);
    size += end < 0 ? chunk.length : end;
    if (size > limit || (end >= 0 && end !== chunk.length - 1)) {
      socket.destroy();
      return;
    }
    if (end < 0) {
      chunks.push(chunk);
      return;
    }
    socket.off('data', onData);
    socket.pause();
    chunks.push(chunk.subarray(0, end));
    onFrame(Buffer.concat(chunks, size));
  };
  socket.on('data', onData);
}

export async function listenUnix(name: string, read: ReadFrame): Promise<ReadEndpoint> {
  const dir = socketDir(name);
  mkdirSync(dir, { mode: 0o700 });
  const clients = new Set<Socket>();
  const server = createServer(socket => {
    clients.add(socket);
    const timer = setTimeout(() => socket.destroy(), READ_TIMEOUT_MS);
    socket.on('error', () => socket.destroy());
    socket.once('close', () => { clearTimeout(timer); clients.delete(socket); });
    receive(socket, REQUEST_BYTES, frame => {
      void read(frame).then(reply => { if (!socket.destroyed) socket.end(reply); });
    });
  });
  server.maxConnections = MAX_CONNECTIONS;
  const close = () => {
    server.close();
    for (const socket of clients) socket.destroy();
    removeStaleReadSocket(name);
  };
  try {
    if (!privateDir(dir)) throw new Error('coordinator socket directory is not private');
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(unixSocket(name), resolve);
    });
    return { close };
  } catch (error) {
    close();
    throw error;
  }
}

export function exchangeReadFrame(name: string, request: string, signal?: AbortSignal): Promise<Buffer | undefined> {
  if (signal?.aborted) return Promise.resolve(undefined);
  const address = readAddress(name);
  if (!windows) {
    try {
      if (!privateDir(socketDir(name)) || !lstatSync(address).isSocket()) return Promise.resolve(undefined);
    } catch { return Promise.resolve(undefined); }
  }
  return new Promise(resolve => {
    const socket = createConnection(address);
    const timer = setTimeout(() => socket.destroy(), READ_TIMEOUT_MS);
    const abort = () => socket.destroy();
    signal?.addEventListener('abort', abort, { once: true });
    socket.on('error', abort);
    socket.on('end', abort);
    socket.once('close', () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      resolve(undefined);
    });
    socket.once('connect', () => { socket.write(request); });
    receive(socket, RESPONSE_BYTES, line => {
      resolve(line);
      if (windows) { socket.end('\n'); socket.resume(); }
      else socket.destroy();
    });
  });
}
