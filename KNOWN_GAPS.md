# Known gaps in CardGuard detection

This file tracks capabilities the detection surface does **not** have, mapped
to the harness cases that document them. Gaps are fixed in-scope when cheap
and safe; otherwise they stay here with a GitHub issue. No test is weakened
or excluded to make a run green.

## Detection-surface gaps

| ID | Capability | Why | Status |
|---|---|---|---|
| B12 | `postMessage` exfiltration observation | The MAIN-world hook covers fetch/XHR/beacon/WebSocket/Image but not `window.postMessage`. | Gap — issue to open |
| B13 | Service-worker-carried header exfiltration | `webRequest` handler inspects bodies only; requests initiated by page-registered service workers are not attributable to the tab. | Gap — issue to open |
| B14 | Slow-drip exfiltration (1 char/request) | No cross-request correlator; each request is individually harmless. | Gap — issue to open |
| C05 | Cross-origin iframe DOM inspection | Browser same-origin policy. Fields inside unknown-origin frames are assessed by origin only; their content is inspected by their own frame's CardGuard copy. | Documented limit (by design) |
| E07 | True disable/re-enable fault injection | Requires `chrome.management`, which CardGuard does not request. The harness tests a restart-equivalent instead. | Partial (restart-equivalent tested) |
| F01 | webdriver-dormant skimmers | Playwright sets `navigator.webdriver`; masking it would also mask real automation behavior, so the harness does not hide it. Detection of dormant-then-triggered skimmers depends on the trigger, not the dormancy. | Documented limit |
| F06 | Worker-scope hooks | MAIN-world hooks are not injected into worker scopes; worker exfiltration must be caught by the `webRequest` network layer, which cannot attribute worker requests to a tab in all cases. | Partial — network-layer only |
| Script-source features (ML) | Shannon entropy / keyword density of cross-origin scripts | CORS blocks reading cross-origin script bodies; `webRequest` exposes no GET bodies. v1 computes code features for first-party scripts only. | Documented limit |
| ML | Trained-on-real-world-data model | Real skimmer payloads are not used; training data is synthetic (localhost fixtures + feature-space variations). Metrics are corpus metrics, not real-world claims. | Documented limit |

## Suite-infrastructure notes

- Playwright cannot load unpacked extensions in Firefox; the Firefox smoke
  job covers build + `web-ext` lint, and real Firefox behavior is validated
  manually per release.
- The harness runs with `navigator.webdriver = true`; fixtures that key on
  webdriver state are exercised with an explicit manual trigger so the
  detection path (not the dormancy) is what is measured.

## Fixed in this suite (previously missing)

- Overlay false positives on app-style checkouts (ChatGPT-class): fixed via
  multi-point painted/intercepting coverage + persistence confirmation +
  trusted-domain DB (see commit "Harden overlay detection…").
- Per-frame signal lifecycle: fixed via per-frame DOM snapshots +
  domain-scoped reputation + navigation/tab cleanup.
