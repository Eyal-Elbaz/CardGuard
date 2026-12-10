# CardGuard

CardGuard is a browser extension that aims to warn users when a card-entry form
looks suspicious.

## Development

Install dependencies and run the local development server:

```sh
bun install
bun run dev
```

The production build creates separate extension packages in `dist/chrome/` and
`dist/firefox/`, each with the browser-specific Manifest V3 background entry.

Available checks and build commands:

```sh
bun run lint
bun run typecheck
bun run test
bun run build
```

Run the browser-extension integration tests after building the Chrome package:

```sh
bunx playwright install chromium
bun run test:e2e
```

## Project structure

- `src/main-world/` — page-context hooks
- `src/content/` — isolated content script
- `src/background/` — extension service worker
- `src/core/` — pure detection and scoring logic
- `src/ui/` — popup and inline badge
- `tests/` — automated tests
- `fixtures/` — test fixtures

## Privacy

CardGuard does not persist, log, or transmit card numbers or user-typed values.
Card digits must remain in memory in the page context. External lookups, if
introduced, may receive domains only. The project does not use analytics or
telemetry.
