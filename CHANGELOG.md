# Changelog

All notable changes to **HistoryGuard** will be documented in this file.

## [1.2.2] - 2026-12-06

### Changed
- **Lighter background start-up**: Chrome restarts the background service worker on most page visits, and it used to load all eight language packs just to validate the language setting. That check now lives in a small separate module, so the worker no longer loads the translations. The rule matcher also keeps compiled patterns across cleanups and rule toggles instead of recompiling them.
- **Smaller codebase**: Merged duplicated error and message handling in the background worker and popup, and removed unused locale keys, HTML attributes, CSS rules, and build-script options. No changes to rules, matching, or stored data.

### Fixed
- The *clear rules* and *reset stats* confirmation now closes even if the extension's background page stops responding; it used to stay open with the error banner showing.

## [1.2.1] - 2026-11-30

### Changed
- **Fewer toolbar icon updates**: The background service worker no longer resets the icon of every open tab each time Chrome wakes it up (which happens on most page visits after 30 seconds of inactivity). A full icon sync now runs once per browser session, and again after the extension is disabled, re-enabled, reloaded, or updated. If that sync fails, it is retried on the next wake-up.

## [1.2.0] - 2026-11-30

### Changed
- **Rules without a port now match any port** ⚠️: Existing rules are affected too. For example, `*://*.example.com/*` now also deletes history for `https://example.com:8443/`, and `*://localhost/*` covers every local port. Add an explicit port (e.g. `*://localhost:3000/*`) to keep a rule limited to one port.
- **Explicit ports, including default ones, match only that port**: `https://example.com:443/*` matches `https://example.com/` but not `https://example.com:8443/`.
- **Import on macOS / Linux / ChromeOS**: Clicking *Import rules* now opens HistoryGuard in a full tab before showing the file picker, because the popup closes when the file dialog takes focus on these platforms.

### Fixed
- **Over-broad `www.` wildcard rules**: `*://www.*.com/*` is no longer normalized to `*://*.*.com/*`, which matched every `.com` site. Rules saved by earlier versions are still stored as `*://*.*.com/*`; edit or delete them. Re-adding the original pattern creates a second rule and leaves the old one active.
- **Paths with non-ASCII or special characters never matched**: Rule paths are now encoded by the browser's own URL parser, the same way history URLs are, so rules like `https://zh.wikipedia.org/wiki/中文*` or `*://example.com/a{b}` match. `#` in a rule is matched literally.
- **Hostnames with underscores**: Quick add on hosts such as `my_host.example.com` now works. On other hosts the rule validator does not accept (e.g. labels ending in `-`), quick add is disabled instead of producing a rule that fails to save.
- **Lost cleanup errors**: When scanning existing history, a failed delete is no longer hidden by later successful deletes. Adding or importing rules only reports errors from that operation, not older unrelated ones. A fully successful cleanup clears an earlier error, as a successful real-time delete already did.
- **Popup feedback**: The "cleaned N entries" message and a partial-failure error now show together. Rule toggle, delete, and inline edit report background errors, and a failed toggle restores the checkbox state.
- **Packaging**: `npm run pack` reports `Missing required manifest asset` instead of a raw `ENOENT` when a manifest file is missing.
- The version badge in Settings always reads the version from the manifest instead of falling back to a hardcoded value.
- **Clear-rules confirmation layout**: The *Confirm* and *Cancel* buttons no longer wrap into multiple lines next to the confirmation text.
- **CJK fonts per language**: Japanese, Traditional Chinese, and Korean now use matching system fonts (Yu Gothic UI / Meiryo, Microsoft JhengHei UI, Malgun Gothic) instead of the Simplified Chinese font.
- **Shorter translations that fit the popup**: Shortened the header status line (English, Spanish, French, German, Korean) and the "quick add unavailable" placeholder (all non-Chinese languages) so they no longer wrap or get cut off. The German rule input placeholder drops the "z. B." prefix to fit.
- **French typography**: Colons, semicolons, question marks, and guillemets now use non-breaking spaces, so punctuation never wraps onto its own line.
- When import opens in a full tab, the popup layout is centered instead of pinned to the left edge.
- **Plural forms**: Singular/plural selection now follows each language's plural rules via `Intl.PluralRules` (e.g. French shows "0 règle").

## [1.1.0] - 2026-11-25

### Added
- **Multi-language UI**: Added 8 built-in languages (`简体中文`, `繁體中文`, `English`, `日本語`, `한국어`, `Español`, `Français`, `Deutsch`) with automatic browser language detection and instant switching in Settings.
- **Overview donut chart & inline editing**: Added a 2-page Stats overview (SVG donut chart + detailed metrics) and inline rule editing (`Enter` to save / `Esc` to cancel).
- **Privacy policy & release packaging**: Added bilingual [PRIVACY.md](PRIVACY.md), footer links with version info in Settings, and a clean Chrome Web Store package builder (`npm run pack`).

### Changed
- **Faster rule matching & cleanup**: Improved matching and batch history cleanup efficiency, reduced redundant toolbar icon updates, and streamlined popup rendering.
- **Minimal permissions**: Removed redundant `activeTab` permission while keeping `history`, `storage`, and `tabs`.

## [1.0.0]

### Added
- Initial Chrome Manifest V3 release with real-time history filtering, optional scan-on-add cleanup, 3-state toolbar icons (blue / green / gray), quick add from the active tab, JSON import/export, bulk rule actions, and per-rule/global cleanup statistics.
