# Security

## Reporting a vulnerability

Please don't open a public issue. Use [private vulnerability reporting](https://github.com/DreamyMonk/plumb/security/advisories/new) instead, and include the steps to reproduce it and your Plumb version, which is shown in Settings.

Fixes go into the latest release only.

## What counts

- Reading or changing a user's data from a website, another computer or another user account
- SQL from the AI, or content inside a data file, that changes data, reads files or reaches the network
- Personal data that Plumb recognizes reaching the AI service unmasked
- Getting a saved API key or password out of the app

## Known limits

- Anyone who can use your computer account can open Plumb and its data folder.
- Masking is automatic and can miss personal data in free text. [PRIVACY.md](docs/PRIVACY.md) explains how to mask a column yourself.
- Stream data from other computers, if you allow it, isn't encrypted on the network.
- Installers aren't code-signed yet.
