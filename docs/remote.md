# The remote transport

`src/server/remote/transport.ts` owns one `ssh -T` per machine, shared by the profiles using it. The SSH process is a disposable pipe. The detached daemon on the other side is where Pi processes will live: closing SSH must not close a Pi's stdin. This layer doesn't start Pis, decide which profiles are attached or interpret pi-optchat messages.

## First connection

OpenSSH uses the user's SSH configuration and agent, in batch mode, without a terminal, port forwards or a shared control socket. The destination is a separate argument after `--`. A small Node bootstrap on the remote checks for Node 22.19 or newer and `~/.optchat-remote/server-<sha256>.mjs`. On a miss it asks for the exact byte count over stdin, checks the digest and renames a private temporary file into place. On a hit nothing is uploaded. A random marker on a fresh line separates shell startup chatter from `upload` and `ready`.

`scripts/remote-helper.ts` bundles `helper.ts` and its imports into one dependency-free Node module. The source server builds it on first use; the desktop build supplies the same source as `__BUILT_REMOTE__`. There is no remote checkout or npm install. Bump `VERSION` in `mux.ts` for any daemon change: a new file hash alone only replaces the bridge.

- `--bridge` connects stdio to `daemon-v<protocol>.sock`, starting a detached `--daemon` if necessary. Separate protocol versions let an older daemon drain without blocking an upgrade. The daemon appends diagnostics to `daemon.log` (0600). Only the process which binds the socket (0600) owns it. On a collision a successful connection leaves the owner alone; only a refused connection to an unchanged socket allows stale cleanup.
- `hello` names the protocol version, Home ID and connection generation. The highest live generation per Home wins. A superseded bridge is told not to retry. Other Homes are unaffected. `welcome` echoes the generation with the daemon's boot ID, unchanged across reconnects. An empty daemon exits two minutes after its last bridge goes away. The next bridge then starts the current helper version.
- `req`/`res` use request IDs. `ping` checks the whole path. `probe` reports Node, the remote home and hostname, Pi and its installed pi-optchat (from `pi list`), and on Linux whether a systemd user manager and linger are available. Probe doesn't change any of them.

## Streams and sleep

After startup `mux.ts` reads bounded UTF-8 JSON lines. An `open` connects a numbered channel to a byte stream (`echo` for diagnostics). `data` carries at most 48 KiB as base64. Each direction starts with credit for two chunks; only the downstream write callback returns credit. A paused stream stops its own sender, not the wire. When the wire fills, bulk bytes stay in the sources and control messages go first on drain. `close` tears down both directions of a channel, not just the sender’s half. Graceful EOF drains buffered writes first; cancellation and errors discard them. Nothing is replayed into a replacement connection.

`Transport.connect()` coalesces simultaneous requests. An unexpected drop rejects outstanding calls, reports `offline` and retries after 1, 2, 4, … seconds up to a minute. An explicit connect can skip the wait. Authentication and host key errors keep the SSH diagnostic and require explicit retry. `disconnect()` cancels reconnects. Busy callers take a `hold()` and release it when done; user requests do this automatically. Two minutes with no holds means deliberate `disconnected` sleep until the next demand, not a failure. Heartbeats do not keep the connection awake.
