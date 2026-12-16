# Setup

What stands between a new machine and a chat, and the three places the app deals with it: its own settings, the things a chat needs (Pi, pi-optchat, a model, a profile), and a profile that a Pi in a terminal already has open. All of it is in its own files: `src/server/settings.ts` and `src/server/setup.ts` in the server, `src/ui/Settings.tsx`, `Setup.tsx`, `Outside.tsx` and `theme.ts` in the page (themes: [ui.md](ui.md#themes)).

## The app's own folder

The app keeps its files in `~/.optchat-app` (`OPTCHAT_APP_HOME` moves it, which is how tests stay away from yours; `~` in it is your home folder): `settings.json`, and the Pi it installs. It is never pi-optchat's `~/.optchat`, which only Pi writes, but for what pi-optchat's own functions write there when you ask: a new, empty profile (`createProfile`) when you name your first one, and a profile's settings and instructions when you change them on the settings page ([server.md](server.md#a-profiles-settings)).

Two servers on one machine share that folder. Each reads the settings when it starts and writes them whole, so the one that wrote last wins; give a second server its own `OPTCHAT_APP_HOME` if that matters.

## Settings

`settings.json` holds what `Settings` in `src/protocol.ts` says, and nothing else:

| Setting | What it does |
| --- | --- |
| `theme` | `system` (the default), `light` or `dark`. |
| `palette` | The theme drawn in light and the one in dark, each by its file's name (`{ "light": "grove", "dark": "mine.json" }`); the app's own colours where it names none ([Themes](ui.md#themes)). |
| `art` | Whether a theme's drawing is at the top of the sidebar: `true` until you turn it off. |
| `reports` | How the reports of agents that arrive together are drawn: `tabs` (the default) or `sections` ([What you see](ui.md#what-you-see)). |
| `awake` | Whether the desktop app keeps the Mac from sleeping while agents work ([desktop.md](desktop.md)): `true` until you turn it off. In a browser it does nothing, and the settings page does not show it. |
| `names` | The name each profile is shown by in the app, by its ID (`{ "kahoot-work": "Kahoot Work" }`): 1–64 characters, kept trimmed. A profile with none, or whose name is its ID, is shown by its ID, and `setSettings` takes an empty name or `null` as none. It is the app's alone: pi-optchat, the profile's folder and the terminal know the profile by its ID. |
| `cwd` | The folder a window's agent works in when the window is opened. Your home folder while it is not set. It has to exist when you set it, and is kept as its whole path (`~` is your home folder). If it is gone later, windows run in your home folder until you set another. |

`settings` reads them. `setSettings` changes the ones it names and leaves the others, so two pages changing different settings do not undo each other; every open page gets the change. A file the app cannot read counts as no settings and is left alone until you change one; a setting a file does not have, as one from before the setting was there, is as it is before it is changed. The page opens them with the gear in the title bar or ⌘, (Ctrl+, elsewhere).

## What a chat needs

`setup` answers one state for each of three things, with one message saying what to do and, where there is one, the exact command for a terminal:

| | How it is found | When it is missing |
| --- | --- | --- |
| **Pi** | `pi --version`, for the `pi` on your PATH first and then the one in the app's folder. One that does not run to its end and say its version is passed over. The one that is found is run by its whole path from then on, and a PATH entry that is not a whole path is not looked in, since it would mean another folder in each window. It has to be 1.5.2 or newer. | **Install** puts Pi into the app's folder (below), with npm, which has to run with Node.js 22.19 or newer (`MINIMUM_NODE`, what Pi needs). npm and Pi run on the PATH's `node` (`#!/usr/bin/env node`), so that is the one asked for its version, and one that does not run to its end (a version manager's shim with no version picked) is none. With no npm, or no such Node, there is no Install, and the message says what to install first (Ubuntu's own Node is 18) and to open OptChat again after: the app reads your shell's PATH as it starts, and Check again does not read it anew. **Update** updates the app's own Pi the same way, and a Pi of yours with Pi's own `pi update self`. |
| **pi-optchat** | `pi list` names each package and the folder it is in; that folder's `package.json` says the version. It has to be 0.12.2 or newer: a Pi with an older one does not take a message for an agent (0.11.11), a change of settings (0.11.12) or a go-ahead to resume the agents a restart cut off (0.12.2) from the app. | **Install** runs `pi install npm:pi-optchat`, and **Update** `pi update npm:pi-optchat`. Only one Pi installed from npm (`npm:pi-optchat`, or `npm:pi-optchat (filtered)` when Pi loads only some of it) is the app's to update. A pi-optchat pinned to a version in Pi's settings (`npm:pi-optchat@0.12.2`), which `pi update` keeps, or one that is a folder of yours (a checkout), is read the same way and never touched. |
| **A model** | Pi lists the models it has credentials for (`get_available_models`, asked of a Pi that opens no session, loads no extension and goes nowhere on the network). | Choose a provider and approve in the browser. **Add provider** offers the same step after the first sign-in. |

A fourth line in the page is the first profile. You give it a name and an ID, which follows the name until you type it ([ui.md](ui.md#what-you-see)), and `createProfile { name }` makes it under the ID, by pi-optchat's `createProfile` (from `pi-optchat/files`): pi-optchat says what an ID may be, refuses one that is taken, and writes the profile's settings and instructions as it does in a terminal. The name, when it is not the ID, is then kept in the app's own `names` ([Settings](#settings)). The profile opens at once; it needs no Pi to be made. An ID that will not do is refused under the fields, in pi-optchat's words. Every later profile is made the same way, from New profile… ([ui.md](ui.md)). Until there is one, the setup is the first thing the page shows; after that it is part of the settings, and a notice at the top says when something is missing.

The server looks once and keeps what it found: the page, an install and a window's Pi all read that one look. **Check again** looks afresh, and so does a prompt that finds no Pi, since you may have installed one in a terminal meanwhile. After an install and on **Check again**, a chat whose Pi runs an older Pi or pi-optchat than is now installed is started again on the new one, or offered a Restart if it is at work ([server.md](server.md#windows)).

### What the app changes, and what it never does

The app changes nothing until you click: no update installs by itself, not even a patch ([Updates](#updates)). What it can change has an **Install** or **Update** button (`installable` in the protocol), and `install` refuses anything else: the Pi in its own folder, a Pi of yours (only by Pi's own updater), and a pi-optchat that Pi installed from npm.

- **A Pi of yours is updated only by Pi itself**, when you click Update: `pi update self`, which updates it the way you installed it. Beside the button, the page shows that command, to run in a terminal instead. One that does not run is passed over as if it were not there, and never changed.
- **A pi-optchat that is a folder of yours** (a checkout), or one pinned to a version, is never installed over or updated. A newer one that is out is told of quietly, with no button and no mark on the update button: update it there, or change the pin.

### Installing Pi

The app installs Pi the way you would by hand, with npm, into its own folder:

```bash
npm install --prefix ~/.optchat-app/pi --ignore-scripts @earendil-works/pi-coding-agent@latest
```

- It needs no administrator rights and changes nothing outside that folder: not your PATH, not your shell's profile, and never a Pi you already have. A Pi on your PATH is always the one that is used. The app's own Pi, once too old, is updated the same way it was installed.
- `--ignore-scripts` means no package runs code while it is installed. Pi starts and runs a chat without them (`npm run test:live` installs one this way into a folder under `/tmp` and runs a turn with a tool through it. That turn, like the other live tests, uses the model login in your own `~/.pi/agent`, as any Pi you run does; pi-optchat is then installed into a throwaway Pi folder, not yours.)
- A Pi the app installed is not on your PATH. The page shows where it is, and the line to add to your shell's profile if you want it in a terminal too.
- Pi's own installer (`curl … | sh`) is not used: it asks questions on a terminal and edits your shell's profile.

An install runs without a terminal, one at a time. Its latest line is pushed to the page once a second. When it has ended the server looks again, and the install worked if what it was for is there now, whatever the command said of itself: the version that was out when you clicked, also for one that was not there or too old (for pi-optchat never less than the one the app is built with; with none known, one the app can run). One that left an older version failed, and says where it is ("pi-optchat is at 0.12.4, not 0.12.8."). When it failed, the page shows the first line that says so and the end of what it printed. The server drops the failure once it sees the requested version installed, even if a newer one is available by then. Closing the server ends an install that is running; the next one puts right what it left.

The shape is T3 Code's (its provider checks and its update runner): a state per thing with one message that names the command, and an install that reports its latest line. What T3 Code does not do is install Pi or a Pi package; that part is this app's own.

### Updates

The server asks what the newest Pi is where Pi itself asks, `https://pi.dev/api/latest-version` (what makes a Pi in a terminal say "Update Available", and what `pi update` installs; Pi has no command that only says it), and the newest pi-optchat where `pi update npm:pi-optchat` gets it, `https://registry.npmjs.org/pi-optchat/latest`. It asks as it starts, once a day after, and on **Check again** or **Check for updates**, and keeps the answers; one that does not come in five seconds, or while `PI_OFFLINE` is set (as for Pi), leaves what it last heard, and before the first nothing is said. A Pi or pi-optchat is `checked` once its feed has answered: only then does the update button say "Up to date", and before it says "not checked yet". The newest pi-optchat it knows of is never older than the one the app is built with, so an app that was updated tells of an older pi-optchat at once, offline too; that floor is kept apart from what npm said, and is no answer from it (`checked`). The version is read from `node_modules/pi-optchat` where the app runs from the checkout, and written into the desktop app's bundle as it is built (`vite.desktop.config.ts`), since the packaged app has no `node_modules`. A server started from code asks only when it is given how (`latest`, which the app, `npm start` and `npm run dev` pass), so no test asks the network.

- **What is out is told of, and nothing more.** Beside a Pi or pi-optchat that is otherwise fine the page says "1.6.0 is available" (`latest`), with **Update** where the app can do it and the command for a terminal; it keeps its check, and the notice at the top is only for what is missing or too old. The update button at the sidebar's foot gets a mark ([ui.md](ui.md#updates)).
- **Nothing installs by itself**: not a patch of the app's own Pi, not pi-optchat. An update runs when you click Update, on the setup's page or in the update button's popover. Update all (`install { what: 'all' }`) updates each that can be, Pi first and then pi-optchat on the Pi that is there by then, and stops at one that fails. Each is planned again when its turn comes: one that has reached the version that was out by then is passed over, and one that has not and cannot be done any more (the new Pi has pi-optchat pinned, or cannot list its packages) fails, says where it is and why, and stops the rest. With `wait`, `install` answers once all of it has ended, with whether it all worked (`done`), which is how the page knows when to go on to the app's own update. An install is said to be under way (`job`) before `install` answers, so the page has no Update to click twice.
- **A chat waits for an install of Pi.** A window's Pi that is started while one runs starts once it has ended, on the Pi that is there then, never on files npm is swapping.
- **An update that fails says why** under what it was for, in the words of what it ran, with what it printed; Update tries again. A Pi of yours that cannot update itself ("pi cannot self-update this installation") keeps its command to run.
- **Chats move to the new Pi or pi-optchat as after any install**: a main chat with nothing to do is started again on it, and one at work keeps its Pi and gets **Restart** ([server.md](server.md#windows)).
- Pi refreshes its model catalogs by itself every time a window's Pi starts (in RPC mode, in the background), so the app does not run `pi update --models`.

### Logging in

**Claude, ChatGPT and GitHub Copilot** use Pi’s public `ModelRuntime.login` (Pi 1.10). The server starts one `pi --mode rpc --no-session --offline -ne -e <temporary extension>` on the chosen machine. Nothing is installed. The extension starts the login without blocking `session_start`, so Pi can accept answers over RPC. Pi owns the browser callback and the entire exchange with the provider. Only after Pi saves the result does the extension ask for a best-effort refresh of that provider’s catalog, including models that aren’t listed until the first authenticated refresh.

- Claude and ChatGPT use a local browser callback, with a field for the final redirect if the browser cannot return. On SSH, Claude instead gives the user a code to bring back; ChatGPT shows a device code to enter in the browser. Copilot uses a device code on both. These are Pi’s prompts, not secrets to put in a chat.
- On SSH the app uses a separate batch connection with the same Pi lookup as the terminal command. No forwarded port, daemon change, or remote browser. The sign-in ends on cancellation, disconnect or timeout (30 seconds to get a challenge, five minutes to approve). The temporary extension contains no credentials, URLs or codes from the exchange.
- On success, check the target again and reread model lists, without restarting a running chat. On failure offer Retry, the actual terminal command, and diagnostics made from the target, provider and fixed failure labels only. No raw provider output. Pi alone reads and writes credentials.
- **Use terminal instead** ends the native attempt and offers `pi auth login <provider>` (`--no-browser` on SSH). **Other** uses `/login` in an interactive Pi. Copy the command or let the app launch it on macOS (`opener`, a `.command` file in the app folder). Return to the visible step for a recheck. For a local provider opened in Terminal the page also polls `pi auth check --json --no-refresh` for up to five minutes.

### Not handled yet

- **Windows.** Installing is written for macOS and Linux: on Windows npm is `npm.cmd` and the installed Pi is `.bin/pi.cmd`, which the server does not run yet.
- **A second profile from the app.** The field is on the first page only; more profiles are made in Pi's terminal UI for now.

## A profile a terminal has open

Only one Pi owns a profile. When a Pi outside the app holds it (one in a terminal), the app does not join it behind your back:

- The main window carries `outside`: that Pi's PID, host and folder, read from the profile's lock through `pi-optchat/files` (`profileOwner`). A holder that does not say who it is still counts (`outside: 'unknown'`). The server looks when the window is opened, before it starts a Pi on the profile, and after a start that failed. Nothing watches the profile in between.
- The page shows that in place of the composer: "This chat is running outside the app", with who has it. The history above it is still read from disk.
- A prompt to the main window is refused while it is so, and no Pi is started for it. The prompt itself looks again first, so one sent after the terminal has closed goes through.
- **Open a connected window** is the explicit way in: a connected window joins the Pi in the terminal, as it would join the app's own.
- **Check again** opens the window again, which is what looks; so does coming back to the page. Once the terminal's Pi has closed, the chat is the app's, and what that Pi wrote is read from disk.
- A connected window of the app that was using the terminal's Pi is left without an owner when that Pi closes, as any connected window is (pi-optchat hands its work over when an owner next opens the profile). The app's main window becomes that owner on its first message.

## Packages

Settings → Packages lists the user packages of the selected Pi, not the resources active in a particular project. `packages` runs `pi list --no-approve` on that machine. Pi prints the source and, for an installed package, its folder. The server or SSH helper reads the version there. It never forwards installer output, local paths or credentials to the page.

Changes use Pi’s own `install`, `update` and `remove` commands, with the source as one argument, followed by a fresh list. Setup still owns pi-optchat. Folders and unrecognized sources are read-only, and pinned sources have no Update. The suggestions for another machine exclude filtered packages (installing a source alone would enable more than you chose) and packages that machine already has. Install all confirms the sources together, fetches each on the destination in order and stops on the first failure. There is no background synchronization or automatic restart of running Pis.
