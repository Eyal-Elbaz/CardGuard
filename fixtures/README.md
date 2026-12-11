# Test fixtures

Fixtures are synthetic pages and data used by unit and browser tests. Keep them
local-only and deterministic. Never include real card numbers, user-provided
values, credentials, active skimmer code, or requests to third-party services.

## Adding a page fixture

1. Add an HTML file under `fixtures/` (or a focused subdirectory such as
   `fixtures/skimmer-sim/`).
2. Use clearly synthetic field metadata and harmless payload text. When a
   test needs a card-like digit sequence, generate it in the test and keep it
   in the local browser context; do not check it into a fixture or log it.
3. Keep all simulated destinations on localhost. Stub external lookups with
   mocked fetch responses.
4. Add or update a Playwright test under `tests/e2e/` and serve the fixture
   through `tests/e2e/server.mjs` if needed.
5. Assert on signal names and warning levels, not raw form values.

## Existing fixtures

- `plain-top-level.html` covers multilingual top-level field detection and
  unsafe form actions.
- `processor-iframe.html`, `processor-plus-field.html`, and
  `skimmer-sim/legit-processor.html` cover processor-frame trust: a frame
  inside the field's form suppresses the top-level signal, while unrelated
  top-level fields keep it.
- `untrusted-iframe.html` and `dynamic-iframe.html` cover untrusted frame
  origins, including frames inserted after page load.
- `overlay-trick.html` covers hidden, covered, off-screen, and shadow-root
  fields.
- `skimmer-sim/` contains localhost-only simulations for outbound channels:
  `fetch.html`, `xhr.html`, `beacon.html`, `image.html`,
  `script-assignment.html`, and `large-upload.html` (which must produce no
  report because oversized payloads are skipped).
- `performance-heavy.html` is populated by the Playwright benchmark with many
  inputs and requests.

Run the browser fixtures with `bun run test:e2e` after `bun run build`.
