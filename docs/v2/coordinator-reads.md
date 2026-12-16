# Local coordinator reads

The dashboard, `outoforder runs show`, and the MCP server use the same project-scoped read tools. Use `run_list` to find a job ID, then request coverage, findings, a case report or an attempt summary. Each request takes a fresh snapshot. A client can disconnect and use the same job ID in a new session. Completed attempts are available as soon as the coordinator indexes their evidence. A case without a persisted verdict appears as pending while the job is active.

The terminal coordinator advertises its read endpoint only after it acquires the fixture lease and the endpoint starts. The endpoint address is derived from the canonical project scope and the job ID. It is retired with that job. Readers discover it through the ledger and the coordinator checks the lease and project binding on both sides of the projection. Cancelling an MCP request closes that read connection. The developer keeps control of the job in the terminal.

Windows uses a named pipe with an access rule for the coordinator's Windows account and an explicit denial for network logons. The coordinator uses Windows PowerShell 5.1 and .NET Framework to create the pipe with its access rules in place. Unix uses a socket inside a directory under `/tmp` owned by the effective user with mode `0700`. The client checks directory ownership and permissions before connecting. The dashboard's HTTP loopback, host and origin checks still apply. [Windows named pipe security and access rights](https://learn.microsoft.com/en-us/windows/win32/ipc/named-pipe-security-and-access-rights)

## Private wire format

The version 1 endpoint accepts one UTF-8 JSON request and returns one UTF-8 JSON reply, each terminated by a line feed. Each connection handles one request. Windows clients acknowledge receipt with one additional byte so the server can release the pipe after the reply has been read.

```json
{"version":1,"projectScope":"<canonical scope hash>","jobId":"<job ID>","tool":"coverage_get","input":{"jobId":"<same job ID>"}}
```

The allowed tools are `coverage_get`, `findings_list`, `finding_get`, and `evidence_get`. Each uses its existing input schema. Replies contain `version` and the normal tool `result`. Invalid envelopes, wrong scopes and lost leases produce a null reply or a closed connection. Requests permit up to 1 KiB of JSON. Projections keep their 64 KiB payload cap, with 512 extra bytes for the reply envelope. Clients allow up to two seconds for a read. This protocol is private to local OutOfOrder processes. External MCP clients use the documented stdio endpoint.

## Stored history and interruption

Job discovery, run comparisons and terminal job reads use the scoped ledger and evidence store. These reads also handle jobs started by a coordinator that has no advertised read endpoint. If a ready lease remains live but its endpoint cannot answer, job-scoped reads return a fixed retryable error. If the lease expires or the job reaches a terminal state during a read, the client uses the durable results.

When a coordinator stops abruptly, its lease expires. The next terminal coordinator startup marks abandoned jobs interrupted, quarantines affected fixtures and projects the evidence recorded so far. Recovery removes stale Unix sockets for those jobs. Windows releases the pipe when its helper exits after the coordinator closes or loses its input stream. History reads do not trigger recovery on their own.
