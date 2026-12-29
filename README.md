<p align="center">
  <strong>English</strong> | <a href="README.zh-CN.md">简体中文</a>
</p>

<h1 align="center">Bot Hub for Orca</h1>

<p align="center">
  When bots finish in Orca, their replies land in separate chats. Bot Hub is an Orca plugin for multi-agent work across Git worktrees and paired machines. One sidebar inbox brings replies, requests for input, and errors together so you can reach <strong>Inbox Zero</strong> while other bots keep working.
</p>

<p align="center">
  <a href="https://orca.dev/plugins/ningzimu/orca-bot-hub"><img alt="Orca Plugins" src="https://img.shields.io/badge/Orca-Plugins-1f6feb"></a>
  <a href="https://github.com/ningzimu/orca-bot-hub/releases/latest"><img alt="GitHub Release" src="https://img.shields.io/github/v/release/ningzimu/orca-bot-hub"></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/License-MIT-blue.svg"></a>
  <img alt="Orca ≥ 1.4.291" src="https://img.shields.io/badge/Orca-%3E%3D1.4.291-1f6feb">
  <img alt="UI Languages: EN / zh-CN" src="https://img.shields.io/badge/UI-EN%20%7C%20%E7%AE%80%E4%BD%93%E4%B8%AD%E6%96%87-0f766e">
</p>

https://github.com/user-attachments/assets/f8b88a66-28c7-4f8e-8821-a19d9e3731e0

---

## Why Bot Hub?

- **Who finished while you were away?**
  Orca has no single place to catch up on replies from all your bots. Checking chats one by one across your local and paired machines makes it easy to miss a reply. Open **Inbox** to see who just finished, who needs your decision, and who hit an error.
- **Jump straight back into context without digging**
  **Sessions** groups chats and project worktrees by machine. Open Orca items appear under their chats by default. Bot Hub remembers your machine and scope the next time you open the sidebar.
- **Clean up old side chats without killing live work**
  Finished side chats pile up fast, yet closing them by hand feels risky. Right-click to close a single side chat right away, or sweep chats older than 3 or 7 days after confirming a summary dialog showing the machine, bot, age threshold, and count. Active or waiting chats are automatically protected, and Orca always preserves history so you can reopen any chat later.
- **Glance at the whole picture without missing urgent alerts**
  The day/night **Forest Courtyard** shows who needs input, who is working, and who is free. Orca’s bottom status bar keeps global session totals across all connected hosts, even when you narrow the panel to one machine.

*Works out of the box on a single machine (the machine dropdown hides automatically) and adds paired hosts as soon as you connect them. UI, status bar, and notifications support English and Simplified Chinese, following Orca's language automatically.*

---

## Three Views, Three Daily Rhythms

All three views share a machine filter, a scope switch (`All` / `Bots` / `Projects`), instant search, and six status counters. Each bot chat or project session counts once, however many items it has. Select a counter to see the matching sessions.

| View | Role | Reach for it when you want to… |
| --- | --- | --- |
| **1. Inbox** *(default)* | Unified triage queue | Act on replies waiting for a decision, pin active threads, snooze what can wait, and work down to `Inbox Zero` |
| **2. Sessions** | Machine → Bot / Project tree | Find a chat and its open items, jump to a worktree, or close old side chats safely |
| **3. Courtyard** | Four-zone live overview | Keep a calm visual pulse on who needs attention, who has been read, who is working, and which bots are ready |

### 1. Inbox *(Default)*

Inspired by the Attention Inbox in the [T3 Code](https://github.com/pingdotgg/t3code) sidebar, Bot Hub keeps `Working`, `Snoozed`, and `Done` at the bottom because they don’t need your attention right now. When a bot in `Working` finishes, asks for input, or hits an error, its chat automatically moves back up.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/inbox-dark.webp">
  <source media="(prefers-color-scheme: light)" srcset="docs/screenshots/inbox-light.webp">
  <img alt="Pinned replies and requests above working, snoozed and completed sessions in Inbox." src="docs/screenshots/inbox-light.webp" width="100%">
</picture>

<details>
<summary>Compare Light and Dark Inbox screenshots</summary>

| Light | Dark |
| --- | --- |
| [![Inbox light mode](docs/screenshots/inbox-light.webp)](docs/screenshots/inbox-light.webp) | [![Inbox dark mode](docs/screenshots/inbox-dark.webp)](docs/screenshots/inbox-dark.webp) |

</details>

- **Decisions first.** Pinned conversations stay on top, followed by chats that need your input, interruptions and new replies. When nothing needs you, you’ll see `Inbox Zero`.
- **Switch machines or change scope** and the groups stay at the bottom with updated counts. `Done` starts collapsed. Only a search or a status selection can bring matching groups to the top.
- **One conversation, one decision queue.** A `Needs you` item wakes its chat and shows the latest question and the number of requests. You can mark it done or snooze it again once all requests are resolved and the chat allows it. A running worker keeps its chat in `Working`. Plans, waiting items and inactive tasks stay quiet.
- **Pin any row**, including `Working` and `Needs you` rows, which cannot be dismissed. For finished chats, `Mark done` clears the current reply until a new one arrives.
- **Snooze a thread** for 30 minutes, 1 hour, 3 hours or until 9:00 tomorrow. All rows except `Needs you` can move to `Snoozed`. Active runs still count as `Working` in the header, status bar, **Sessions**, **Courtyard** and side-chat protections. Normal completion stays quiet until the reminder. A new `Needs you` or error wakes the thread early.
- **No accidental clicks**: If a background update shifts rows just as you move to click, moved rows pause briefly so you do not open the wrong conversation.

### 2. Sessions

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/tree-dark.webp">
  <source media="(prefers-color-scheme: light)" srcset="docs/screenshots/tree-light.webp">
  <img alt="Local and paired Atlas chats with project workspaces in the Sessions tree." src="docs/screenshots/tree-light.webp" width="100%">
</picture>

<details>
<summary>Compare Light and Dark Sessions screenshots</summary>

| Light | Dark |
| --- | --- |
| [![Sessions tree light mode](docs/screenshots/tree-light.webp)](docs/screenshots/tree-light.webp) | [![Sessions tree dark mode](docs/screenshots/tree-dark.webp)](docs/screenshots/tree-dark.webp) |

</details>

- **Bot → chat → open items.** Each chat shows its open items by default, with their numbers, titles and statuses. Use the arrow on the left to collapse or expand the list, just as you would for a worktree. Click an item to open its chat. Items with no available chat appear under that bot’s Home chat. If Home is unavailable too, a warning directs you to Orca Items.
- **Recognize projects** by their Orca names, colors and local icons across all views. A project with an external image uses a colored badge. Bot Hub never downloads the image.
- **One-click focus across machines**: Click any local chat or terminal to jump right to it. For paired machines, Bot Hub focuses remotely when possible—or opens the mirrored workspace locally with a bottom preview bar (snippet + short ID) so you can spot the exact tab.
- **Safe side-chat cleanup** *(requires Orca `1.4.321+` on both machines)*: Right-click a side chat to close it directly, or right-click a bot header to sweep chats older than **3 days** or **7 days** after confirming a summary dialog. Active, waiting, and home chats are protected automatically, and closed chats remain reopenable in Orca's history.

### 3. Courtyard

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/courtyard-dark.webp">
  <source media="(prefers-color-scheme: light)" srcset="docs/screenshots/courtyard-light.webp">
  <img alt="Bots grouped by activity across four areas of the forest courtyard." src="docs/screenshots/courtyard-light.webp" width="100%">
</picture>

<details>
<summary>Compare Light and Dark Courtyard screenshots</summary>

| Light | Dark |
| --- | --- |
| [![Courtyard light mode](docs/screenshots/courtyard-light.webp)](docs/screenshots/courtyard-light.webp) | [![Courtyard dark mode](docs/screenshots/courtyard-dark.webp)](docs/screenshots/courtyard-dark.webp) |

</details>

- **Day & night scenes**: Automatically switches between daylight and nighttime forest courtyard artwork to match Orca's light or dark theme.
- **Four intuitive zones**: **Needs attention** (with one-click **Read all** and **Retry**), **Read** (auto-clears after you move on, or click **Clear**), **Working** (live active bots and project sessions), and **Ready** (idle bots waiting for the next task).
- **Each active session has its own shortcut.** Hover or focus a shortened name to see it scroll into view. With reduced motion enabled, use the full tooltip.
- **Ready** shows idle projects when you select **Projects** or have no bots in view. Each awake, unfinished worktree appears at most once. Past delegated runs stay off the lawn. Find all idle sessions in **Sessions** or select **Idle**.
- **Automatic pagination**: Crowded zones paginate cleanly while keeping zone totals and batch actions accurate across every matching page.

---

## Quick Installation

### Requirements
- **Orca Desktop** (`>= 1.4.291`; **Orca `1.4.321+`** on both local and target machines to use side-chat closing).
- Works on a single machine out of the box; paired machines are optional.

*(On Linux, replace `orca` below with `orca-ide`; on Windows, use `orca.exe`.)*

### Option A: Orca Community Catalog *(Recommended)*
Open **Orca → Settings → Plugins**, search for **Bot Hub for Orca** (also listed at [orca.dev/plugins/ningzimu/orca-bot-hub](https://orca.dev/plugins/ningzimu/orca-bot-hub)), and click install—or install via CLI:

```sh
orca plugin install ningzimu.bot-hub --catalog community
```

### Option B: Install directly from GitHub

```sh
orca plugin install https://github.com/ningzimu/orca-bot-hub
```

### Option C: Install from a local clone

```sh
git clone https://github.com/ningzimu/orca-bot-hub.git
cd orca-bot-hub
orca plugin install .
```

On first install, Orca asks you to approve the plugin's requested permissions (confirm directly in the UI dialog, or re-run the CLI command with `--approve <fingerprint>` as prompted). To check, update, or remove later:

```sh
orca plugin list
orca plugin update ningzimu.bot-hub
orca plugin uninstall ningzimu.bot-hub
```

> [!NOTE]
> If you switch from a local install (`local.bot-hub`) to a GitHub or catalog install (`ningzimu.bot-hub`), uninstall the earlier copy first so you do not get duplicate notifications.

---

## Quick Actions & Shortcuts

| Where | Action | Result |
| --- | --- | --- |
| Any Inbox or Sessions row | **Click** | Jump straight to that chat or terminal |
| Conversation in Inbox or Sessions | **Right-click** | Pin, Mark done *(unless Working or Needs you)*, Snooze (`30m` / `1h` / `3h` / `Tomorrow 9:00`, *except Needs you*), Resume if interrupted, Copy ID / latest reply / path / branch, or Close side chat |
| Sessions bot header | **Right-click** | Sweep side chats older than **3 days** or **7 days** |
| Focused Inbox row | `Enter` / `Space` | Open the selected session |
| Context menu | `↑` / `↓`, `Enter` | Navigate and trigger menu items |
| Anywhere in the panel | `Escape` | Close menus, snooze picker, confirmation dialog, or remote preview bar |
| Orca Command Palette | **Open and refresh Bot Hub** / **Refresh Bot Hub** | Jump to the sidebar or trigger a manual refresh |

---

## Settings

Adjust these anytime under **Orca Settings → Plugins → Bot Hub for Orca**:

| Setting | Default | What it controls |
| --- | --- | --- |
| **Language** (`language`) | `Follow Orca` (`auto`) | Switch between following Orca's language, English, or Simplified Chinese |
| **Hide names and session details in notifications** (`hideNotificationDetails`) | `Off` | Show only the short status (`Needs you`, `Interrupted`, or `Done`) and a generic session count without machine names, bot names, or chat titles |
| **Notify on interruptions and requests for input** (`notifyOnNeedsYou`) | `Off` | Send a desktop alert when a session needs your decision or hits an error |
| **Notify when a top-level bot finishes** (`notifyOnDone`) | `Off` | Send a desktop alert when a top-level bot finishes working (muted while snoozed) |
| **Include paired machines** (`includeRemoteEnvironments`) | `On` | Aggregate bots and projects from your paired Orca machines |
| **Paired machine names** (`remoteEnvironmentsFilter`) | *(blank = all)* | Comma-separated machine names (case-sensitive) if you only want to show specific paired hosts |
| **Show custom bot avatars** (`preferCustomAvatar`) | `On` | Show custom portraits and Orca mascots in all three views. Turn off to use the rounded Bot icon for everyone. |
| **Fetch avatars over SSH** (`fetchRemoteAvatars`) | `Off` | Opt-in: load custom avatars for paired machines over passwordless SSH (uses each machine's name as the SSH host alias) |
| **Refresh interval** (`pollIntervalSeconds`) | `5` seconds (`3`–`60`) | How often Bot Hub refreshes in the background |
| **Orca CLI executable** (`orcaCliPath`) | *(auto-detect)* | Optional absolute path if Orca CLI is installed in a custom location |

*Desktop alerts are off by default. Your saved choices carry over when you update. Local alerts show `Name · Status` (for example, `Atlas · Done`). Paired machines add the machine name in parentheses. The body shows the session title or `Home chat`.*

---

## Privacy & Safety at a Glance

- **Read-only by default**: Background refresh only reads status from your local Orca and paired machines—it never sends messages, opens tabs, or closes chats on its own.
- **No external servers or analytics**: Bot Hub never sends your data to any developer server or third-party tracking service.
- **Remote SSH avatars are off by default**: Bot Hub never invokes `ssh` unless you manually turn on **Fetch avatars over SSH**.
- **Write actions wait for your click**: Focusing a chat, resuming an interrupted session, closing side chats, and copying text only happen when you explicitly click.

For the full capability list, local storage lifecycle, network boundaries, and vulnerability reporting, see [SECURITY.md](SECURITY.md).

---

## FAQ & Troubleshooting

- **Why don't I see a machine dropdown?**
  It hides automatically when only your local machine is connected. Once you pair another machine in Orca, it appears automatically.
- **Why is a session temporarily read-only?**
  Bot Hub keeps the last known status while it retries a slow refresh. Select **Refresh** to check all bots and their items now. You’ll see a warning if a machine goes offline, the bot list is unavailable, the CLI reports an error, or repeated failures leave sessions out of date. Questions without a matching chat or Home always appear in a warning.
- **Where do avatars come from?**
  Your uploaded pictures, emoji and chosen mascots take priority. If a portrait is missing or unavailable, Bot Hub picks one of Orca’s 19 current mascots and a soft background color. The same bot on the same machine keeps its look across refreshes and restarts. Without local artwork, you’ll see the rounded Bot icon.
- **Why does a paired bot show a mascot instead of its own picture?**
  Bot Hub can show a locally assigned mascot without SSH. To see the paired bot’s own picture, enable **Fetch avatars over SSH** in plugin settings and make sure the paired machine has Python 3 and accepts `ssh <machine-name>` without a prompt.
- **Why does "Close side chat" ask me to upgrade?**
  Closing side chats requires **Orca `1.4.321+`** on both your local machine and the target paired machine. All other features continue working on older versions.
- **Clicking a paired bot's side chat opened the workspace instead of the exact tab—why?**
  Orca cannot always focus a remote sub-tab directly from the local window. Use the bottom preview bar's snippet and 8-character short ID to pick the exact tab in Orca's header.
- **Bot Hub says it cannot find the Orca CLI**
  In **Settings → Plugins → Bot Hub for Orca**, set **Orca CLI executable** (`orcaCliPath`) to the CLI path, save and click **Refresh**. On Windows, look for `resources\bin\orca.exe` inside the Orca installation folder. On Linux, try `~/.local/bin/orca-ide` or `~/.orca/cli/bin/orca`.

---

## Acknowledgments & Links

Its design and documentation structure were inspired by several community projects:

- [**`catalinatCore/orca-bot-tabs`**](https://github.com/catalinatCore/orca-bot-tabs) (MIT) — inspired fast cross-machine bot chat focusing
- [**`rmrfmybrain/orca-session-tree`**](https://github.com/rmrfmybrain/orca-session-tree) (MIT) — inspired the project/worktree session tree layout
- [**`renzheng0415/orca-bot-garden`**](https://github.com/renzheng0415/orca-bot-garden) (MIT) — inspired the four-zone visual status overview
- [**`pingdotgg/t3code`**](https://github.com/pingdotgg/t3code) (MIT) & **Linear Inbox** — inspired the inbox triage workflow and bottom-docked `Working` / `Snoozed` / `Done` shelves
- [**`CherryLover/orca-usage-panel`**](https://github.com/CherryLover/orca-usage-panel) (MIT) — reference for bilingual Orca plugin documentation and privacy disclosure

**More documentation:**
- Security model & privacy details: [SECURITY.md](SECURITY.md)
- Visual assets & provenance: [docs/ASSETS.md](docs/ASSETS.md)
- Release history: [CHANGELOG.md](CHANGELOG.md)
- Contributing & local testing: [CONTRIBUTING.md](CONTRIBUTING.md)
- Engineering invariants for AI coding agents: [AGENTS.md](AGENTS.md)

### License

[MIT](LICENSE) © 2026 ningzimu
