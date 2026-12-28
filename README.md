<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="resources/brand/logo-dark.svg">
    <img src="resources/brand/logo.svg" alt="Plumb" width="360">
  </picture>
</p>

<p align="center">Clean messy data, ask it questions, forecast it and build dashboards, in a desktop app that keeps your files on your computer.</p>

<p align="center">
  <a href="https://github.com/DreamyMonk/plumb/actions/workflows/ci.yml"><img src="https://github.com/DreamyMonk/plumb/actions/workflows/ci.yml/badge.svg" alt="CI status"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-592bf2" alt="License: AGPL-3.0"></a>
</p>

![The Timeline, showing daily revenue with unusual days marked](docs/images/timeline.png)

## What it does

- **Import** CSV, Excel, JSON and SQLite files, PostgreSQL and MySQL tables, links and Google Sheets. CSV files can be up to 20 GB.
- **Clean** dates, numbers, duplicates and spelling variants automatically. Every change is listed.
- **Chat** with your data in plain language. The AI writes the SQL and charts the results.
- **Build dashboards** from a one-line request.
- **Find unusual days** and see what changed on them.
- **Forecast and predict**, with accuracy measured on data the model hasn't seen.
- **Stream** live data from Kafka, Airflow, Spark, dbt and others, or anything that can send HTTP.
- **Get alerts** on your desktop, in Slack or in Discord when a number moves or data stops arriving.

The [guide](docs/GUIDE.md) covers each part and its limits.

| Cleaning report | Forecast |
| --- | --- |
| ![Quality score, automatic fixes and suggested fixes for a table](docs/images/cleaning.png) | ![Revenue forecast with a likely range and measured accuracy](docs/images/forecast.png) |

## What goes online

Chat, AI review, metric suggestions and building dashboards use an online AI service, with your own API key. The service charges you for what you use. These features send table and column names, statistics, small samples and query results, with [personal data masked first](docs/PRIVACY.md#how-personal-data-is-masked). Masking is automatic and can miss things, so read its limits before using sensitive data.

Everything else runs on your computer and works without a key. Plumb has no accounts, analytics or tracking.

## Install

Get the installer for your system from [Releases](https://github.com/DreamyMonk/plumb/releases). If yours isn't there yet, [build it yourself](#build-it-yourself).

Installers aren't code-signed yet, so your system may warn about an unknown publisher.

Open Plumb and press **Load sample data** to look around. To turn on the AI, add a key from [Anthropic](https://platform.claude.com/settings/keys) in Settings.

**Used the older version that ran in a browser?** In Settings, press **Choose old Plumb folder** to copy your tables, chats and dashboards over.

## Build it yourself

You need [Node](https://nodejs.org) 22.13 or newer.

```bash
git clone https://github.com/DreamyMonk/plumb.git
cd plumb
npm install
npm run dev
```

To make an installer for your system, in `dist/`:

```bash
npm run package
```

## Contributing

Bug reports, ideas and pull requests are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md), and see [how Plumb is built](docs/ARCHITECTURE.md). Report security problems [privately](SECURITY.md).

## License

Copyright © 2026 The Plumb contributors

Plumb is free software under the [GNU Affero General Public License](LICENSE), version 3 or later. You can use, change and share it, including at work. If you share a changed version, or let others use one over a network, you must offer them its source code under the same license.
