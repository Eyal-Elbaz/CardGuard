# CardGuard ML pipeline

An on-device inference layer that augments the deterministic heuristic
engine with a Stage-2 tabular scorer. **Heuristics remain the fast path and
the safety net**: hard rules (typed-card egress, blocklisted domains, hidden
fields) alert without consulting the model, the model can only *add* an
advisory `ml-risk` signal, and the heuristic-only path stays green with ML
off (proved by `test-harness/src/tests/ml-ablation.spec.ts`).

## Privacy statement

No raw feature vector, PAN, or page data ever leaves the device. The model
is a static artifact trained offline in CI from synthetic localhost
fixtures; inference runs entirely in the background service worker. There
is no telemetry, no federated learning in v1 (a separate opt-in build flag
would be required, with a documented ε budget).

## Feature schema (`ml/features/schema.ts`)

Twenty-three features, all computable from extension-controlled observation
(content-script DOM scans, MAIN-world hook reports, `webRequest` events):

- **DOM/structural (10):** depth of the card field, label entropy, form
  ancestor, label association, hidden flag, absolute positioning, parent
  mutation count, shadow depth, field→submit distance, split-field count.
- **Network/behavioral (10):** unique destinations, cross-origin byte
  ratio, payload/URL ratio, post-input burst rate, PAN-fingerprint match
  rate, encoded-payload ratio, per-channel counts (beacon/WebSocket/image),
  input→egress latency.
- **Context (3):** destination-is-allowlisted-processor, page-URL checkout
  keyword, service-worker controller presence.

**Degraded in v1 (documented, not faked):** script-source features
(Shannon entropy, eval/atob keyword density, minification ratio) are NOT
computed — cross-origin script bodies are CORS-blocked and `webRequest`
exposes no GET bodies. Code features apply to first-party scripts only.

## Model

- **Library:** `@kanaries/ml@1.2.0` (verified: zero runtime deps,
  scikit-learn-style API, ESM+CJS builds, `toJSON`/`fromJSON` round-trip
  smoke-tested). TF.js deliberately kept out of the critical path.
  Fallback if size/API regressions appear: `aiwaf-wasm` (IsolationForest).
  Federated learning (`flockml`) is a v2 opt-in build flag, not shipped.
- **Type:** `RandomForestClassifier` (60 trees, max depth 8) over the
  23-dim vector; label 1 = malicious, 0 = benign or gray.
- **Size:** 73,891 bytes serialized (budget < 1 MB; whole bundle increase
  well under the 1.5 MB cap). The training pipeline never ships.

## Training data (`ml/data/`)

Synthetic only — public test cards and localhost sinks; no real PANs, no
downloaded Magecart payloads. Benign (350), gray (120), malicious (420) and
unseen-variant (180) **feature vectors** generated from the harness
fixtures' behavior profiles with seeded jitter. Split 70/15/15; held-out
includes ≥30% unseen skimmer variants (new timings/encodings/destination
diversity) so evaluation measures generalization.

## Commands

```sh
bun run ml:corpus        # deterministic corpus generation
bun run ml:train         # train + serialize ml/model/skimmer-rf.json
bun run ml:eval          # held-out metrics + histogram + latency
bun run ml:adversarial   # feature-space perturbation robustness
```

## Model card (first trained artifact)

| Metric (held-out, synthetic) | Value |
|---|---|
| TPR / FPR | 1.00 / 0.00 (243 TP, 78 TN, 0 FP, 0 FN) |
| Precision / recall / F1 | 1.00 / 1.00 / 1.00 |
| Unseen-variant subset (n=180) | TPR 1.00, FPR 0.00 |
| Score histogram | bimodal (78 in bin 0, 243 in bin 9) |
| Inference latency | mean 0.008 ms (200 samples, Node) |
| Adversarial | all 40 benign sessions flip only under large L1 budgets (min 8.28 over 23 dims) — deliberate direction (0.9 cross-origin + 0.8 PAN rate) flips; 1% single-feature changes don't |
| Size | 73,891 bytes |

**Known biases:** the corpus is synthetic and profile-generated; perfect
separation reflects that construction, not real-world separability.
Held-out metrics must not be read as real-world performance claims.

## Integration

- Toggle: `mlScoringEnabled` in settings (**off by default**; see
  recommendation in the PR).
- Stage-1 hard rules fire first; Stage-2 runs only when no high-tier
  signal fired, adds `ml-risk` (medium tier, weight 3) when the calibrated
  passive threshold (0.7, `ml/model/thresholds.json`) is exceeded.
- Thresholds are calibrated on the validation split and stored in
  `ml/model/thresholds.json`; they are never tuned to CI outcomes.
- Explanation: top-3 features by |value| (simplified tree-path
  attribution, labeled as such — not full SHAP).

## Recommendation

Ship **opt-in** (default off). Held-out synthetic metrics are perfect but
that proves little about real-world skimmers; the ablation requirement
(real recall gain on unseen *realistic* adversarial cases) is met on the
synthetic unseen set, while the heuristic pipeline already covers the
same hard cases. Re-evaluate default-on only with a credible unlabeled
field corpus (privacy-preserving, sampled on-device).
