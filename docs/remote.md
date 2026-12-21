# The remote transport

`src/server/remote/transport.ts` owns one `ssh -T` per machine, shared by the profiles using it. The SSH process is a disposable pipe. The detached daemon on the other side owns the worker Pis. Closing SSH never closes a Pi’s stdin.

## First connection

OpenSSH uses the user's SSH configuration and agent, in batch mode, without a terminal, port forwards, X11 forwarding (`-x`) or a shared control socket. The destination is a separate argument after `--`. A small Node bootstrap on the remote checks for Node 22.19 or newer and `~/.optchat-remote/server-<sha256>.mjs`. On a miss it asks for the exact byte count over stdin, checks the digest and renames a private temporary file into place (removing the temporary file on error). On a hit nothing is uploaded and the helper's mtime is refreshed. A random marker on a fresh line separates shell startup chatter from `upload` and `ready`.

`scripts/remote-helper.ts` bundles `helper.ts` and its imports into one dependency-free Node module. The source server builds it on first use; the desktop build supplies the same source as `__BUILT_REMOTE__`. The helper itself needs neither a remote checkout nor an npm install. A file hash identifies the uploaded bridge, not which daemon is newer. Bump `VERSION` in `mux.ts` for incompatible changes, with an upgrade plan for live windows: a second daemon does not own their Pis. Additive requests such as `packages` keep v14 and handle `Unknown operation` from a still-running older daemon. They become available when it drains; never replay a package change after a lost reply.

- `--bridge` connects stdio to `daemon-v<protocol>.sock`, starting a detached `--daemon` if necessary, and prunes superseded `server-<sha256>.mjs` helpers past a short grace window as well as orphaned upload temp files. Separate protocol versions let an older daemon drain without blocking an upgrade. The daemon appends diagnostics to `daemon.log` (0600), bounded in place at 512 KiB while retaining the recent tail. Only the process which binds the socket (0600) owns it. On a collision a successful connection leaves the owner alone; only a refused connection to an unchanged socket allows stale cleanup.
- `hello` names the protocol version, Home identity (`homeId:machineId`, so aliases on the same account are independent) and connection generation. The highest live generation per Home wins. A superseded bridge is told not to retry. Other Homes are unaffected. `welcome` echoes the generation with the daemon's boot ID, unchanged across reconnects. An empty daemon exits two minutes after its last bridge goes away. The next bridge then starts the current helper version.
- On v14, `hello` and `welcome` optionally exchange the **OptChat release**, ordered separately from the protocol. A newer app can replace an older helper, never the reverse. An empty daemon releases its listener and answers `reconnect` before any requests. The transport redials once through the usual bootstrap. A daemon from before release negotiation keeps its existing lifetime; there is no second listener or SSH process-kill fallback.
- `req`/`res` use request IDs. `ping` checks the whole path. `probe` reports Node, the remote home and hostname, Pi and its installed pi-optchat (from `pi list`), and on Linux whether a systemd user manager and linger are available. Probe doesn't change any of them.

## History imports

`history` is a capability request on v14 **before** opening a `history` channel on that same connection. Older daemons safely reject a request but would drop the whole bridge for an unknown channel. The helper uses the bundled pi-optchat scanners and parser without starting a worker or enabling a profile. One scan returns metadata for all four on-disk sources; a read pipelines the selected descriptors back to the helper, which returns parsed entries and warnings, not raw sessions. `transfer.ts` frames records inside the flow-controlled mux, as for memory replicas. Closing the channel cancels parsing. See [Imports](server.md#imports).

## Streams and sleep

After startup `mux.ts` reads bounded UTF-8 JSON lines. An `open` connects a numbered channel to a byte stream (`worker` for a worker socket, `echo` for diagnostics). `data` carries at most 48 KiB as base64. Each direction starts with credit for two chunks; only the downstream write callback returns credit. A paused stream stops its own sender, not the wire. When the wire fills, bulk bytes stay in the sources and control messages go first on drain. Graceful `close` half-closes only the sender's direction, draining buffered writes to the receiver while the reverse direction keeps flowing until both sides end. Cancellation and errors abort both directions immediately without waiting for buffered writes. Nothing is replayed into a replacement connection.

`Transport.connect()` coalesces simultaneous requests. An unexpected drop rejects outstanding calls, reports `offline` and retries after 1, 2, 4, … seconds up to a minute. An explicit connect can skip the wait. Authentication and host key errors keep the SSH diagnostic. A fresh Home request can retry after 30 seconds (15 seconds for worker setup failures); a failed setup alone never keeps SSH awake. `disconnect()` cancels reconnects. Busy callers take a `hold()` and release it when done; user requests do this automatically. Two minutes with no holds means deliberate `disconnected` sleep until the next demand, not a failure. Heartbeats do not keep the connection awake.

## Files

A `files` channel asks for a folder's children, the best `@` matches, or a picture. The request goes in `open`; one JSON line comes back, followed by the bytes for a picture. The app waits for clean EOF and never interprets a partial reply. This needs the profile's opt-in, but not a running worker. Folder browsing can wake SSH before a window opens. Autocomplete and pictures respect SSH retry delays.

## Remote subagents

`remote.ts` uses `Windows.owned` at startup and on first opt-in. Only profiles with a machine start in the background, so Home can collect overnight reports. A profile running in a terminal already has a Home. The app sends the enabled IDs over one local catalog connection to Home’s `remote.sock`, updated on edits. A new app-owned Main waits for that local write before its first prompt. **Advertising a machine alone never starts SSH.**

On `connect` the helper checks the `REMOTE_PROTOCOL` of the remote Pi’s installed pi-optchat against the app’s in a fresh Node process (so an in-place upgrade takes effect on retry), and ensures one `pi --mode rpc --no-session --optchat-worker` per workspace (`workers.ts`). Pi and pi-optchat must already be installed and configured on both machines; credentials stay where the model runs. The workspace is `~/.optchat-remote/<key>`, never a profile. The working directory defaults to the remote home. The Pi path is a launch setting. A folder change applies on the next link, without replacing the worker.

Once the worker is listening the app opens a second Home socket, writes the `link` announcement, and passes the rest of the bytes straight through a mux channel to the worker. Home sends `busy` and `idle` on the catalog to hold or release SSH. The first one confirms that the worker accepted the handshake. Losing a link before this warns and backs off (1, 2, 4, … seconds up to 15), so an incompatible worker cannot cause a reconnect loop. A deliberate sleep drops the link until the next demand. A dropped channel during work makes Home ask again. Removing access closes that profile’s links and withdraws the machine from its catalog; it does not kill the worker, cancel a run or delete its files. Reports, retries and finished transcript copies are Pi’s, never a second journal in the app.

A worker receives the frozen view and instructions with a launch. Copying a full memory replica and opening remote windows are separate steps, not part of this link.

### Desktop access

`computerUse` on a machine defaults to on. The profile’s own computer-use setting still applies. The catalog’s `computers` field is a subset of `machines`: remember the last desktop check alongside package versions through deliberate SSH sleep, not a change of account or runtime. Omit offline machines. Removing a desktop grant stops work, so wait for Home’s link to drain before withdrawing one on a failed recheck. Explicit opt-out is immediate. A disconnected desktop task needs an explicit resume; ordinary coding tasks can keep working offline.

The v14 helper adds an optional `desktop` status to package and setup replies. It runs the installed `pi-optchat/files` probe in a fresh Node process. An older helper or plugin simply offers no desktop. On Linux the probe and worker use the same session lookup: inherited environment plus only `DISPLAY`, `WAYLAND_DISPLAY`, `XDG_RUNTIME_DIR`, `XAUTHORITY` and `DBUS_SESSION_BUS_ADDRESS` from `systemctl --user show-environment`. Only the status goes Home. A local fingerprint in `worker.json` lets the idle restart path pick up a new graphical login after **Check**. This is not a package update: the helper lists workers awaiting only a display refresh separately (`displays`), and Home gets no new desktop grant for those workers until they drain.

### Updates

Setup exposes the feed targets even when the local Pi and pi-optchat are current. `check` and an opportunistic `probe` on an already opened work connection supply the other half of the comparison. `machines.json` keeps installed versions, whether pi-optchat is updatable and whether a restart is pending, by home and machine. Editing the SSH destination, Node or Pi path clears them. No timer calls a machine. A still-running older v14 helper can report versions but refuses the new requests until it drains; the app never starts a competing daemon.

The `upgrade` request rechecks the source before changing anything. Update private Pi with the same npm command as setup, PATH Pi with `pi update self`, then an unpinned npm package with `pi update npm:pi-optchat`. Check the result of each command and the worker protocol against the app’s bundled pi-optchat, not the version running in Home. No automatic retry.

**Restart helper…** in Machines replaces the daemon, not the installed packages. Updates offers it while a newer helper is waiting. Normally the app retries `replace` on an already-open transport as holds drain (and at heartbeat, in case another Home left). The app waits for its own transfers and unfinished windows, and the daemon checks all its sessions too. It returns the keys of any workers still missing Home’s confirmed idle. The app reconnects those links to get that confirmation; completed and unused windows do not pin the helper. The wait is live connection state, not a saved version or a job in **Update all**.

A confirmed force restart wakes Home for unfinished windows first. Neither path evicts another connected Home or stops another workspace’s processes. The daemon stops window Pis before their workers and keeps the listener bound until cleanup finishes. The requesting transport queues new connections behind this decision, then closes the old bridge and reconnects. It does not replay in-flight operations.

`restart` compares the installed pair to each process’s launch versions. The daemon keeps worker handles and writes `worker.json` beside the worker socket; a pid alone never authorizes a signal. The daemon owns the window sessions and their launch versions in memory. A worker waits for Home’s confirmed idle, then closes stdin; `ensure` waits for exit and opens a new link. Only stale processes are affected. A window never stops automatically, even if idle. Explicit **Restart now** can interrupt busy workers and stops stale windows first so they can hand off. Closing a window or an idle notification refreshes pending restarts without waking SSH.

## Offline memory

The first `busy` **or** `idle` from Home starts an independent `replica` channel for that enabled profile. It never delays the worker handshake. On the worker, Pi can already work from the frozen view; Pi owns the wait for memory tools and fallback to the last committed copy. `machineMemory({ id, profile })` reports the last observed state without connecting: `idle` (not yet checked), `syncing`, `complete`, `offline` (interrupted), `failed` (with `error`) or `deleted`.

`replica.ts` checks Home's active generation, log fingerprint, settings and instructions every two seconds while linked. Only transfers hold SSH awake. A fresh remote manifest includes staged offsets, so an interrupted image or log can resume without copying its prefix again. `transfer.ts` frames the manifest, plan, binary chunks and final receipt inside the existing flow-controlled mux. `replica-store.ts` allows one writer per workspace; `pi-optchat/files` selects the files and stages and publishes the plan under `<workspace>/replica`. Runs, usage, sessions and credentials are not part of the copy.

`deleteMachineMemory({ id, profile })` requires a connection and the profile's opt-in. It cancels a transfer, removes only `replica`, and returns `deleted` after confirmation. A marker beside it prevents background idle reconnections from recreating the copy until the next use (Home signals a new spawn, tell or resume with `useMemory`, or a window is explicitly used). This isn't a wipe: conversations, already received context, worker state, reports and sessions stay on the machine. Removing profile access stops sync but does not delete files.

### Agent chats

The panel lists Home’s run records and sends all controls through Home. Only an open chat with no local transcript reads the worker directly. An `agent` stream names the workspace, run and either a message offset or a tool image index. The helper opens the worker’s record with `readRun`, never a path sent by the app. Both ends use `AgentSessions` to omit the memory view and index tool pictures. The reply is JSON on the byte stream, not a control frame: even a single tool result can be large. When Home publishes the finished transcript, reads become local until a resume clears that pointer.

## Checking a machine

`checkMachine({ id })` tries the saved SSH destination, even after an earlier login failure. It uses the existing transport where possible. It works before any profile has access; in that case the temporary connection closes after the check. Checking grants no profile access. After a successful retry the app announces the catalog again so Home can reconnect for pending work, including an overnight report. The result describes setup, **not** an always-on connection:

- `install`: show `message` and ask for confirmation. Only `installMachine({ id, plan })` may install anything. The server checks the destination and what is still missing again before acting. A new plan needs a new confirmation. Neither check nor install changes a shell profile or uses sudo.
- `login`: use the same [provider sign-in](setup.md#logging-in) as local setup, over a separate batch SSH connection. For a terminal fallback, `signInMachine({ id, provider })` launches SSH with a TTY and Pi's `auth login <provider> --no-browser`. Omit `provider` for interactive Pi (`/login`). Only the target machine stores credentials.
- `ready`: the helper found a Pi, a compatible pi-optchat, and a nonempty offline model list. This does not make a paid model request or test every provider. `error` explains what to fix before retrying; e.g. verify a first host key in a terminal.

A bare Linux x64/arm64 account without a suitable Node can opt into a private Node 24 with npm under `~/.optchat-remote/node`. This step alone runs before the helper, via a one-off batch SSH command. The script downloads the official archive with curl or wget and checks SHA-256. Later non-interactive connections find that Node without a login shell. Pi on PATH (or an explicit path) takes precedence over the app's private `~/.optchat-remote/pi` fallback. Pi manages its own `npm:pi-optchat` package; pinned versions and checkouts must be updated by their owner.

### Versions and folder changes

Machine setup requires pi-optchat 0.16.1 or later on both machines. Local-only profiles keep their existing minimum. The app sends the current folder to Home on every link, including `~` when the field was cleared. A worker uses it for new agents without moving active runs or resumed sessions.

## Connected windows

`open` accepts `machine` only for a connected window on a profile enabled there. Its `profile/w-<uuid>` key
survives restarts and `/complete`; the agent ID belongs to a single conversation and changes after Complete.
The app keeps the binding beside its queues. Opening and naming an unused window need no SSH. Commands
and prompts attach to a Pi; the model catalog alone asks a short-lived remote Pi. A relative working directory
is relative to the remote home; the attached window reports its absolute path.

The first Home `busy`/`idle` confirms the worker's context before a window joins. Before a prompt, a change
to the profile settings, instructions or memory generation requires a new Home handshake: copying the
replica alone doesn't refresh the worker's context. This replaces only the worker channel, not SSH or
any Pi session. Only a busy link with a desktop offered to this profile keeps its current context until Home reports idle: disconnecting Home would cancel a running desktop task. Ordinary memory appends don't require a new handshake.

A `window` mux stream
carries JSONL RPC calls and records, including large messages. The daemon starts one session-backed
`pi --mode rpc --optchat-worker-window <workspace>` per key and retains its latest run and extension UI
with the same projection as the local server. On attach, one snapshot precedes live events. A snapshot
replaces the projection without invoking historical side effects. Read `records` and Pi's `get_messages`
after reconnect for the latest view. Unanswered calls fail on a broken connection; never replay a prompt.

Quit detaches from the remote Pi. A new helper with a 0.16.1+ worker also opts its window Pi into
`--optchat-persist-window` so a stopped Pi can reclaim its conversation on restart. Explicit close stops
the Pi and asks the worker to `endWindow` by agent ID. Older v14 helpers ignore both additions and
continue handing off on Pi exit. The worker delivers the interrupted handoff to Home; `/complete` keeps the Pi open. Before removing a machine, changing its SSH
address or revoking a profile’s access, `Windows.release` checks every affected window. An unfinished
conversation, in-flight work or queued message blocks the change before any window closes. Otherwise
completed, unused and non-persistent stopped windows close against the old destination. Closing a completed or unused window goes straight to the daemon
without seeding the worker. Unreachable windows in this set are forgotten locally unless deletion of
offline copies was requested, which requires a confirmed stop. `Remote.checkWindows` still rejects a
configuration change that would leave a window bound to the wrong account.

For an offline remote window with no queued messages, confirmed
`close({ window, forget: true })` detaches and removes the local binding without sending or queuing a stop.
It fails if the window has reconnected. Neither disconnecting nor closing deletes the Pi session.

Ordinary SSH sleep is invisible: a prompt wakes the connection before dispatch. During a network outage
`WindowState.offline` is set and prompts, including images, for an existing conversation enter the same
editable follow-up queue. Commands and operations on Pi cannot be queued. Only the matching conversation
can flush on a confirmed idle snapshot. Manual pauses and ambiguous deliveries stay paused. A failed
attachment at app startup retains its subscription: the next SSH connection can restore the window without
a restart. A local edit or removal of an unsent item never needs the connection.

An SSH outage is different from losing the remote processes. If the remote Pi and daemon exit, an idle
window can reopen its saved session with the same window ID and transcript. Its previous run still ended:
Home gets an interrupted handoff for it, and the reopened window has a new agent ID. Do not assume that
work interrupted mid-turn continued or replay a prompt whose delivery is uncertain.
