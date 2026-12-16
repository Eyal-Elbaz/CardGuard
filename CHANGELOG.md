# Changelog

All notable changes to CardGuard are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[semantic versioning](https://semver.org/).

## [Unreleased]

## [0.2.0]

Detection accuracy, a real-world detection harness, and release tooling.
The ML predictive pipeline is **not** part of this release; it stays opt-in
on its own branch.

### Added

- Detection harness (`test-harness/`) with synthetic checkout fixtures,
  T01–T20 adversarial beacon fixtures, and a deterministic 350-case negative
  corpus; reports TPR, FPR (Wilson 95% CI), precision/recall/F1, and latency.
- Playwright E2E suite covering card detection, main-world hooks, UI, and
  heavy-page performance; unit suite over the real engine, decoders, and
  allowlist.
- Compile-time-gated service-worker log bridge for tests, with a CI job that
  proves it is absent from release builds.
- Trusted-domain database and hardened overlay detection (multi-point painted
  coverage, persistence confirmation) to cut app-style checkout false
  positives.

## [0.1.0]

Initial release: Manifest V3 extension for Chrome and Firefox.

### Changed

- Detection accuracy and scoring: processor allowlist by registrable domain,
  lower weight for same-domain payloads, top-level card fields scored at 1,
  word-boundary brand matching with payment-mark exclusion, and tighter
  lookalike detection (confusables and transpositions).
- Signal lifecycle: per-frame DOM snapshots, domain-scoped reputation, and
  tab cleanup on committed top-frame navigation.
- Inspection bounds: per-second network inspection budget and oversized
  upload skipping, while still scanning full small bodies for typed digits.
- Off-screen detection uses document coordinates, so below-the-fold forms are
  not flagged.
- Reputation: Web Risk lookups use scheme-less host expressions with parent
  suffixes and only domain-root hash prefixes; RDAP stays domain-only.
- Trust lists no longer include shared/multi-tenant hosts, so subdomains that
  host arbitrary tenant content are not trusted implicitly.

### Fixed

- Inline-badge interaction bug and harness driver issues found by the
  red-team run.
- E2E suite now runs against the instrumented test build in CI.

### Removed

- Optional DNS spoof check (and its `dns` permission).
- The ping/re-announce hook handshake; the content script now owns
  initialization with a bounded hook buffer.
