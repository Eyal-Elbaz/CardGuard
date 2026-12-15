import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

const fixtures = new Map([
  ["/fixtures/plain-top-level.html", "plain-top-level.html"],
  ["/fixtures/processor-iframe.html", "processor-iframe.html"],
  ["/fixtures/processor-plus-field.html", "processor-plus-field.html"],
  ["/fixtures/overlay-trick.html", "overlay-trick.html"],
  ["/fixtures/untrusted-iframe.html", "untrusted-iframe.html"],
  ["/fixtures/trusted-domain-decorations.html", "trusted-domain-decorations.html"],
  ["/fixtures/below-fold-checkout.html", "below-fold-checkout.html"],
  ["/fixtures/legit-same-origin.html", "legit-same-origin.html"],
  ["/fixtures/legit-api-subdomain.html", "legit-api-subdomain.html"],
  ["/fixtures/rtl-checkout.html", "rtl-checkout.html"],
  ["/fixtures/dynamic-iframe.html", "dynamic-iframe.html"],
  ["/fixtures/performance-heavy.html", "performance-heavy.html"],
  ["/fixtures/skimmer-sim/fetch.html", "skimmer-sim/fetch.html"],
  ["/fixtures/skimmer-sim/shadow-exfil.html", "skimmer-sim/shadow-exfil.html"],
  ["/fixtures/skimmer-sim/beacon.html", "skimmer-sim/beacon.html"],
  ["/fixtures/skimmer-sim/beacon-blur.html", "skimmer-sim/beacon-blur.html"],
  ["/fixtures/skimmer-sim/xhr.html", "skimmer-sim/xhr.html"],
  ["/fixtures/skimmer-sim/image.html", "skimmer-sim/image.html"],
  ["/fixtures/skimmer-sim/large-upload.html", "skimmer-sim/large-upload.html"],
  ["/fixtures/skimmer-sim/large-text.html", "skimmer-sim/large-text.html"],
  [
    "/fixtures/skimmer-sim/script-assignment.html",
    "skimmer-sim/script-assignment.html",
  ],
  [
    "/fixtures/skimmer-sim/legit-processor.html",
    "skimmer-sim/legit-processor.html",
  ],
]);
const fixtureDirectory = resolve(process.cwd(), "fixtures");

createServer(async (request, response) => {
  const path = new URL(request.url ?? "/", "http://localhost").pathname;
  if (path === "/health") {
    response.writeHead(200).end("ok");
    return;
  }

  const fixture = fixtures.get(path);
  if (!fixture) {
    response.writeHead(404).end("not found");
    return;
  }

  const html = await readFile(resolve(fixtureDirectory, fixture));
  response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  response.end(html);
}).listen(4173, "127.0.0.1");
