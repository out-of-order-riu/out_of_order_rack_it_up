import { spawn } from 'node:child_process';
import path from 'node:path';
import { createInterface } from 'node:readline';
import type { ReadEndpoint, ReadFrame } from './readWire.js';
import { READ_TIMEOUT_MS, REQUEST_BYTES } from './readWire.js';

// Windows PowerShell 5.1 ships with Windows. Its .NET Framework pipe constructor
// sets the ACL at creation, before even the first connection can be accepted.
const source = String.raw`
using System;
using System.Collections.Concurrent;
using System.IO;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using System.Threading.Tasks;
using Microsoft.Win32.SafeHandles;

public static class OutOfOrderReadPipe {
  [DllImport("kernel32.dll", SetLastError = true)]
  private static extern bool CancelIoEx(SafePipeHandle handle, IntPtr overlapped);

  private static bool Complete(Task task, NamedPipeServerStream pipe, int timeoutMs) {
    if (task.Wait(timeoutMs)) return true;
    CancelIoEx(pipe.SafePipeHandle, IntPtr.Zero);
    try {
      if (!task.Wait(timeoutMs)) throw new InvalidOperationException("pipe I/O did not stop");
    } catch (AggregateException e) {
      if (!(e.GetBaseException() is IOException) && !(e.GetBaseException() is OperationCanceledException)) throw;
    }
    return false;
  }

  public static void Run(string name, int maxBytes, int timeoutMs) {
    var acl = new PipeSecurity();
    acl.SetAccessRuleProtection(true, false);
    var network = new SecurityIdentifier(WellKnownSidType.NetworkSid, null);
    acl.AddAccessRule(new PipeAccessRule(network, PipeAccessRights.FullControl, AccessControlType.Deny));
    using (var identity = WindowsIdentity.GetCurrent()) {
      acl.AddAccessRule(new PipeAccessRule(identity.User, PipeAccessRights.FullControl, AccessControlType.Allow));
    }
    Console.InputEncoding = new UTF8Encoding(false);
    var replies = new BlockingCollection<string>(1);
    Task.Run(() => {
      try {
        string line;
        while ((line = Console.ReadLine()) != null) replies.Add(line);
      } finally { Environment.Exit(0); }
    });
    // Keep the same secured instance across reads. Only the coordinator can
    // publish a response, through the child's inherited anonymous stdin pipe.
    using (var pipe = new NamedPipeServerStream(name, PipeDirection.InOut, 1, PipeTransmissionMode.Byte,
        PipeOptions.Asynchronous, 4096, 4096, acl)) {
      Console.WriteLine("ready");
      while (true) {
        pipe.WaitForConnection();
        try {
          var request = ReadFrame(pipe, maxBytes);
          if (!Complete(request, pipe, timeoutMs)) continue;
          if (request.Result == null) continue;
          Console.WriteLine(Convert.ToBase64String(request.Result));
          string reply;
          if (!replies.TryTake(out reply, timeoutMs)) return;
          var bytes = Encoding.UTF8.GetBytes(reply + "\n");
          if (!Complete(pipe.WriteAsync(bytes, 0, bytes.Length), pipe, timeoutMs)) continue;
          // DisconnectNamedPipe discards unread bytes. Wait for the client's
          // acknowledgement, with the same deadline as the request.
          var ack = new byte[1];
          Complete(pipe.ReadAsync(ack, 0, 1), pipe, timeoutMs);
        } catch (IOException) {
          // A client can disconnect before sending a request or reading a reply.
        } catch (AggregateException e) {
          if (!(e.GetBaseException() is IOException)) throw;
        } finally {
          pipe.Disconnect();
        }
      }
    }
  }

  private static async Task<byte[]> ReadFrame(Stream pipe, int maxBytes) {
    var bytes = new byte[maxBytes + 1];
    int length = 0;
    while (length < bytes.Length) {
      int read = await pipe.ReadAsync(bytes, length, bytes.Length - length).ConfigureAwait(false);
      if (read == 0) return null;
      int newline = Array.IndexOf(bytes, (byte)10, length, read);
      length += read;
      if (newline < 0) continue;
      if (newline != length - 1 || newline == 0) return null;
      Array.Resize(ref bytes, newline);
      return bytes;
    }
    return null;
  }
}
`;

export async function listenWindows(name: string, read: ReadFrame): Promise<ReadEndpoint> {
  if (!/^outoforder-v2-[a-f0-9]{32}$/.test(name)) throw new Error('invalid coordinator pipe name');
  const script = `$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
${source}
'@
[OutOfOrderReadPipe]::Run('${name}', ${REQUEST_BYTES}, ${READ_TIMEOUT_MS})`;
  const systemRoot = process.env.SystemRoot ?? 'C:\\Windows';
  const child = spawn(path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
    { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
  const lines = createInterface({ input: child.stdout });
  child.stdin.on('error', () => { /* the pipe helper has stopped */ });
  let ready = false;
  let stopped = false;
  const stop = () => {
    stopped = true;
    lines.close();
    child.stdin.destroy();
    child.kill();
    child.stdout.destroy();
  };
  try {
    await new Promise<void>((resolve, reject) => {
      const failed = () => { reject(new Error('coordinator pipe failed')); };
      const timer = setTimeout(failed, 8_000);
      child.on('error', failed);
      child.once('exit', failed);
      lines.on('line', line => {
        if (!ready) {
          clearTimeout(timer);
          if (line !== 'ready') { failed(); return; }
          ready = true;
          resolve();
          return;
        }
        void read(Buffer.from(line, 'base64')).then(reply => {
          if (!stopped) child.stdin.write(reply);
        });
      });
      child.once('close', () => { clearTimeout(timer); });
    });
    return { close: stop };
  } catch (error) {
    stop();
    throw error;
  }
}
