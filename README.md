# CardGuard

CardGuard is a Manifest V3 browser extension for Chrome and Firefox. It warns
when a page's card-entry fields, payment frames, form destinations, or observed
outbound requests look suspicious. It never blocks checkout or submits anything
on the user's behalf.

## What it checks

- Card-entry fields in the page and open shadow roots, including hidden,
  off-screen, and overlaid fields.
- Whether a top-level card field is paired with a known processor frame, and
  whether card fields in frames come from a known processor origin.
- Form actions that use HTTP or point to a different registrable domain.
- Outbound payloads that match card-like values typed into fields or otherwise
  contain a plausible card number.
- Optional domain reputation signals: RDAP registration age, lookalike names,
  bundled blocklists, and Google Web Risk.
- Low-weight page signals such as urgency text and missing support links.

Detection is heuristic. The warning level and its reasons are shown in the
inline badge and popup; CardGuard does not block or alter page requests.

## Privacy

- Card digits are tracked in memory in the page context only and cleared on
  `pagehide`. Card numbers and other user-typed values are never persisted,
  logged, or transmitted by CardGuard.
- Outbound request inspection stays local. Reports contain only a destination
  origin, channel, timing, and boolean match indicators—not request payloads or
  card digits.
- Optional RDAP and Google Web Risk lookups are off by default and run only
  after a card field is detected. RDAP receives only a registrable domain;
  Web Risk uses a hash-prefix lookup and a user-supplied API key.
- Bundled blocklists are checked locally. No analytics or telemetry are used.
- Site allowlists and deny-lists, lookup toggles, and sensitivity settings are
  kept in browser extension storage.

## Screenshots

Inline warning badge:

![Inline warning badge](tests/e2e/ui.spec.ts-snapshots/inline-badge-collapsed-linux.png)

Expanded warning reasons:

![Expanded warning reasons](tests/e2e/ui.spec.ts-snapshots/inline-badge-expanded-linux.png)

Popup:

![Popup score and signals](tests/e2e/ui.spec.ts-snapshots/popup-score-linux.png)

Options:

![Options](tests/e2e/ui.spec.ts-snapshots/options-defaults-linux.png)

## Install from source

Requirements: [Bun](https://bun.sh/) and a current Chrome or Firefox.

```sh
git clone https://github.com/Eyal81/CardGuard.git
cd CardGuard
bun install
bun run build
```

**Chrome:** open `chrome://extensions`, enable **Developer mode**, choose **Load
unpacked**, and select `dist/chrome/`.

**Firefox:** open `about:debugging#/runtime/this-firefox`, choose **Load
Temporary Add-on**, and select `dist/firefox/manifest.json`.

The temporary Firefox installation is removed when Firefox closes. For
development, `bun run dev` starts the Vite server; browser builds are produced
by `bun run build`.

## Permissions

The manifests request:

- `storage`: store user settings and domain reputation caches; keep per-tab
  signal summaries in session storage while the service worker may be suspended.
- `webRequest`: observe request destinations and bodies so card-like outbound
  payloads can be scored locally. CardGuard does not cancel or modify requests.
- `webNavigation`: clear tab-scoped signals when a page navigates or changes
  its history state.
- `http://*/*` and `https://*/*` host access: inject the page and isolated-world
  hooks on sites where card fields may appear and observe their requests. This
  broad access is necessary for the all-site detection scope; processing stays
  local unless an optional lookup is enabled.

The extension does not request `tabs`, `history`, or blocking request
permissions.

## Optional reputation data

The extension ships with a local OpenPhish domain list. The scheduled
`.github/workflows/update-blocklist.yml` workflow can refresh URLhaus data when
the repository has an `URLHAUS_AUTH_KEY` Actions secret; without it, the
checked-in URLhaus list remains empty. Lookups to RDAP and Google Web Risk can
be toggled individually in the options page. Only registrable domains are used
for RDAP requests; Web Risk uses hash prefixes, not full URLs.

## Development and tests

```sh
bun run lint
bun run typecheck
bun run test
bun run build
bunx playwright install chromium
bun run test:e2e
```

The unit suite covers the pure scoring and reputation logic. Playwright tests
exercise the built Chrome extension against local fixtures, including heavy
pages and skimmer simulations. See [the fixture guide](fixtures/README.md) for
adding safe test pages.

## Limitations

CardGuard cannot inspect the contents of cross-origin iframes, observe every
worker or service-worker request, or reliably identify compromised first-party
checkout endpoints that look like normal payment flows. It can miss traffic
hidden by browser APIs, unusual encodings, or browser/platform restrictions;
attackers can also evade heuristics by delaying or disguising exfiltration.
Conversely, legitimate custom checkout implementations can trigger warnings.
See the [threat model](docs/THREAT_MODEL.md) for details.

CardGuard is an additional warning layer, not a guarantee that a checkout is
safe. Verify the merchant and payment destination independently.
