import { createSink } from "./sink";
import { createFixtureServer } from "./fixture-server";

/**
 * SYNTHETIC TEST INFRASTRUCTURE entrypoint.
 * 127.0.0.1:8080 — exfiltration sink + GET /harness/logs + POST /harness/reset
 * 127.0.0.1:4173 — static fixture server
 */
const sink = createSink(8080);
const fixtures = createFixtureServer(4173);

const shutdown = (): void => {
  void sink.close().then(() => {
    fixtures.close(() => process.exit(0));
  });
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
