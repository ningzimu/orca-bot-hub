# Security Policy

## Supported Versions

| Version | Supported |
| --- | --- |
| `0.1.x` | Yes |

## Notification and avatar defaults

| Setting | Default | Scope |
| --- | --- | --- |
| `notifyOnNeedsYou` | Off | Requests for input and interruptions |
| `notifyOnDone` | Off | Top-level bot completions |
| `hideNotificationDetails` | Off | Hides names and titles in enabled notifications |
| `preferCustomAvatar` | On | Uploaded images, emoji and local Orca mascot artwork |
| `fetchRemoteAvatars` | Off | Additional opt-in required for paired machine portraits |

Only explicit `true` values enable desktop alerts. Upgrading leaves saved choices intact.

## Security Model & Trust Boundaries

Bot Hub for Orca executes as an Orca `trusted-worker` (a local process under the current OS user) and declares six manifest capabilities (`storage:own`, `settings:own`, `notifications:show`, `workspace:read`, `workspace:write`, `agent:read`).

Key design invariants and boundaries:

- **Fail-closed settings gating**: Before initial settings are confirmed, or when the latest `settings.get()` read fails or returns invalid setting types (such as non-boolean privacy/notification flags, non-string paths/filters, or a non-finite poll interval), Bot Hub pauses polling, avatar fetches, and notifications, displays a warning, and retries until valid settings load, then rebuilds a silent baseline. Stale out-of-order responses from earlier reads are safely discarded.
- **No plugin telemetry or external author servers**: Bot Hub itself never sends data to author-hosted endpoints or third-party analytics services. Normal network traffic is limited to Orca's own paired-machine CLI channel, optional user-enabled SSH avatar fetches, and downstream host/model-provider requests when the user explicitly clicks **Resume**.
- **Read-only background polling & local CLI roster scope**: Background polling invokes read-only Orca CLI subcommands (`environment list`, `worktree ps`, `repo list`, `agent list`, `bot list`, `bot chats`, `bot item list`, and local `orchestration worker-list`). Setting `includeRemoteEnvironments: false` stops the plugin's own remote environment discovery (`environment list`) and all per-host `--environment=<id>` polling; keeping remote environments enabled while narrowing `remoteEnvironmentsFilter` still queries `environment list` to discover paired hosts and then restricts subsequent per-host polling to matching machines. In both cases, Orca's local `orca bot list` CLI (e.g. `v1.4.321`) still queries paired machines' bot rosters in parallel by default; Bot Hub discards excluded remote rows on receipt.
- **Project metadata** is cached in memory per machine for 30 seconds. The worker accepts hex badge colors, recognized text symbols and inline base64 PNG, JPEG or WebP with matching file signatures and a 2 MiB input limit. It uses the same bounded thumbnail queue and fallback image checks as local portraits. The panel requests images by host and content hash, draws fixed local shapes for supported icon names and falls back to initials. External URLs, SVG markup and paths are never fetched or executed.
- **Local portraits** use avatar fields from the bot home’s `bot.json` and, for uploads, `avatar.png`. Homes without `bot.json` can use legacy PNG, JPEG or WebP images. The worker checks file signatures and limits uploads to 2 MiB. When available, `Bun.Image` limits decoding to 4 million pixels and creates in-memory WebP thumbnails up to 128 × 128 at quality 82, two at a time. Each queue holds up to 32 waiting jobs and 8 MiB of encoded data. Cancellation releases queued inputs immediately. Without a native decoder, the worker checks container structure and dimensions against the same pixel limit before passing through images up to 512 KiB. On macOS, the fallback uses `sips` above 120 KB and removes its temporary input and JPEG immediately after reading. Oversized or unreadable portraits follow the same fallback as missing portraits.
- **Mascots** use the local Orca installation, including for paired bots. The worker reads static filename mappings, inline WebP data and numeric JSON sprite coordinates from renderer assets. It never executes renderer code, downloads art or loads SVG markup from those files. No Orca artwork ships in the repository. The worker shares sheets by content hash and the panel requests the size it needs. Portraits and sheets are cached in memory only.
- **Missing portraits** use a stable hash of the machine ID and Bot ID (or Bot name if the ID is missing) to select one of 19 active Orca mascots and seven light colors. Retired S2 remains available for explicit selections only. These local assignments never modify Bot settings or storage and require no SSH. With remote fetching off, only locally assigned portraits may cross the panel bridge for paired bots. If artwork is unavailable or custom avatars are disabled, the panel uses the bundled rounded icon.
- **Opt-in SSH** requires both avatar switches. Bot Hub uses `ssh -o BatchMode=yes -o ConnectTimeout=2 -o StrictHostKeyChecking=yes` with an unambiguous paired machine alias. A Python 3 reader returns only the avatar selection, color, outfit and applicable image bytes. The worker limits SSH to two concurrent reads per host, caches results for five minutes and cancels reads when settings change or a host is removed.
- **Polling limits**: Each machine has one poll in flight and at most four concurrent bot queries. The 5.5 s local and 12 s paired budgets can grow with queued reads, up to 20 s and 30 s respectively. Background refresh staggers complete item lists on larger rosters, prioritizes outstanding questions and reuses results for at most 10 seconds. Manual refresh bypasses this cache. Bot Hub rechecks changed sessions and expired lists before publication. Continuations share the machine limit. An incomplete walk can resume from an in-memory cursor, but cannot enter the complete cache or authorize pruning.
- **Warnings and diagnostics**: Isolated timeouts and partial reads do not raise a banner. Unverified sessions remain read-only. Offline machines, unavailable bot directories, explicit CLI errors and unassigned requests for input are reported immediately. Three consecutive polls with an incomplete directory or runtime source, failures affecting multiple bots (or the only bot), or multiple unknown session states (or the only session) trigger a warning for that machine. The streak follows the paired machine ID across renames and language changes. The latest poll’s in-memory diagnostics contain only failure categories, source counts, unverified row counts and the failure streak. They exclude command output, names, paths and chat content.
- **Automatic local writes vs. user-triggered session/clipboard writes**:
  - Automatic plugin updates are limited to Orca status bar updates, desktop notifications (per user settings), and three local `storage:own` keys: `inbox.v2` (triage/read state with viewed timestamps and dismissed flags keyed by `[envId, botOrProjectName, "chat", sessionId]`, falling back to the row ID when no display name is present, without storing full chat transcripts; orphans pruned after 7 days missing in full online polls), `locale` (detected UI locale), and `filters.v1` (scope and machine selection only, never search text or status filters).
  - Latest prompts, replies and open items stay in memory. The panel receives item numbers, titles and states under their owning chats, plus a summary of outstanding questions. Child links resolve to the chat key. Bot Hub never modifies Orca items. Legacy item keys are ignored when reading local marks and triage. Read and dismissed marks track the underlying chat even while a request or active worker changes its displayed status.
  - A missing or closed chat routes open items to the owner’s Home on the same machine and bot. If the owner’s Home is missing or ambiguous, pending questions remain visible as a warning. A conflicting bot ID or a missing item identifier triggers a separate warning without attaching the item or exposing its contents. Incomplete pages preserve known unanswered requests across settings changes and side-chat closures until resolution or confirmed removal of the bot or machine.
  - Even closed items provide read-only evidence of Bot ownership when a chat roster is unavailable. Neither an item link alone nor an ambiguous session ID can authorize Resume. A known active dispatch stays protected across failed item reads. Before sending a Bot resume, the worker rechecks the chat roster, all item pages and any relevant local worker state. An incomplete check blocks the send.
  - All session/host write actions (open/focus, `agent send` resume, `bot chats close`) and clipboard writes require explicit user clicks.
- **Protected side-chat closing (plugin pre-flight + host enforcement)**:
  - **Plugin pre-flight**: Both single **Close side chat** and 3/7-day batch cleanup verify the user-observed `lastActivityAt` timestamp against a fresh roster before sending `bot chats close`, actively block `working` and `needs_you` chats (also disabled in the UI menu) as well as offline/stale/unverified rows, and reject execution if activity changed after clicking.
  - **Batch-only extra guards**: 3/7-day batch cleanup additionally requires explicit confirmation and skips Home chats, `interrupted` / `error` chats, and chats without a valid activity timestamp (manual single close permits closing an `interrupted` side chat).
  - **Host-level guard**: Orca `bot chats close` (verified `1.4.321+` on both local and target hosts before calling) enforces its own refusal rules for home chats, open items, running workers, unread mail, pending requests, working/waiting chats, automations, external channels, group/teammate/worker chats, and currently viewed chats.
- **CLI path hygiene**. Bot Hub strips paired quotes and expands a leading home directory shortcut and Windows `%VARIABLE%` references without a shell. An explicit `orcaCliPath` must resolve to an absolute executable path and never silently falls back to another binary. On Windows, discovery checks the bundled CLI before user and system installs and PATH. It skips known desktop launchers and requires a native `.exe`, excluding `.cmd` and `.bat`. Linux discovery skips the system Orca screen reader. Bot Hub removes inherited `ORCA_ENVIRONMENT` and `ORCA_PAIRING_CODE` before invoking the CLI.

## Reporting a Vulnerability

**Please do not report security vulnerabilities in public GitHub issues.**

Instead, please report them privately via GitHub Security Advisories:

- Open a private vulnerability report at: `https://github.com/ningzimu/orca-bot-hub/security/advisories/new`

Please include:
- A clear description of the vulnerability and potential impact
- Reproduction steps or a minimal proof of concept
- Affected plugin version, Orca version, and operating system

We will acknowledge receipt as soon as possible and coordinate a fix and disclosure timeline with you.

## Privacy Reminder for Public Bug Reports

When opening a public issue or PR, **never** include:
- Raw chat transcripts or bot replies
- Unredacted screenshots containing real sessions, workspace paths, or machine names
- Authentication tokens, SSH configurations, or Orca pairing codes
- Raw plugin storage dumps or `npm run smoke -- --names` output
