# Changelog

All notable changes to **Bot Hub for Orca** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.7] - 2026-12-29

### Changed
- Bot Hub allows more time for refreshes on machines with many bots, especially on Windows. Background item checks run in batches and prioritize pending requests. Selecting Refresh checks every bot right away.
- Occasional timeouts no longer show a banner when you can still use the dashboard. Offline machines, missing bot lists, CLI errors, unassigned requests and persistent gaps still trigger warnings.

### Fixed
- Incomplete refreshes keep known requests visible and protect active chats from being closed or resumed. Cancelled turns no longer trigger a delayed completion notification.

## [0.1.6] - 2026-12-28

### Changed
- Inbox and Courtyard show one entry per active conversation. In Sessions, open items appear under their chat by default. Use the left arrow to collapse them. All counters count chats and project sessions once.
- When a portrait is missing, Bot Hub assigns one of 19 built-in Orca mascots and one of seven soft colors. Each bot keeps its look across refreshes and restarts, even on paired machines with SSH off. The rounded Bot icon appears when portraits are disabled or the local artwork is missing.
- Working project cards in Courtyard show the project name above the task or worktree.
- A request for input wakes its chat and stays visible until the last request is resolved. Missing chats fall back to Home. Linked active workers keep a conversation working. Plans and waiting items remain quiet.
- Projects use their Orca names, badge colors and local icons. External images fall back to a badge. Shortened courtyard names scroll on hover or keyboard focus unless reduced motion is enabled.

### Fixed
- Pending requests survive incomplete refreshes and settings changes. Read and dismissed replies stay that way across restarts. Resume stays unavailable when chat ownership is unclear.
- Switching machines or choosing Bots or Projects preserves Inbox Zero and the bottom shelves, with counts for the selected scope.
- Ready shows each available worktree once and excludes sleeping worktrees, completed worktrees and past delegated runs. The Idle filter and Sessions still show them.
- Legacy item marks are ignored without resetting chat pins, snoozes or completed turns. Plugin permissions are unchanged.

## [0.1.5] - 2026-12-28

### Added
- Inbox, Sessions and Courtyard show emoji and Orca mascots with their colors and outfits. Bot Hub reads the artwork from the installed copy of Orca.

### Fixed
- Large uploaded portraits now use fast, cached thumbnails on supported Orca runtimes across Windows, Linux and macOS. A cleared avatar no longer shows an old upload.

### Changed
- Both desktop alerts are off by default. Previously saved choices still apply.
- The Simplified Chinese Courtyard now labels the Read area “忘忧亭 · 已看”.

## [0.1.4] - 2026-12-27

### Fixed
- Bot Hub now checks bundled and common Windows install locations for the CLI and finds user-local Linux installs. It accepts quoted paths, home directory shortcuts, Windows environment variables and CLI output with a UTF-8 byte order mark.
- A slow first refresh shows a connection message. If the local CLI is missing, all three views show where to set its path, with examples and a refresh button. Discovery warnings only mention a previous list when one exists.
- Idle projects appear on the Courtyard lawn when no bots are in view or the Projects filter is selected. Labels have more vertical room in narrow sidebars.
- Windows paths with different slash styles now match the same worktree. Incomplete machine lists preserve the selected machine, and incomplete chat lists keep affected sessions read-only until verified.

## [0.1.3] - 2026-12-27

### Fixed
- Unrelated replies in a linked chat no longer replace an item's preview, bring a dismissed item back to Inbox or mark it as interrupted. Clicking the item still opens the linked chat.
- Item updates, new comments and activity from linked workers can bring dismissed items back. Existing dismissals carry over for quiet items on upgrade.

### Changed
- Use `Dismiss locally` on `Planned` or `Waiting` items to move them to `Done` in Bot Hub while keeping them open in Orca. Use `Restore to Inbox` to bring them back. `Working` and `Needs you` rows stay protected.

## [0.1.2] - 2026-12-26

### Changed
- **Inbox triage aligned with live work**:
  - Removed `Mark done` from active `Working` and `Needs you` rows and removed `Snooze` from `Needs you` rows across quick actions, context menus, and worker handlers, while keeping `Pin` available on every row and `Snooze` available for `Working` rows.
  - Decoupled Inbox triage from live runtime state: snoozing a `Working` thread moves it to the `Snoozed` shelf in Inbox while preserving its real `Working` status across the header counters, bottom Orca status bar, **Sessions** tree, **Courtyard**, and side-chat close protection; clicking the `Working` counter now reveals pinned and snoozed active runs together.
- **Shorter desktop notifications**:
  - Simplified notification titles to `Name · Status` (`Needs you` / `Interrupted` / `Done`; `待拍板` / `中断` / `完成`), omitting the `[Local]` / `[本机]` prefix on the local machine and appending the machine name in parentheses only for paired remote hosts.
  - Shortened fallback notification bodies to `Home chat` / `Item` (`主聊` / `待办`) and kept `hideNotificationDetails` limited to the short status label and generic session count.

## [0.1.1] - 2026-12-25

### Fixed
- Fixed a false “Local: Incomplete results” warning on machines with more than 100 worker dispatches. Bot Hub now ignores Orca’s standard pagination hint when following `nextCursor` and still reports incomplete reads.

## [0.1.0] - 2026-12-25

Initial open-source release.

### Highlights
- **Three sidebar views in one unified panel**:
  - **1. Inbox** *(default)*: Triage queue with pinned threads, `Needs you` / `Interrupted` / `New reply` priority at the top, bottom-docked `Working` / `Snoozed` / `Done` shelves, smart wake-up on urgent events, and 500 ms anti-misclick shift protection.
  - **2. Sessions**: Stable per-machine tree for bot home chats, side chats, open items (`planned`, `working`, `waiting`, `needs_you`), project git worktrees, and active workers, with one-click focus and cross-machine workspace fallback + bottom preview bar.
  - **3. Courtyard**: Day/night adaptive forest courtyard overview across four live zones (`Needs attention`, `Read`, `Working`, `Ready`) with automatic pagination and zone-level batch actions.
- **Filter-linked header & persistent filters**: Six status counters in the sticky header update live with **Machine + Scope (`All` / `Bots` / `Projects`) + Search** across all three views while keeping the bottom Orca status bar global; scope and host selections persist across reloads (`filters.v1`) with safe fallback.
- **Safe side-chat closing** *(Orca `1.4.321+` on both machines)*: Direct single side-chat close and 3-day / 7-day batch cleanup with confirmation summary dialog, `lastActivityAt` pre-flight verification, active/waiting chat protection, and host-level refusal safeguards.
- **Bilingual UI & documentation (`en` / `zh-CN`)**: Shared 201-key translation catalog following Orca's language automatically (`language: auto / en / zh-CN`), paired with English and Simplified Chinese user-facing READMEs and 14 synthetic 1600×1000 WebP visuals.
- **Cross-platform, resilient & privacy-first**:
  - Single-machine ready out of the box (auto-hides host dropdown), with multi-machine paired aggregation, `nextCursor` pagination, bounded per-host concurrency, fail-closed settings gating, and read-only degradation for incomplete rosters or missing runtime status.
  - Cross-platform Orca CLI auto-detection for macOS, Linux (`orca-ide`), and Windows (native `orca.exe`), plus explicit `orcaCliPath`.
  - Opt-in SSH remote avatar loading (`fetchRemoteAvatars: false` by default, capped at 2 concurrent SSH requests per host), `hideNotificationDetails` privacy mode, zero runtime dependencies, and 169 offline tests + 32 bilingual light/dark layout checks.
