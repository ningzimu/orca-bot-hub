# Visual Assets & Provenance

All visual assets distributed in this repository are original to **Bot Hub for Orca** or deterministically rendered from synthetic fixtures. None contain third-party copyrighted characters, trademarks, real user sessions, or EXIF, XMP, ICC, or personal metadata (the JPEG backdrops contain only a standard JFIF format header). All assets listed below are redistributable under the repository's [MIT License](../LICENSE).

The v0.1.5 Chinese cover and both Chinese Courtyard screenshots were regenerated with the synthetic fixtures to show “忘忧亭 · 已看”. Runtime Orca artwork is never used in these screenshots or distributed with the plugin.

## Asset Inventory

| Path | Dimensions & Format | Purpose | Origin & Provenance | License |
| --- | --- | --- | --- | --- |
| `assets/icon.png` | 256 × 256 PNG (RGBA) | Plugin icon for Orca catalog & settings | Original abstract panel icon created for Bot Hub for Orca (no EXIF, XMP, ICC, or personal metadata) | MIT |
| `panel/assets/bg-courtyard-light.jpg` | 1024 × 1536 JPEG | Forest Courtyard daytime backdrop (light theme) | Original minimalist architectural forest courtyard artwork generated with GPT Image 2.5 for this project; contains no third-party characters or trademarks and no EXIF/XMP/ICC metadata (standard JFIF header only) | MIT |
| `panel/assets/bg-courtyard-dark.jpg` | 1024 × 1536 JPEG | Forest Courtyard nighttime backdrop (dark theme) | Original minimalist architectural forest courtyard artwork generated with GPT Image 2.5 for this project; aligned to the same 1024 × 1536 coordinate system as the light backdrop; no EXIF/XMP/ICC metadata (standard JFIF header only) | MIT |
| `panel/assets/bot.svg` | `64 × 64` `viewBox` SVG | Fallback when portraits are disabled or local Orca artwork is unavailable | Original code-authored geometric SVG | MIT |
| `panel/assets/terminal.svg` | `64 × 64` `viewBox` SVG | Default geometric project/terminal fallback icon | Original code-authored geometric SVG | MIT |
| `panel/index.html` *(inline SVGs)* | `12 × 12` / `24 × 24` `viewBox` SVG | Disclosure chevron and seven project symbols (layers, folder, code, terminal, box, database, star) | Original code-authored minimal stroke SVGs embedded in `panel/index.html` | MIT |
| `docs/cover.webp` | 1600 × 1000 static VP8 WebP | Orca catalog cover image | Deterministically rendered by `scripts/demo.mjs` using synthetic English data from `tests/fixtures/demo.mjs`; single VP8 chunk with `-metadata none` (no EXIF, XMP, ICC, or animation) | MIT |
| `docs/screenshots/inbox-light.webp` | 1600 × 1000 static VP8 WebP | Inbox view showcase (English, light theme; registered in `orca-plugin.json`) | Rendered by `scripts/demo.mjs` from `tests/fixtures/demo.mjs` (synthetic data; no EXIF/XMP/ICC metadata) | MIT |
| `docs/screenshots/inbox-dark.webp` | 1600 × 1000 static VP8 WebP | Inbox view showcase (English, dark theme with context menu; registered in `orca-plugin.json`) | Rendered by `scripts/demo.mjs` from `tests/fixtures/demo.mjs` (synthetic data; no EXIF/XMP/ICC metadata) | MIT |
| `docs/screenshots/tree-light.webp` | 1600 × 1000 static VP8 WebP | Sessions tree showcase (English, light theme; registered in `orca-plugin.json`) | Rendered by `scripts/demo.mjs` from `tests/fixtures/demo.mjs` (synthetic data; no EXIF/XMP/ICC metadata) | MIT |
| `docs/screenshots/tree-dark.webp` | 1600 × 1000 static VP8 WebP | Sessions tree showcase (English, dark theme; registered in `orca-plugin.json`) | Rendered by `scripts/demo.mjs` from `tests/fixtures/demo.mjs` (synthetic data; no EXIF/XMP/ICC metadata) | MIT |
| `docs/screenshots/courtyard-light.webp` | 1600 × 1000 static VP8 WebP | Courtyard view showcase (English, light theme; registered in `orca-plugin.json`) | Rendered by `scripts/demo.mjs` from `tests/fixtures/demo.mjs` (synthetic data; no EXIF/XMP/ICC metadata) | MIT |
| `docs/screenshots/courtyard-dark.webp` | 1600 × 1000 static VP8 WebP | Courtyard view showcase (English, dark theme; registered in `orca-plugin.json`) | Rendered by `scripts/demo.mjs` from `tests/fixtures/demo.mjs` (synthetic data; no EXIF/XMP/ICC metadata) | MIT |
| `docs/zh-CN/cover.webp` | 1600 × 1000 static VP8 WebP | Simplified Chinese cover image (not registered in `orca-plugin.json`) | Deterministically rendered by `scripts/demo.mjs` using synthetic Simplified Chinese data from `tests/fixtures/demo.mjs`; single VP8 chunk with `-metadata none` (no EXIF, XMP, ICC, or animation) | MIT |
| `docs/zh-CN/screenshots/inbox-light.webp` | 1600 × 1000 static VP8 WebP | Inbox view showcase (Simplified Chinese, light theme; for `README.zh-CN.md` only) | Rendered by `scripts/demo.mjs` from `tests/fixtures/demo.mjs` (synthetic Simplified Chinese data; no EXIF/XMP/ICC metadata) | MIT |
| `docs/zh-CN/screenshots/inbox-dark.webp` | 1600 × 1000 static VP8 WebP | Inbox view showcase (Simplified Chinese, dark theme with context menu; for `README.zh-CN.md` only) | Rendered by `scripts/demo.mjs` from `tests/fixtures/demo.mjs` (synthetic Simplified Chinese data; no EXIF/XMP/ICC metadata) | MIT |
| `docs/zh-CN/screenshots/tree-light.webp` | 1600 × 1000 static VP8 WebP | Sessions tree showcase (Simplified Chinese, light theme; for `README.zh-CN.md` only) | Rendered by `scripts/demo.mjs` from `tests/fixtures/demo.mjs` (synthetic Simplified Chinese data; no EXIF/XMP/ICC metadata) | MIT |
| `docs/zh-CN/screenshots/tree-dark.webp` | 1600 × 1000 static VP8 WebP | Sessions tree showcase (Simplified Chinese, dark theme; for `README.zh-CN.md` only) | Rendered by `scripts/demo.mjs` from `tests/fixtures/demo.mjs` (synthetic Simplified Chinese data; no EXIF/XMP/ICC metadata) | MIT |
| `docs/zh-CN/screenshots/courtyard-light.webp` | 1600 × 1000 static VP8 WebP | Courtyard view showcase (Simplified Chinese, light theme; for `README.zh-CN.md` only) | Rendered by `scripts/demo.mjs` from `tests/fixtures/demo.mjs` (synthetic Simplified Chinese data; no EXIF/XMP/ICC metadata) | MIT |
| `docs/zh-CN/screenshots/courtyard-dark.webp` | 1600 × 1000 static VP8 WebP | Courtyard view showcase (Simplified Chinese, dark theme; for `README.zh-CN.md` only) | Rendered by `scripts/demo.mjs` from `tests/fixtures/demo.mjs` (synthetic Simplified Chinese data; no EXIF/XMP/ICC metadata) | MIT |

## README Videos

The [English](../README.md) and [Simplified Chinese](../README.zh-CN.md) videos show the plugin with synthetic data from `tests/fixtures/demo.mjs` and an original soundtrack. GitHub hosts both videos as attachments outside the repository.

## Synthetic Demo Pipeline (Bilingual)

Both the English set (`docs/`, used by `README.md` and `orca-plugin.json`) and the Simplified Chinese set (`docs/zh-CN/`, used exclusively by `README.zh-CN.md` so `orca-plugin.json` stays within its 6-screenshot catalog cap) are produced without connecting to Orca, paired hosts, or SSH.

The 0.1.6 refresh renders all 14 previews with synthetic requests, the rounded Bot fallback icon and matching rounded corners for all avatars and project badges. The Sessions screenshots and covers show open items under their chats with left-aligned arrows matching worktrees. The seven small project symbols are original inline strokes in `panel/index.html` selected by name. No user project artwork or remote icon files are bundled. The isolated demo skips the Orca catalog and shows the bundled fallback.

1. `tests/fixtures/demo.mjs` defines a frozen timestamp, fictional hosts (`Local` and `Studio` in English; `本机` and `工作室` in Simplified Chinese), fictional bots (`Atlas`, `Nova`, `Pulse`, `Reed`, `Echo`, `Fern`, `Orbit`), sample projects (`sample-api`, `sample-web`) with git worktrees/branches (`cache`, `search`), localized synthetic titles/snippets, and canvas-drawn geometric portraits.
2. `scripts/demo.mjs` renders the real `panel/index.html` inside an isolated headless Chrome/Chromium profile with strict Content-Security-Policy (`connect-src 'none'`), encodes with `cwebp -metadata none -sharp_yuv`, and asserts exact `1600 × 1000` dimensions, single-chunk VP8 format (no EXIF, XMP, ICC, or personal metadata), and size limits.

To regenerate the showcase images locally:

```sh
npm run demo                     # Regenerate both en (docs/) and zh-CN (docs/zh-CN/) sets (14 WebPs total)
npm run demo -- --locale en      # Regenerate only the English set
npm run demo -- --locale zh-CN   # Regenerate only the Simplified Chinese set
```

*(Requires Chrome/Chromium — override with `CHROME=/path/to/chrome` — and `cwebp` on `PATH`.)*
