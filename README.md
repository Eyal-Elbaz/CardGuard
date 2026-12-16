<div align="center">

<img src="docs/logo.svg" alt="CardGuard logo" width="96" height="96" />

# CardGuard

**A privacy-first Manifest V3 browser extension for Chrome and Firefox that warns when checkout card fields or outbound payloads look suspicious.**

[![Release](https://img.shields.io/github/v/release/Eyal-Elbaz/CardGuard?style=flat-square)](https://github.com/Eyal-Elbaz/CardGuard/releases/latest)
[![Manifest V3](https://img.shields.io/badge/Manifest-V3-0f5cc0?style=flat-square)](#install-from-source)
[![Chrome & Firefox](https://img.shields.io/badge/Browsers-Chrome%20%7C%20Firefox-237a43?style=flat-square)](#install-from-source)
[![License: MIT](https://img.shields.io/badge/License-MIT-485762?style=flat-square)](LICENSE)

*CardGuard never blocks checkout, modifies requests, or persists card digits.*

</div>

---

## What it checks

CardGuard combines local DOM, frame, network, and optional domain-reputation signals into a single risk score:

- **Card-entry fields** in the top-level page and open shadow roots, including hidden, off-screen, and overlaid inputs. Fields are identified from autocomplete tokens, names, labels, and placeholders; a numeric `maxlength` alone is treated as weak evidence that only counts inside a form that clearly collects card details (so OTP, PIN, and phone fields are not flagged).
- **Payment frame origin** checks: whether a top-level card field's form embeds a known processor frame, and whether framed card fields come from an allowlisted processor origin. A processor frame elsewhere on the page does not excuse unrelated top-level card fields.
- **Form destinations** that submit over insecure HTTP or to a different registrable domain.
- **Outbound payloads** that match card-like values typed into fields or otherwise contain a plausible card number. Inspection is bounded: large uploads are skipped and aggregate inspection per page is capped.
- **Optional domain reputation signals**: RDAP registration age, lookalike brand names, bundled OpenPhish/URLhaus blocklists, and Google Web Risk hash-prefix lookups.
- **Low-weight page heuristics** such as urgency wording and missing contact, refund, or terms links. These are ignored at low sensitivity and can never produce a high-risk assessment by themselves.

> [!NOTE]
> Detection is heuristic. CardGuard surfaces warning levels and reasons in the inline badge and popup—it never blocks pages or alters network requests.

## Privacy guarantees

| Aspect | Behavior |
| --- | --- |
| **Card numbers & typed input** | Tracked only in memory in the page context and cleared on `pagehide`. Never persisted, logged, or transmitted. |
| **Outbound request inspection** | Evaluated locally and transiently, in two places: page-context hooks read small text bodies, and the background `webRequest` listener inspects the first bytes of request bodies. Bodies are processed in memory only for the duration of a match check—never stored, logged, or forwarded—and oversized payloads are skipped. Reports contain only destination origin, channel, timing, and boolean match indicators, never payloads or digits. |
| **External lookups (off by default)** | Run only after a card field is detected. RDAP receives only the registrable domain; Google Web Risk receives hash prefixes of the domain-root URL (over both schemes) with a user-supplied API key—never the page URL. |
| **Blocklists & settings** | Bundled blocklists are checked locally. Site allowlists/denylists, lookup toggles, and sensitivity live in browser extension storage. No analytics or telemetry. |

## Screenshots

| Inline Badge (Collapsed) | Inline Badge (Expanded) | Popup |
| :---: | :---: | :---: |
| ![Inline warning badge](tests/e2e/ui.spec.ts-snapshots/inline-badge-collapsed-linux.png) | ![Expanded warning reasons](tests/e2e/ui.spec.ts-snapshots/inline-badge-expanded-linux.png) | ![Popup score and signals](tests/e2e/ui.spec.ts-snapshots/popup-score-linux.png) |

<details>
<summary>Settings page preview</summary>

![Options](tests/e2e/ui.spec.ts-snapshots/options-defaults-linux.png)

</details>

## Install

### Download a release

Grab `cardguard-chrome.zip` or `cardguard-firefox.zip` from the [latest release](https://github.com/Eyal-Elbaz/CardGuard/releases/latest), then unzip it.

- **Chrome:** Open `chrome://extensions`, enable **Developer mode**, choose **Load unpacked**, and select the unzipped `chrome/` folder.
- **Firefox:** Open `about:debugging#/runtime/this-firefox`, choose **Load Temporary Add-on**, and select `manifest.json` inside the unzipped `firefox/` folder. *(Temporary Firefox add-ons are removed when Firefox closes.)*

### Build from source

**Requirements:** [Bun](https://bun.sh/) and a current version of Chrome or Firefox.

```sh
git clone https://github.com/Eyal-Elbaz/CardGuard.git
cd CardGuard
bun install
bun run build
```

- **Chrome:** Open `chrome://extensions`, enable **Developer mode**, choose **Load unpacked**, and select `dist/chrome/`.
- **Firefox:** Open `about:debugging#/runtime/this-firefox`, choose **Load Temporary Add-on**, and select `dist/firefox/manifest.json`. *(Temporary Firefox add-ons are removed when Firefox closes.)*

For local development, `bun run dev` starts the Vite server; browser bundles are produced by `bun run build`.

## Permissions

| Permission | Purpose |
| --- | --- |
| `storage` | Store user settings and domain reputation caches; keep per-tab signal summaries in session storage while the service worker may be suspended. |
| `webRequest` | Observe request destinations and bodies so card-like outbound payloads can be scored locally. CardGuard never cancels or modifies requests. |
| `webNavigation` | Clear tab-scoped signals when a page navigates or changes its history state. |
| `http://*/*`, `https://*/*` | Inject page and isolated-world hooks on sites where card fields may appear and observe their requests. Processing stays local unless an optional lookup is enabled. |

CardGuard does **not** request `tabs`, `history`, or blocking request permissions.

## Optional reputation data

CardGuard ships with a local OpenPhish domain list. The scheduled [`.github/workflows/update-blocklist.yml`](.github/workflows/update-blocklist.yml) workflow refreshes URLhaus data when the repository has a `URLHAUS_AUTH_KEY` Actions secret; without it, the checked-in URLhaus list remains empty. A failed or suspiciously shrunken feed download never replaces the checked-in list. RDAP and Google Web Risk lookups can be toggled individually on the settings page.

**Web Risk coverage limitation:** the hash-prefix lookup covers the canonical domain-root URL over `https://` and `http://` only. Threat entries registered for deeper paths (for example `https://evil.example/login/pay.html`) are only found when the threat list contains the domain-root entry itself. Finding path-scoped entries would require sending full page URLs to Google, which CardGuard deliberately does not do—so some threats visible to full-URL lookups are missed here.

## Development and tests

| Command | Description |
| --- | --- |
| `bun run lint` | Run ESLint across the codebase |
| `bun run typecheck` | Run TypeScript type checking (`tsc --noEmit`) |
| `bun run test` | Run Vitest unit tests (pure scoring and reputation logic) |
| `bun run build` | Build Chrome and Firefox extension bundles into `dist/` |
| `bun run build:test` | Build the instrumented bundle the E2E suite needs (`CARDGUARD_TEST_BUILD=1`) |
| `bun run test:e2e` | Run Playwright E2E tests against the built Chrome extension |

Playwright exercises the built extension against local fixtures, including heavy pages and skimmer simulations (first-time setup: `bunx playwright install chromium`). See [the fixture guide](fixtures/README.md) for adding safe test pages.

## Limitations

CardGuard cannot inspect cross-origin iframes, observe every worker or service-worker request, or reliably identify compromised first-party checkout endpoints that resemble normal payment flows. It can miss traffic hidden by browser APIs, unusual encodings, or platform restrictions, and attackers can evade heuristics by delaying or disguising exfiltration. Conversely, legitimate custom checkout implementations can trigger warnings. See the [threat model](docs/THREAT_MODEL.md) for details.

CardGuard is an additional warning layer, not a guarantee that a checkout is safe. Always verify the merchant and payment destination independently.
