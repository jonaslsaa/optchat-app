# The remote transport

`src/server/remote/transport.ts` owns one `ssh -T` per machine, shared by the profiles using it. The SSH process is a disposable pipe. The detached daemon on the other side owns the worker Pis. Closing SSH never closes a Pi’s stdin.

## First connection

OpenSSH uses the user's SSH configuration and agent, in batch mode, without a terminal, port forwards or a shared control socket. The destination is a separate argument after `--`. A small Node bootstrap on the remote checks for Node 22.19 or newer and `~/.optchat-remote/server-<sha256>.mjs`. On a miss it asks for the exact byte count over stdin, checks the digest and renames a private temporary file into place (removing the temporary file on error). On a hit nothing is uploaded and the helper's mtime is refreshed. A random marker on a fresh line separates shell startup chatter from `upload` and `ready`.

`scripts/remote-helper.ts` bundles `helper.ts` and its imports into one dependency-free Node module. The source server builds it on first use; the desktop build supplies the same source as `__BUILT_REMOTE__`. There is no remote checkout or npm install. Bump `VERSION` in `mux.ts` for any daemon change: a new file hash alone only replaces the bridge.

- `--bridge` connects stdio to `daemon-v<protocol>.sock`, starting a detached `--daemon` if necessary, and prunes superseded `server-<sha256>.mjs` helpers past a short grace window as well as orphaned upload temp files. Separate protocol versions let an older daemon drain without blocking an upgrade. The daemon appends diagnostics to `daemon.log` (0600), bounded in place at 512 KiB while retaining the recent tail. Only the process which binds the socket (0600) owns it. On a collision a successful connection leaves the owner alone; only a refused connection to an unchanged socket allows stale cleanup.
- `hello` names the protocol version, Home identity (`homeId:machineId`, so aliases on the same account are independent) and connection generation. The highest live generation per Home wins. A superseded bridge is told not to retry. Other Homes are unaffected. `welcome` echoes the generation with the daemon's boot ID, unchanged across reconnects. An empty daemon exits two minutes after its last bridge goes away. The next bridge then starts the current helper version.
- `req`/`res` use request IDs. `ping` checks the whole path. `probe` reports Node, the remote home and hostname, Pi and its installed pi-optchat (from `pi list`), and on Linux whether a systemd user manager and linger are available. Probe doesn't change any of them.

## Streams and sleep

After startup `mux.ts` reads bounded UTF-8 JSON lines. An `open` connects a numbered channel to a byte stream (`worker` for a worker socket, `echo` for diagnostics). `data` carries at most 48 KiB as base64. Each direction starts with credit for two chunks; only the downstream write callback returns credit. A paused stream stops its own sender, not the wire. When the wire fills, bulk bytes stay in the sources and control messages go first on drain. Graceful `close` half-closes only the sender's direction, draining buffered writes to the receiver while the reverse direction keeps flowing until both sides end. Cancellation and errors abort both directions immediately without waiting for buffered writes. Nothing is replayed into a replacement connection.

`Transport.connect()` coalesces simultaneous requests. An unexpected drop rejects outstanding calls, reports `offline` and retries after 1, 2, 4, … seconds up to a minute. An explicit connect can skip the wait. Authentication and host key errors keep the SSH diagnostic and require explicit retry. `disconnect()` cancels reconnects. Busy callers take a `hold()` and release it when done; user requests do this automatically. Two minutes with no holds means deliberate `disconnected` sleep until the next demand, not a failure. Heartbeats do not keep the connection awake.

## Remote subagents

`remote.ts` uses `Windows.owned` at startup and on first opt-in. Only profiles with a machine start in the background, so Home can collect overnight reports. A profile running in a terminal already has a Home. The app sends the enabled IDs over one local catalog connection to Home’s `remote.sock`, updated on edits. A new app-owned Main waits for that local write before its first prompt. **No SSH until Home asks.**

On `connect` the helper checks the `REMOTE_PROTOCOL` of the remote Pi’s installed pi-optchat against the app’s, and ensures one `pi --mode rpc --no-session --optchat-worker` per workspace (`workers.ts`). Pi and pi-optchat must already be installed and configured on both machines; credentials stay where the model runs. The workspace is `~/.optchat-remote/<key>`, never a profile. The working directory defaults to the remote home. The Pi path and directory are launch settings: reconnecting doesn’t replace a running worker.

Once the worker is listening the app opens a second Home socket, writes the `link` announcement, and passes the rest of the bytes straight through a mux channel to the worker. Home sends `busy` and `idle` on the catalog to hold or release SSH. A deliberate sleep drops the link until the next demand. A dropped channel during work makes Home ask again. Removing access closes that profile’s links and withdraws the machine from its catalog; it does not kill the worker, cancel a run or delete its files. Reports, retries and finished transcript copies are Pi’s, never a second journal in the app.

A worker receives the frozen view and instructions with a launch. Copying a full memory replica, opening remote windows and streaming live agent chats are separate steps, not part of this link.
