# CardGuard test harness

Production-grade + red-team test suite. See `../docs/TESTING.md` for the full
guide (architecture, metrics definitions, capability mapping, known gaps).

Quick start (from `test-harness/`):

```sh
bun install
bun run build:test      # extension build with the gated SW log bridge
bun run unit            # Vitest unit tests over the real engine
bun run corpus          # deterministically regenerate the negative corpus
bun run e2e:pr          # PR suite (TPR + FPR smoke, tagged @pr)
bun run e2e             # full run (TPR, 350-case FPR, state, frames, perf,
                        #  resilience, evasion, instrumentation)
bun run report          # aggregate reports/results.json + report.html + perf.json
```

All destinations are 127.0.0.1. No external network access is required or
performed.
