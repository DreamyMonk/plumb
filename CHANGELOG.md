# Changelog

## Unreleased

### Added

- A link in Settings to report a security problem privately

## 0.2.0 (2026-12-28)

Plumb is now a desktop app, and open source under the GNU AGPL, version 3 or later.

### Added

- A choice of AI: Anthropic, OpenAI, Gemini, OpenRouter, Ollama, LM Studio or any OpenAI-compatible service
- A new logo and app icon
- A Windows installer, with build settings for macOS and Linux
- Settings screen, with keys encrypted by the operating system
- Desktop notifications for alerts, and an option to keep running in the system tray
- CSV, TSV and JSON Lines files up to 20 GB
- Bringing data over from the browser version

### Changed

- The app no longer runs a local website, so the password login is gone
- HTTP streams use their own port, 4780, and the address is now `/ingest/<id>`. Pipelines set up for the browser version need the new address.

### Fixed

- A stream request that doesn't declare its size can no longer go past the 50 MB limit
- A message sent while a chat was still loading no longer goes to a new chat
- The chat list stays visible in small windows

## 0.1.0

The first version, which ran in a browser.
