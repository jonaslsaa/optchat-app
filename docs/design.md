# Design

What the app is made of, what was decided, and what is built. The [README](../README.md) is the product page; the rules a change must follow are in [AGENTS.md](../AGENTS.md).

| Doc | What it has |
| --- | --- |
| [server.md](server.md) | The local server and its protocol. |
| [ui.md](ui.md) | The page: what you see, the keys, how it is built. |
| [setup.md](setup.md) | The app's settings, installing Pi and pi-optchat, signing in. |
| [desktop.md](desktop.md) | The Electron shell, updates, releasing, the first open. |

## Run it

```sh
npm install
npm start         # the page in a browser, at the address it prints (http://127.0.0.1:4780/#<token>)
npm run desktop   # the desktop app, from this folder
```

More in [ui.md](ui.md#run-it) and [desktop.md](desktop.md#run-it).

## Layout

- **Top: profile tabs.** A profile is the thing you pick once and then stop thinking about. The tab bar is hidden while only one profile is open; opening a second profile shows two tabs.
- **Left: windows.** The profile's main window sits on top, connected windows below it. "New window" opens a connected window. The agent can open one for the user without moving focus. A connected window that opens another gives it a place beside itself under Main, never a nested owner. Each connected window has a **Complete** button that hands its work back to the main chat (this replaces T3 Code's Settle).
- **Centre: the chat.** Composer at the bottom; you can always type, messages queue and steer mid-turn.
- **Right: agents and GitHub.** The agents working for the selected window (the main window shows all of them), and the PRs and issues the chat has mentioned, with live status.

## Decisions so far

- **Computer Use is optional setup, not a new chat mode.** The app defaults it on without saving a preference for the terminal. A desktop task is an ordinary agent with a Desktop badge and the same controls. The driver supplies the desktop, pi-optchat runs the agent, and the app checks readiness only on request. On a Mac, signed-in Chrome access belongs to the shared driver, not a profile. Starting or restarting it requires explicit confirmation and never changes startup settings ([server.md](server.md#a-profiles-settings)).

- **Pi owns provider sign-in.** Run one disposable Pi on the destination, not an OAuth client in the app, a copy of local credentials, or a terminal whose output the page has to parse. No sign-in state in the SSH daemon or chat ([setup.md](setup.md#logging-in)).
- **Profiles open lazily.** History is read from disk, so a main window shows at once with no Pi process running. Pi starts the first time you type in that profile, unless an unfinished window or a remote machine needs its owner first.
- **Quit is not a handoff.** Reopen unfinished connected conversations on launch, even for profiles not in front. Reports belong to the window until Complete or Remove; pi-optchat holds them while it is away. Do not replay prompts or restart an interrupted turn.
- **Draw the tail of a chat first.** Mount earlier rows as the reader approaches them, but don’t recycle rows already visited: open tools, native text selections and Find’s highlight ranges belong to those DOM nodes.
- **The GitHub list is rebuilt from the chat log**, so it survives a restart without its own storage. Only status (open, merged, CI) is fetched, through `gh`: once for each item, and again only for those not merged or closed.
- **Tracking an issue or PR** (poll every five minutes, tell the main agent when it changes) comes after the first version.
- **Importing another tool's history is pi-optchat's**, read and summarized by it in the profile's own Pi; the app finds what there is, lets you pick it and shows how it goes ([ui.md](ui.md#import), [server.md](server.md#imports)). Imported exchanges belong in Memory, not the main chat. The page names a conversation by machine, source and id, never by its file. Import is an account read, independent of which profiles can dispatch work. Parse beside the source files, then preview and import once at Home: receipts, not the machine, identify duplicate messages. Nothing is picked until you pick it: a large import keeps the compactor busy for a long time.
- **A Pi on an older pi-optchat is started again only when nothing is at work**, at the moments an older one would fail or a newer one may have come (Resume, an install, Check again), never by a timer or a file watch; one at work gets a Restart line and keeps running until you press it ([server.md](server.md#windows)).
- **A theme is a file**, the built-in ones too, read in the page and drawn over `index.css` with nothing else in it but literal colours; the app's own colours are no file, so a page that never picks a theme looks as it did. No editor and no import: a file is copied into the themes folder ([ui.md](ui.md#themes)).
- **A subagent's tool pictures load only when you open the call, even across SSH.** Its chat carries references, not base64. The server indexes the pictures where Pi already saved them, without keeping another copy ([server.md](server.md#agents)).
- **Reports that arrive together are split in the page**, from the text pi-optchat logs (each ends in the line that names its agent's chat), so pi-optchat and the log stay as they are and a report logged before the change is drawn the same way. Tabs or sections is a setting, tabs by default ([ui.md](ui.md#what-you-see)).
- **What the agent names by number is said in words in the page** (a look back by how far it went, an agent by its name), from the profile's files (`refs`), so pi-optchat and the log stay as they are and an old log reads the same way. A look back is counted from the call in messages or minutes, which stays true, and past that by the day as you would say it now; the number is kept in the tooltip ([ui.md](ui.md#numbers-in-words)).
- **Code in the composer is Markdown.** Decorate the original paragraphs instead of putting a second editor inside the first. This keeps one undo stack, one caret and one plain-text draft. Fold state and Shiki colours are local to the view.
- **Desktop access is separate from coding access.** A profile can use only the ready desktops of machines it can already work on. Each machine can opt out without revoking profile access. Remember capability across SSH sleep rather than polling; the worker checks again at launch ([remote.md](remote.md#desktop-access)).
- **One update menu, including SSH machines.** Compare last-known versions to Setup’s release feeds, not to this computer’s installation. An explicit update can wake SSH, but looking at the list cannot. Remote helpers follow the app release once workers and transfers drain. A window is a conversation, not an idle worker: until it hands off, the helper waits. Only a separate confirmation can interrupt it ([remote.md](remote.md#updates)).
- **Ask in a window, not a support chat.** For failures a user might investigate in a terminal, offer an ordinary connected window with a draft. One small snapshot feeds Copy and Cite. Setup already keeps the end of the installer output. Include that with the command and failure in the snapshot rather than storing a separate log. The user's main draft stays put, and the agent acts only when the user sends.
- **A generated title belongs to a conversation; a name you type belongs to the window.** The profile owner generates a title in the background, so typing never waits for it. Only an explicit regeneration can replace a manual name, and only if it succeeds before another rename.
- **Reference the run, not the row.** A connected window can start a different conversation after Complete. A dragged window or agent names the original run with `zoom("id")`, which Pi already understands. The app looks up the name for display, never adding the title or transcript to the prompt. No new chat state or protocol.
- **The composer's chips are only how its text looks.** The box is a plain-text Tiptap editor (no formatting), where `/skill:<name>`, web links and `@path` show as chips (a file by its path syntax or an explicit pick, not a filesystem lookup), but the message, the draft, a copy and what is sent stay that text, so Pi and pi-optchat read it as typed in the terminal and nothing new goes over the wire ([ui.md](ui.md#what-you-see)). A file dropped on it is named by its path, which only the desktop app's one-function preload can give the page.
- **The same profile opens in the terminal or the app**, since the app drives the real `pi --mode rpc` with pi-optchat loaded and does no compaction or memory logic of its own.

## Build order

1. ~~pi-optchat: let a Pi process in RPC mode join a busy profile as a connected window.~~ Done.
2. ~~The local server: profiles and history from disk, one `pi --mode rpc` per window, one typed protocol.~~ Done ([server.md](server.md)).
3. ~~The first usable UI, as a web page: profile tabs, windows sidebar, chat, composer, Complete.~~ Done, including [notices, rejected messages, commands, images and recall](ui.md#what-you-see), [Find](ui.md#find) and [Cite](ui.md#citing).
4. ~~Setup: the app's settings, installing Pi and pi-optchat from the app, and a profile a terminal already has open.~~ Done ([setup.md](setup.md)). Logging in to a model from the app is there too (macOS), and so are a profile's own settings: everything pi-optchat's settings page has in a terminal ([ui.md](ui.md#a-profiles-settings)). The model a chat and its subagents run on is picked in the composer ([ui.md](ui.md#model)).
5. ~~The agents panel: the main chat's agents, live, each one's chat to read, and telling, interrupting, stopping and resuming one from there.~~ Done ([ui.md](ui.md#agents)). An agent's words as it writes them are next.
6. The clickable memory tree. Reading it is done: the main chat as the agent reads it, every line opening down to its messages, and a search that finds a message and opens the tree at it ([ui.md](ui.md#memory-view)). Changing it is next.
7. The GitHub list. Its first part is done: the issues and pull requests the main chat named by link, with how they stand ([ui.md](ui.md#github)). Tracking them is next.
8. ~~The Electron shell around the same page.~~ Done for macOS and Linux ([desktop.md](desktop.md)): `npm run dist` builds the app and a dmg, or an AppImage for x64 and arm64, and the app updates itself from the releases ([desktop.md](desktop.md#updates)). Linux is an AppImage alone, Ubuntu 24.04 first: one file that runs anywhere and can replace itself without a password, where a `.deb` would need one for each update. Its window has no title bar, with the buttons over the page as T3 Code's, and closing it quits ([desktop.md](desktop.md#linux)). It has not run on a real Ubuntu desktop yet.
9. [Remote subagents](remote.md). Per-profile opt-in, SSH and the worker link are in place. Memory replication, live remote agent chats and remote connected windows follow.

## Open

- Whether a connected window's first message should wake the main agent for a whole turn. From pi-optchat #312 on it does not: the window's start is told to the main agent with its next turn.
- Whether a connected window should start on the model the profile keeps for its main chat. Today it starts on Pi's default.
- Not decided, so not in the README: notifications and a Dock badge, watching a pull request, opening a folder, a ⌘K command palette, Windows, a `.deb` or other Linux packages, and an app signed with an Apple Developer ID.

## The README's pictures

`docs/images/` holds four states of `npm run screenshots` (34 `chat`, 30 `memory`, 44 `agent`, 08 `window`), each in light and with `--dark`, so they show seeded chats and never a real profile. Each PNG is made smaller with `cwebp -q 88 -sharp_yuv -resize 1760 0`. Make them again when the look changes.
