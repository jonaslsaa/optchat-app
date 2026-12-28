<p align="center">
  <img src="build/icon.png" width="120" height="120" alt="The OptChat icon">
</p>

<h1 align="center">OptChat</h1>

<p align="center">One chat that never ends, with a memory you can see.</p>

<p align="center">
  <a href="https://github.com/jonaslsaa/optchat-app/releases/latest"><b>Download</b></a>
  &nbsp;·&nbsp; macOS (Apple Silicon) and Linux (x64, arm64)
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/chat-dark.webp">
    <img src="docs/images/chat-light.webp" width="880" alt="The main chat, with its agents and the pull requests it mentioned beside it">
  </picture>
</p>

Coding agents forget. A thread fills up, gets compacted, and you explain the project again in the next one.

OptChat is one chat per profile that never ends. Every message is kept, and the agent reads all of it as a tree of summaries: the latest messages word for word, older ones folded smaller. You can open that tree yourself, down to the original message.

Work in parallel stays in sight. Open a second window on the same chat, or let the agent start subagents, then watch, steer or stop any of them. Even long chats open at the latest message without waiting for the rest of the conversation to load.

It is the desktop app for [pi-optchat](https://github.com/jonaslsaa/pi-optchat), built on [Pi](https://pi.dev). A profile is the same one in the app and in your terminal.

## A memory you can open

The Memory view shows what the agent reads this turn, one line each: an icon says who said a message (you, the agent, a tool and what it gave back, a report), and a badge how many messages a summary holds. Open any summary into the two it was made from, all the way down to the messages as they were said. Search finds any message and shows where it sits in the tree.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/memory-dark.webp">
    <img src="docs/images/memory-light.webp" width="880" alt="The memory view: a summary of 256 messages opened into the two summaries it was made from">
  </picture>
</p>

## Work on another machine

In **Settings → Machines**, pick an SSH alias or enter `user@host`. OptChat checks the machine, offers to install missing tools and walks you through signing in to Pi there. Sign in to Claude, ChatGPT or GitHub Copilot in your browser, just as you can on this computer. Use **Add provider** to connect another account, or **Other** for Pi’s terminal. Your sign-in stays on the machine you chose. The list shows which machines are connected without waking idle ones.

Each machine has its own **Computer use** switch. With Cua Driver ready there and computer use enabled for the profile, you can ask an agent to use that desktop. Turn the switch off to stop desktop tasks without losing coding access. Desktop tasks stop if you disconnect.

In **Settings → Packages**, choose this computer or an SSH machine to see its Pi packages. Install from npm or Git, update or remove packages, or give a new machine the packages you use here. Pi fetches them there; OptChat doesn’t copy folders or sync settings.

Choose which profiles can use it. Each one shares a full copy of its memory. Work can start while the copy catches up. To remove the copy, use the profile’s **⋯ → Delete offline copy** before turning off access. When you remove a machine, you can delete the offline copies for all profiles that still have access. OptChat closes completed and unused windows for you. If a conversation is unfinished or has queued messages, it tells you which window needs attention first.

Ask your agent to send work there, or click **⌄** beside **New window** to choose the machine and a folder yourself. Work keeps going when your laptop disconnects. In an existing remote window you can queue messages and images while offline. OptChat reconnects, delivers them and brings reports back to the main chat.

## Agents you can steer

Ask an agent to check a layout in Chrome or work in a desktop app. **Settings → Profile → Computer Use** checks your setup and lets you choose which desktops the agent can use. Follow the **Desktop** badge to watch, interrupt or stop the task.

On a Mac, **Check setup** shows the shared driver’s permission mode. Choose **Enable signed-in Chrome** to let agents work in your existing tabs. Restarting the driver interrupts other desktop tasks. Chrome may still ask for your approval.

The panel lists your subagents and the agents they started. Those working on another machine show its name. You can follow their chats as they work and read finished chats offline once they’ve been copied back. A connected window has its own: the agents it starts are in its own panel and under its own messages, apart from the main chat's. Open one to read its chat, tell it something, interrupt it, stop it, or start a finished one again. In the chat, a speech bubble and “Update” mark progress messages, while a bot marks the final report. Agents started together that report at once arrive as one card, a tab for each or one under the other, as you choose in Appearance. When the app restarts on agents that were cut off, one bar offers to resume them, a line a profile; it never spends tokens on its own.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/agent-dark.webp">
    <img src="docs/images/agent-light.webp" width="880" alt="A working agent's chat beside the main chat, with a message waiting for it and Interrupt and Stop under it">
  </picture>
</p>

## Windows that hand work back

Press **⌘N** on Mac or **Ctrl+N** on Linux to open a connected window for a side task on this computer. Before you send the first message, click the machine or folder above the composer to change where it runs. Your draft and images stay with you. It reads the same memory, and **Complete** hands what it did back to the main chat: its row moves to a "Handing off" shelf at the foot of the sidebar, then to "Completed", and you are taken to the main chat to see it arrive. In the main chat, each window gets one clickable line with its name, status and, if it’s remote, the machine it’s on. The handoff shows the window’s name and summary, with an “Interrupted” label if it ended unexpectedly. A handoff the main chat is still writing stays on the "Handing off" shelf, even after the app restarts.

Quitting OptChat pauses unfinished local conversations. They reopen automatically with their history and any waiting agent reports. **Complete** or **Remove** ends a conversation instead. Remote windows can keep working while you’re away.

If the agent is still working, **Complete** waits for it to finish. Click the clock to stop it and hand off now, or right-click the window and choose **Cancel queued completion** to keep the conversation open.

In a remote window, `@` lists files on that machine. A chart or screenshot the agent shows you comes from there too. Paste or drop an image from your computer to send it along. If a machine is gone for good, click the × beside its offline window to forget it without stopping Pi on that machine.

You can also ask Main or a connected window to open a separate conversation for you, here or on another machine. It opens in the background. If the agent starts it with a message, you can see who sent it. Ask the window to wrap up, or ask Main to hand it back.

Connected windows get a short title from your first message. Double-click to rename one, or right-click it in the sidebar and choose **Regenerate title** to use the conversation so far.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/window-dark.webp">
    <img src="docs/images/window-light.webp" width="880" alt="A connected window under the main chat in the sidebar, with its Complete button">
  </picture>
</p>

## And the rest

- **Profiles.** `work` and `personal` keep separate memories and instructions. Give each a name of your own, like "Kahoot Work" (right-click its tab, or in Settings), without renaming it anywhere else. Each has a coloured badge, so you always know which one you are in, and its own tab, which you can drag to put the tabs in your order.
- **GitHub.** The pull requests and issues the chat mentioned, with their live status, checks and reviews.
- **Models.** One button picks the model and how hard it thinks, for the chat and for its subagents.
- **Bring your history.** Import what Claude Code, Codex, Pi and ChatGPT already know into a profile's memory: pick individual conversations, whole projects or everything matching a search, choose the model that summarizes them, see what it will cost in dollars before you start, and pause it any time. Choose this computer, a machine saved in Settings, or **All machines** to bring conversations home in one import. You can browse and search imported conversations in Memory without adding them to your main chat. A message copied across machines only comes in once. A new profile asks right away whether you want to bring yours.
- **Usage and limits.** Cost, tokens and cache share, by role and model, over time: point at a bar for what that day or hour cost. Bars show how much of your Claude subscription's limits is left (five hours, week and monthly extra-usage spend) and when each resets, and a clear notice says when you hit one.
- **A composer that keeps up.** Type at any time: Enter steers a running agent, ⌘Enter (or the send button with ⌘ held) queues for after it, Esc twice stops it (one stray press never does), and ⌥↑ takes back what it has not read yet to edit. Click a queued message’s label to edit it without losing your draft, send it now, or remove it. Stopping keeps follow-ups in order. Click **Resume** to continue without sending your draft. They scroll with the chat, so even a long one stays out of the way. Paste or drop images, `/` for commands and skills, also anywhere in a message and several at once (each skill shows as its name where you named it, not its whole file), `@` to name a file of the folder the chat runs in (in a local chat, you can also drop any file on the composer), with skills and files shown as chips right where you typed them, ↑ for earlier messages, ⌘F to find in the chat or in an agent's, and cite any selection, a whole message, or a line of the memory, with an optional comment attached to each citation: the words you cite stay marked, and a click on them opens their comment. Sent, a click on a quote takes you to what it quotes, lit up in the chat, or in the memory view when it is further back. Drafts survive a restart.
- **Point to another conversation.** Drag a connected window from the sidebar or an agent from the Agents panel into your message. Click its name to open the chat. Nothing is sent until you send the message, and the agent gets a reference it can follow, not a copy of the conversation.
- **Short links, full addresses.** GitHub pull requests, issues and commits, Slack messages, Figma designs, web links and `@folder/` paths have compact labels in drafts and sent messages. Hover for the full address, ⌘-click (Ctrl-click on Linux) to open a link while typing. Copying and sending keep the original text.
- **Code in the composer.** Paste a Markdown code block to edit it with syntax highlighting. Pick its language or fold it down to one line. Blocks over 12 lines start folded, and the full code goes with your message. File references like `@future.ts` get badges even before you create the file; `@jonas` stays plain text.
- **Nothing hidden.** While the agent thinks, one click shows what it is thinking. A tool call reads as what it did (the agent "looked back to yesterday", "told “Run the shutdown test on Windows”", never a bare message number or agent ID) and opens to what it printed and the pictures it returned (even in a subagent's chat, large on a click), and a file the agent changed opens as the diff, with the lines put in and taken out counted beside its name. A memory lookup opens straight to the words the agent read. Code is highlighted, formulas are typeset, a picture the agent saved (a screenshot, a chart) shows in its reply, a picture opens large to zoom into and step through the rest of its message's, a wide table scrolls sideways or opens across the window and copies as Markdown or CSV, a file a reply names opens in your editor, every reply has a copy button, and notices from Pi show in the chat.
- **Resize the sidebar.** Drag its right edge to make room for longer titles, or drag it all the way left to hide it. Reopen it at the same width with the sidebar button.
- **Themes.** Six to pick from in Settings, each in light and dark, some with a night sky at the top of the sidebar, and your own as small files.
- **A proper desktop app, on macOS and Linux.** It follows light and dark, keeps the computer awake while agents work, remembers where its window was, and asks before quitting would interrupt a chat, an agent, a handoff or an import.
- **Setup in the app.** It installs Pi and pi-optchat, signs you in, and keeps every setting on one page. Once a newer Pi or pi-optchat is installed, the app moves its chats onto it as soon as they have nothing running, and asks first when they do.
- **One place for updates.** The round button at the foot of the sidebar gets a mark when OptChat, Pi or pi-optchat has a newer version out. Update one at a time or all at once, including Pi and pi-optchat on your SSH machines. OptChat’s helper on each machine updates automatically when work finishes. You can restart it yourself in **Settings → Machines**. Remote agents switch versions when they finish working; open windows wait for you to close or restart them. Pi and pi-optchat update only when you click; OptChat downloads its own update and asks before it restarts into it.
- **Ask my agent.** If a Pi or pi-optchat update fails, a custom theme won’t load, or you can’t set up a machine over SSH, open a new window with the problem already quoted. Edit the message before sending it, or just copy the details.

## Install

### macOS

1. [Download the dmg](https://github.com/jonaslsaa/optchat-app/releases/latest), open it, and drag OptChat to Applications.
2. Open it. The app is not signed with an Apple Developer ID, so macOS stops the first open: press **Done**, then System Settings → Privacy & Security → **Open Anyway**.

Downloaded with the GitHub CLI instead, it opens like any other app:

```sh
gh release download --repo jonaslsaa/optchat-app --pattern '*.dmg' --dir ~/Downloads
```

### Linux

One AppImage runs on Ubuntu 22.04 and later and on most other distributions. This puts it in `~/.local/bin` and adds OptChat to your apps, with its icon:

```sh
arch=$(uname -m | sed 's/aarch64/arm64/')
url=$(curl -fsSL https://api.github.com/repos/jonaslsaa/optchat-app/releases/latest | grep -o "https://[^\"]*-linux-$arch\.AppImage" | head -n1)
app=~/.local/bin/OptChat.AppImage icon=~/.local/share/icons/optchat.png
mkdir -p ~/.local/bin ~/.local/share/applications ~/.local/share/icons &&
  curl -fL "$url" -o "$app.download" && chmod +x "$app.download" && mv -f "$app.download" "$app" &&
  curl -fsSL https://raw.githubusercontent.com/jonaslsaa/optchat-app/main/build/icon.png -o "$icon" &&
  printf '[Desktop Entry]\nType=Application\nName=OptChat\nExec="%s"\nIcon=%s\nCategories=Development;\nStartupWMClass=optchat\n' \
    "$app" "$icon" > ~/.local/share/applications/optchat.desktop
```

Or [download the AppImage](https://github.com/jonaslsaa/optchat-app/releases/latest) for your machine (`x86_64` or `arm64`, as `uname -m` says), make it executable and run it. Kept in a folder of yours, it updates itself. On Ubuntu 24.04 it may run without Chromium's process sandbox, which Ubuntu allows only to apps it has a security profile for.

The first run sets up the rest: Pi, pi-optchat and your model login. It needs Node.js 22.19 or newer. After that OptChat keeps itself up to date: a new version downloads in the background, and it asks before it restarts.

## Under the hood

Built on [Pi](https://pi.dev) and [pi-optchat](https://github.com/jonaslsaa/pi-optchat), which implements [Victor Taelin's OptChat recipe](https://gist.github.com/VictorTaelin/91837951a5ce5b38f341ec1ba1df6449). Parts of the UI come from [T3 Code](https://github.com/pingdotgg/t3code).

For the internals, start at [docs/design.md](docs/design.md). To run it from a checkout: `npm install && npm run desktop`.


[MIT](LICENSE) & [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)
