# CardGuard development rules

## Stack

- Use TypeScript, Vite, Vitest, ESLint, and Prettier.
- Do not use a UI framework.
- Target Manifest V3 for Chrome and Firefox.

## Project layout

- `src/main-world/`: page-context hooks.
- `src/content/`: isolated content script.
- `src/background/`: extension service worker.
- `src/core/`: pure detection and scoring logic without browser APIs.
- `src/shared/`: DOM-level helpers used by both the content script and the
  MAIN-world hooks so classification stays consistent across worlds.
- `src/ui/`: popup and inline badge.
- `tests/`: automated tests.
- `fixtures/`: test fixtures.

## Privacy requirements

- Never persist, log, or transmit card numbers or any user-typed values.
- Card digits may exist only in memory in the page context.
- External lookups may use domains only, never full URLs.
- Do not add analytics or telemetry.

## Implementation practices

- Code comments should describe what the code does.
- Work in small commits, one per step.
- Run lint, typecheck, and tests before each commit.
