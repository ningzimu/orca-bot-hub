# AGENTS.md

Instructions and engineering invariants for AI coding agents working on **Bot Hub for Orca** (`bot-hub`).

## Project Overview

- **Runtime**: Orca `trusted-worker` plugin (`manifestVersion: 2`, `pluginApi: 1`, `engines.orca: ">=1.4.291"`).
- **Zero dependencies / no build step**: Pure ES modules running on **Node.js `>= 22.0.0`**. Do not add npm dependencies, bundlers, external CDN assets, or compiled artifacts.
- **Documentation boundary**:
  - `README.md` and `README.zh-CN.md` are **user-facing**. Keep them concise, jargon-free, and focused on real Orca user workflows. Do not dump internal storage keys, CLI flags, RPC chunking, or implementation invariants into the READMEs.
  - `SECURITY.md` owns the complete technical trust model, capability breakdown, local storage schema, network/SSH scope, and disclosure policy.
  - `CONTRIBUTING.md` owns contributor setup, dev scripts, and PR guidelines.
  - `AGENTS.md` (this file) owns architecture and strict engineering invariants.

## Architecture Map

```text
src/collect.mjs ──▶ src/model.mjs ──▶ src/worker.mjs ◀──▶ panel/index.html
 (CLI & avatars)     (state model)     (host bridge)        (3-view UI)
```

- `src/collect.mjs` — Cross-platform Orca CLI discovery, per-host polling, bounded concurrency, `nextCursor` pagination, avatar loading via `src/avatars.mjs`.
- `src/avatars.mjs` — Local and opt-in SSH portrait selection, bounded thumbnail queue, in-memory caches and per-sheet RPC replies.
- `src/mascots.mjs` — Read-only static lookup of Orca WebP assets and numeric sprite coordinates. Never execute renderer chunks or distribute host artwork.
- `src/model.mjs` — Chat and project row assembly with nested open item labels and worker signals; status/bucket state machine; triage wake-up; `closeBlocked`/`cleanupBlocked`; notification gating.
- `src/worker.mjs` — Worker lifecycle, fail-closed settings gating, host event subscriptions, chunked RPC snapshot delivery, `filters.v1` & `inbox.v2` persistence, action handlers (`open`, `retry`, `close`, triage, `filters.set`).
- `src/storage.mjs` — `inbox.v2` persistence (deflate compression, quota error code `STORAGE_QUOTA_EXCEEDED`, 7-day orphan pruning) and `filters.v1` normalization.
- `src/close.mjs` — `1.4.321+` version check on both local and target hosts, fresh roster & `lastActivityAt` verification, batched `bot chats close` (≤ 100/batch), refusal reason mapping.
- `src/i18n.mjs` — Paired `en` and `zh-CN` string catalog and locale resolution.
- `panel/index.html` — Self-contained HTML/CSS/JS panel for the three views (`1. Inbox` default, `2. Sessions`, `3. Courtyard`), keyed DOM reconciliation, and keyboard/IME handling.
- `tests/*.test.mjs` — Offline unit & regression suites (`audit`, `avatars`, `close`, `collect`, `hub`, `i18n`, `panel`, `portability`).
- `tests/layout.mjs` — Headless Chrome layout matrix covering 2 locales (`en`, `zh-CN`) × 2 themes (`light`, `dark`) × 10 widths (`280–960 px`, 40 cases).
- `tests/fixtures/demo.mjs` & `scripts/demo.mjs` — Pure synthetic data & isolated Chromium/cwebp pipeline generating 7 EN WebPs (`docs/`) and 7 zh-CN WebPs (`docs/zh-CN/`).
- `scripts/smoke-local.mjs` — Manual local diagnostic (anonymous local counts by default; `--remote` polls paired hosts; `--names` prints host/bot names). Never run in CI.

## Non-Negotiable Engineering Invariants

Do not regress any of the following behaviors when modifying code:

### 1. Fail-Closed Settings & Privacy Gating
- Use a monotonic request sequence for `settings.get()`. Discard stale out-of-order responses silently without overwriting newer settings or pausing collection.
- Before initial settings confirm, or when the latest `settings.get()` fails or returns invalid field types (non-boolean privacy/notification flags, non-string paths/filters, non-finite poll interval), **pause polling, avatar loading, and desktop notifications**, keep a dedicated warning visible, retry with backoff (and on manual refresh), and rebuild a silent baseline upon recovery.
- `fetchRemoteAvatars` must default to `false` and trigger **0** `ssh` invocations unless explicitly enabled. When enabled, use non-interactive `ssh -o BatchMode=yes -o ConnectTimeout=2 -o StrictHostKeyChecking=yes` with unambiguous machine aliases only, capped at **2 concurrent SSH fetches per host**, with abort on toggle-off or host removal and 5-minute cache.
- macOS `sips` resizing (> 120 KB avatars) must delete temporary JPEGs immediately after reading.

### 2. CLI Discovery, Polling, Pagination & Degradation
- Resolve the CLI in order from explicit `orcaCliPath` → `ORCA_CLI_COMMAND` (when visible in worker env) → platform defaults. An explicit setting must expand to an absolute executable path and must never silently fall back. Windows requires a native `.exe`, rejects `.cmd`/`.bat` and skips the desktop launcher. Check bundled resources, the user CLI, common installs and then PATH. On Linux check PATH for `orca-ide`, then `~/.local/bin/orca-ide` and `~/.orca/cli/bin/orca`, skipping bare `orca`. On macOS check the app bundles and PATH for `orca`. Strip inherited `ORCA_ENVIRONMENT` and `ORCA_PAIRING_CODE` before spawning CLI.
- Timeouts & concurrency: Start with 5.5 s local and 12 s remote budgets, extending only for queued Bot reads after cache hits (20 s local and 30 s remote caps). Preserve the 900 ms initial merge window, one poll per host and at most **4 concurrent CLI processes** for per-host bot `chats` and `item list` queries. Use wave deadlines, allow for Windows startup, keep slots until exit or bounded cleanup, and serve skipped reads by stable Bot ID. Stagger background item refreshes, prioritize known requests, recheck cache hits before publication and bypass the cache on manual refresh.
- Keep `partial` and row protection independent of the banner. Surface offline machines, failed Bot directories, explicit CLI errors and unassigned questions immediately. Escalate persistent core or widespread gaps after three consecutive host polls. Diagnostics must contain only categories and counts.
- Pagination: `bot item list` and local `orchestration worker-list` must follow `nextCursor` within budget, deduplicate by ID, and guard against repeated cursors. Incomplete pagination or `warnings`/`truncated` marks `partial=true` and must **never** enter the 10 s complete cache or trigger 7-day orphan pruning. Every item cursor gets a fresh deadline within the host cap. A resumed walk that skipped pages remains incomplete. Any incomplete signal on `bot chats` triggers degraded read-only protection.
- Open item states: support `planned`, `working`, `waiting`, `needs_you` / `needs-you` (plus legacy `in_progress`), and retain only read-only Bot attribution evidence from terminal states (`done`, `canceled`, `cancelled`, or `closedAt`). Isolate items with conflicting owner IDs. Fall back to the item number for a blank UID and warn separately about unidentified requests. Preserve active dispatches across gaps and revalidate items before Bot Resume.
- Only chat and project session rows participate in status, triage and counts. Within one host and Bot, attach open items by chat ID, falling back to the owner’s Home. Keep outstanding requests visible even without Home. Only Sessions may expand item labels, which always open their parent chat. Planned, waiting and inactive items never change a chat turn. A linked active dispatch can signal working, below requests for input.
- Cache project metadata by machine. Never fetch external project icons or accept custom SVG. The default lawn keeps each awake, unfinished, idle project worktree at most once and excludes historical delegates. Preserve every active session and let the Idle tile reveal all idle sessions.
- Missing runtime status: when `worktree ps` and `agent list` cannot confirm status, keep last known status and mark `statusUnknown` (`Unverified`). Never guess `Idle` or emit false completion notifications.
- Bot attribution safety: when a host's bot directory or any bot's chat roster is incomplete, use `(envId, normalizedSessionId)` history, `worktreeId → botHome`, and `item.chat.id → bot` indexes to prevent degraded bot chats from becoming retryable projects. Any flat `agent list` chat lacking verified bot attribution and lacking an independent non-`botHome` worktree must remain visible as attribution-unverified with retry disabled (and must not be written into `owners`).
- Offline vs degraded actions: when an entire host is offline, disable host session actions (open, resume, close) while still allowing local triage marks; `stale` or `statusUnknown` rows enforce stricter read-only protection.

### 3. UI Views, Filters, T3 Dock & Persistence
- View order is fixed: **`1. Inbox` (default) | `2. Sessions` | `3. Courtyard`**.
- Sticky header: 6 status counters (`Needs you`, `Error`, `Working`, `New replies`, `Idle`, `Read`) are identical across all three views and update live with **Machine + Scope (`all`/`bots`/`projects`) + Search**. Clicking one of the 6 status tiles filters rows **without** zeroing the other 5 tiles. The bottom Orca status bar always reports global totals across all connected hosts.
- Filter persistence (`storage:own` key `filters.v1`): persist only `{ scope, host }`, never search text or status-tile selection. An online paired machine with 0 rows stays selected across all three views (0 rows, 0 counts, 0 courtyard batch targets) and must not silently widen to `all` or overwrite `host` when changing `scope`. Reset persisted `host` to `all` only when remote environments are disabled or a successful discovery confirms that host is no longer in the pollable set (unpaired, excluded by `remoteEnvironmentsFilter`, or renamed out of filter).
- Inbox layout & priority: pinned active threads first, then `Needs you`, `Interrupted`, `New reply`, `Read`, and `ready` (reactivated threads). **Snoozed** and **Done** take precedence over **Pin**. `Working`, `Snoozed`, and `Done` dock at the bottom (`Done` collapsed by default); machine and scope changes preserve the dock. Only search and status matches confined to the bottom shelves use `.inbox-dock.flat`.
- Hide Mark done for `working` and `needs_you` in both quick actions and context menus. Also hide Snooze and close open presets for `needs_you`. Enforce these gates against the live row before any Worker write, including the legacy `done` alias. Remove incompatible persisted marks even on the same turn and bucket. Pin remains available in every state.
- Snoozed work stays `working` in the status bar, header, Sessions, Courtyard, and close guards. Inbox puts it in Snoozed with a countdown. The Working shelf counts only non-snoozed workers, including separately indicated pins. Selecting the Working tile reveals pins and expands both matching shelves. Quiet replies, reads and errors count as idle until restored.
- A normal completion stays snoozed until the deadline and consumes no notification cooldown. New `Needs you` or `Interrupted` wakes early and follows the usual 30 s per-chat cooldown.
- Desktop notifications default to off for both event types. Explicitly enabled notifications use `name · short status` with a localized machine suffix only for remote hosts. Use the session title (up to 48 graphemes) or the short Home chat fallback. With `hideNotificationDetails`, show only the short status and generic session count.
- Anti-misclick & auto-archival: 500 ms shift guard on background moves in Inbox (skipped for 500 ms after user click/input). Courtyard `Read` auto-archives 45 s after leaving workspace or 180 s from marked-Read time.
- Focus & `/clear`: verify root `chatId` + bot name on `bot chats open` receipts so `/clear` successor `sessionId`s succeed; fallback to `sessionId` only when legacy receipt omits `chatId`. Remote bot chats with `workspaceId` fall back to opening the mirrored workspace after 1.2 s with bottom preview bar.
- No dead detail drawer: do not re-introduce unreachable detail drawers or hidden `agent read` RPCs. All keyboard handlers must ignore events during IME composition.

### 4. Side-Chat Closing Safety
- Require Orca `>= 1.4.321` on both local and target hosts before calling `bot chats close`.
- **Single close**: submits directly on menu click (no modal), passes observed `lastActivityAt`, re-verifies against fresh roster, blocks `working` / `needs_you` (also disabled in menu) and offline/stale/unverified rows, and rejects if activity changed since click. Manual single close permits closing `interrupted` side chats.
- **3-day / 7-day batch cleanup**: spans all side chats for that bot on that host (`>= 72h` / `>= 168h` by `lastActivityAt`, including collapsed/filtered rows), shows a confirmation dialog summarizing machine, bot, age threshold, and count (`Cancel` focused by default), re-verifies every batch (≤ 100 IDs), and additionally skips Home, `interrupted`/`error`, and untimestamped chats.

### 5. Bilingual, Privacy & Visual Asset Rules
- Every UI string must exist in both `en` and `zh-CN` in `src/i18n.mjs` with matching placeholders (`tests/i18n.test.mjs`).
- Never commit real user data, private hostnames, personal emails/paths, chat transcripts, or third-party copyrighted characters. All tests and screenshots must use purely synthetic data (`tests/fixtures/demo.mjs`).
- `orca-plugin.json` registers the 1 EN cover + 6 EN screenshots (`docs/`). The 7 zh-CN WebPs (`docs/zh-CN/`) are for `README.zh-CN.md` only and must stay 1600×1000 single-frame VP8 with zero EXIF/XMP/ICC metadata. Record any visual asset changes in `docs/ASSETS.md`.

## Verification Checklist

Run before finishing any change (never close real user chats or alter unrelated plugins):

```sh
npm test                       # Offline unit & regression tests (all must pass)
npm run test:layout            # 40-case EN/zh-CN × Light/Dark × 10-width layout matrix (required for UI/i18n edits)
orca plugin validate .         # Manifest schema & capability validation (Linux: orca-ide)
orca plugin inspect . --json   # Package file count, bytes, contentHash, valid=true
orca plugin check .            # Plugin health check
orca plugin test . --json      # Run test suite via Orca CLI
git diff --check               # Zero trailing whitespace or conflict markers
```

For public release prep or clean root-commit verification, also run `orca plugin release-entry . --json` on the final commit and verify `git diff --check "$(git hash-object -t tree --stdin </dev/null)" HEAD` exits `0`.
