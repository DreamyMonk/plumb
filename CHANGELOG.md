# Changelog

## 0.2.0 (unreleased)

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

## 0.1.0

The first version, which ran in a browser.
