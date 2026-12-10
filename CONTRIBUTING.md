# Contributing

Contributions that improve detection quality, privacy, compatibility, or
accessibility are welcome.

## Before changing code

- Open an issue for larger behavior changes so the scope can be discussed.
- Keep changes focused and preserve the privacy guarantees in the README and
  threat model.
- Never add real card numbers, user data, credentials, or live skimmer code.
  Use synthetic, local-only fixtures.

## Development

```sh
bun install
bun run lint
bun run typecheck
bun run test
bun run build
```

For browser integration tests, install Playwright's Chromium and run
`bun run test:e2e`. See [the fixture guide](fixtures/README.md) before adding
test pages.

Please include focused tests for behavior changes. Keep comments about code
behavior, avoid adding telemetry or network calls, and do not commit generated
build output or browser artifacts.

## Pull requests

Describe the behavior changed, the tests run, and any privacy or permission
impact. Changes to requested permissions must explain why each permission is
needed. Avoid bundling unrelated formatting or cleanup with functional work.
