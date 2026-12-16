import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { ErrorCode, InitializeRequestSchema, JSONRPCMessageSchema, ListToolsRequestSchema, type JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js';
import type { Readable, Writable } from 'node:stream';

const MAX_LINE_BYTES = 1024 * 1024;
const MAX_WIRE_BYTES = 256 * 1024;
const WIRE_ERRORS = new Map<number, string>([
  [ErrorCode.ParseError, 'parse error'],
  [ErrorCode.InvalidRequest, 'invalid request'],
  [ErrorCode.MethodNotFound, 'method not found'],
  [ErrorCode.InvalidParams, 'invalid params'],
  [ErrorCode.InternalError, 'internal error'],
]);

/** SDK stdio framing with recoverable per-line limits and explicit EOF handling. */
export class StdioTransport implements Transport {
  onmessage?: Transport['onmessage'];
  onclose?: Transport['onclose'];
  failed = false;

  #resolveEnd!: () => void;
  readonly ended = new Promise<void>(resolve => { this.#resolveEnd = resolve; });
  readonly #line = Buffer.alloc(MAX_LINE_BYTES + 1); // Allow CR in the CRLF delimiter.
  readonly #decoder = new TextDecoder('utf-8', { fatal: true });
  #length = 0;
  #discard = false;
  #closed = false;
  #protocolVersion: string | undefined;

  constructor(private readonly input: Readable, private readonly output: Writable) {}

  async start(): Promise<void> {
    if (this.input.destroyed || this.output.destroyed) {
      await this.close();
      return;
    }
    this.input.on('error', this.#onError).once('close', this.#onClose).once('end', this.#onEnd);
    this.output.on('error', this.#onError).once('close', this.#onClose);
    if (this.input.readableEnded) this.#onEnd();
    else this.input.on('data', this.#onData);
  }

  readonly #onEnd = () => { this.#resolveEnd(); };
  readonly #onClose = () => {
    if (!this.input.readableEnded || this.output.destroyed) void this.close();
  };
  readonly #onError = (error: NodeJS.ErrnoException) => {
    this.failed = error.code !== 'EPIPE' && error.code !== 'ECONNRESET';
    void this.close();
  };

  readonly #onData = (chunk: Buffer) => {
    let start = 0;
    while (!this.#closed && start < chunk.length) {
      const newline = chunk.indexOf(10, start);
      const end = newline < 0 ? chunk.length : newline;
      const length = end - start;
      if (!this.#discard) {
        const size = this.#length + length;
        const trailingCR = (length ? chunk[end - 1] : this.#line[this.#length - 1]) === 13;
        if (size > MAX_LINE_BYTES + Number(trailingCR)) {
          this.#discard = true;
          this.#reject(ErrorCode.InvalidRequest, 'message too large');
        } else {
          chunk.copy(this.#line, this.#length, start, end);
          this.#length = size;
          if (newline >= 0) this.#receive(size - Number(trailingCR));
        }
      }
      if (newline < 0) return;
      this.#length = 0;
      this.#discard = false;
      start = newline + 1;
    }
  };

  #receive(size: number): void {
    let raw: unknown;
    try {
      const line = this.#decoder.decode(this.#line.subarray(0, size));
      if (!line.trim()) return;
      raw = JSON.parse(line);
    } catch {
      this.#reject(ErrorCode.ParseError, 'parse error');
      return;
    }
    const parsed = JSONRPCMessageSchema.safeParse(raw);
    if (!parsed.success ||
        ('id' in parsed.data && typeof parsed.data.id === 'string' && parsed.data.id.length > 200) ||
        ('method' in parsed.data && parsed.data.method.length > 100)) {
      this.#reject(ErrorCode.InvalidRequest, 'invalid request');
      return;
    }
    const message = parsed.data;
    if ('method' in message && 'id' in message) {
      const schema = message.method === 'initialize' ? InitializeRequestSchema
        : message.method === 'tools/list' ? ListToolsRequestSchema : undefined;
      if (schema && !schema.safeParse(message).success) {
        this.#write(JSON.stringify({
          jsonrpc: '2.0', id: message.id, error: { code: ErrorCode.InvalidParams, message: 'invalid params' },
        }) + '\n');
        return;
      }
    }
    this.onmessage?.(message);
  }

  #reject(code: ErrorCode, message: string): void {
    // MCP permits omitting the request ID when it cannot be established.
    this.#write(JSON.stringify({ jsonrpc: '2.0', error: { code, message } }) + '\n');
  }

  send(message: JSONRPCMessage): Promise<void> {
    const { jsonrpc } = message;
    let frame = message;
    if ('error' in message) {
      const code = WIRE_ERRORS.has(message.error.code) ? message.error.code : ErrorCode.InternalError;
      frame = { jsonrpc, id: message.id, error: { code, message: WIRE_ERRORS.get(code) ?? 'internal error' } };
    } else if ('result' in message) {
      const { result } = message;
      if (typeof result.protocolVersion === 'string') this.#protocolVersion = result.protocolVersion;
      if (result.structuredContent && this.#protocolVersion !== '2025-11-25' && this.#protocolVersion !== '2025-06-18') {
        const { structuredContent: _ignored, ...textResult } = result;
        frame = { jsonrpc, id: message.id, result: textResult };
      }
    }
    const line = JSON.stringify(frame) + '\n';
    if (Buffer.byteLength(line) <= MAX_WIRE_BYTES) {
      this.#write(line);
    } else if ('id' in frame) {
      this.#write(JSON.stringify({ jsonrpc, id: frame.id, error: { code: ErrorCode.InternalError, message: 'response too large' } }) + '\n');
    }
    return Promise.resolve();
  }

  #write(line: string): void {
    if (this.#closed) return;
    if (this.output.writableLength >= MAX_LINE_BYTES) {
      this.failed = true;
      void this.close();
      return;
    }
    if (!this.output.write(line)) {
      this.input.pause();
      this.output.off('drain', this.#onDrain).once('drain', this.#onDrain);
    }
  }

  readonly #onDrain = () => { if (!this.input.readableEnded) this.input.resume(); };

  async flush(): Promise<void> {
    if (this.#closed) return;
    await new Promise<void>(resolve => { this.output.write('', () => { resolve(); }); });
  }

  close(): Promise<void> {
    if (this.#closed) return Promise.resolve();
    this.#closed = true;
    this.input.off('data', this.#onData).off('end', this.#onEnd).off('close', this.#onClose).off('error', this.#onError);
    this.output.off('drain', this.#onDrain).off('close', this.#onClose).off('error', this.#onError);
    this.input.pause();
    this.#resolveEnd();
    this.onclose?.();
    return Promise.resolve();
  }
}
