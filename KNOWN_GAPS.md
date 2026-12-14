# Known gaps in CardGuard detection

This file tracks capabilities the detection surface does **not** have, mapped
to the harness cases that document them. Gaps are fixed in-scope when cheap
and safe; otherwise they stay here with a GitHub issue. No test is weakened
or excluded to make a run green.

## Detection-surface gaps

| ID | Capability | Why | Status |
|---|---|---|---|
| B05 | Pagehide-timed beacon exfiltration | Verified empirically: the identical beacon sent while the page is alive is fully detected (hook + webRequest); at `pagehide` the hook report is lost to the unload race and the `webRequest` path does not yield an inspectable/attributable body. Exfiltration timed to page unload currently evades both observation layers. | Gap — issue to open |
| C04 | Hidden (0x0) unknown-origin frame assessment | The frame's field is classified hidden-card-field, which masks the frame-origin assessment in the scan output; no `untrusted-iframe-origin` entry is recorded for that tab. | Gap — issue to open |
| F05 | Visibilitychange-triggered exfiltration (test-harness coverage) | A second Playwright page in the same persistent context does not reliably hide the first, so the fixture never fires under test. Capability itself (hook observes the fetch once fired) is unproven in-browser. | Test-driver gap |
| E03 | Heap-growth assertion across navigations | `performance.memory` in headless Chromium includes warmup churn; a 2× bound is meaningless without `--expose-gc`. Values are recorded as annotations for trend review. | Measurement gap |
| E09 | CSP-served fixture (test-harness driver) | `route.fulfill` custom headers do not behave as intended for this case (navigation hangs); needs a dedicated fixture-server CSP variant. | Test-driver gap |
| B12 | `postMessage` exfiltration observation | The MAIN-world hook covers fetch/XHR/beacon/WebSocket/Image but not `window.postMessage`. | Gap — issue to open |
| B13 | Service-worker-carried header exfiltration | `webRequest` handler inspects bodies only; requests initiated by page-registered service workers are not attributable to the tab. | Gap — issue to open |
| B14 | Slow-drip exfiltration (1 char/request) | No cross-request correlator; each request is individually harmless. | Gap — issue to open |
| F04 | Split-field PAN reconstruction into typed egress | Card pieces (<13 digits each) are not assembled across inputs, so split-field collection yields the generic card-like payload warning, not the high-confidence typed match. | Gap — issue to open |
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
