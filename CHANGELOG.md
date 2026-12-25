# Changelog

All notable changes to **Bot Hub for Orca** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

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
