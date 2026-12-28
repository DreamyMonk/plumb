# Contributing to Plumb

Thanks for helping. Bug reports, ideas and pull requests are all welcome.

## Set up

You need Node 22.13 or newer.

```bash
npm install
```

```bash
npm run dev
```

Screens reload as you edit. Restart the command after changing `src/main`, `src/preload` or `src/engine`.

`npm run dev` uses the same data folder as an installed Plumb, and only one can be open at a time. To keep them apart:

```bash
npm run dev -- -- --user-data-dir=./.dev-data
```

You can add an API key in Settings, or set `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY` or `OPENROUTER_API_KEY` in your terminal before starting. `KAFKA_SASL_USERNAME` and `KAFKA_SASL_PASSWORD` work the same way. A key saved in Settings comes first.

## Before you open a pull request

```bash
npm run check
```

That runs the type checks, lint and unit tests. If you changed the shell, bridge or screens, also run the test that drives the real app. It uses a throwaway folder and a fake AI, so it costs nothing:

```bash
npm run test:app
```

## Where things go

[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) describes the parts and how they talk.

- A new API route goes in the matching file in `src/engine/routes`. Check its input with zod.
- A new thing the screens can ask the computer to do goes in `src/shared/desktop.ts`, then `src/preload` and `src/main/ipc.ts`. Keep it narrow, and never accept a file path from a screen.
- SQL that the app didn't write itself must go through `safeQuery`.
- Anything sent to the AI must go through the masker in `src/engine/privacy`.
- Importing data must never call the AI, because that would cost users money.

Add a test for any behavior you change. Never put real data or keys in tests, issues or commits.

By contributing, you agree that your work is released under the same license as Plumb, the [GNU AGPL](LICENSE), version 3 or later.
