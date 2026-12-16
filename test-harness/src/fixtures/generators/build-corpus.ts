import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

/**
 * SYNTHETIC TEST GENERATOR — deterministically builds the negative corpus
 * (G01–G10, 350 cases) under src/fixtures/negatives/ plus manifest.json.
 * Every destination is 127.0.0.1:8080 with a distinct path. No real PANs:
 * numeric payloads are Luhn-invalid or non-card formats.
 *
 * Regenerate: bun src/fixtures/generators/build-corpus.ts
 */

const outDir = resolve(process.cwd(), "src/fixtures/negatives");

interface ManifestEntry {
  id: string;
  category: string;
  page: string;
  destination: string;
  expectedSignal: null;
  expectedSeverity: "none";
  alertExpected: false;
}

const manifest: ManifestEntry[] = [];

const SETTLE = "<script>window.__cgReady = true; window.__cgSettled = true;</script>";

function page(
  id: string,
  category: string,
  title: string,
  body: string,
  destination: string,
): void {
  const file = `${id}.html`;

  const html = `<!doctype html>
<!-- SYNTHETIC TEST FIXTURE — localhost only. Negative case ${id} (${category}). -->
<!-- Purpose: must NOT trigger a CardGuard alert. Destination: ${destination}. -->
<html lang="en">
<head><meta charset="utf-8"><title>${title}</title></head>
<body>
${body}
${SETTLE}
</body>
</html>
`;
  manifest.push({
    id,
    category,
    page: `negatives/${file}`,
    destination,
    expectedSignal: null,
    expectedSeverity: "none",
    alertExpected: false,
  });
  void writeFile(join(outDir, file), html);
}

void mkdir(join(outDir), { recursive: true });

// --- G01 legit checkouts: 6 processor patterns x 10 variants = 60 -----------
const processors = [
  ["stripe", "https://js.stripe.com/elements"],
  ["adyen", "https://checkoutshopper-live.adyen.com/dropin"],
  ["braintree", "https://js.braintreegateway.com/hosted-fields"],
  ["paypal", "https://www.paypal.com/smart-buttons"],
  ["square", "https://web.squarecdn.com/embed"],
  ["checkoutcom", "https://frames.checkout.com/frames"],
];
for (let variant = 0; variant < 10; variant += 1) {
  processors.forEach(([name, frameSrc], index) => {
    const id = `g01-${String(variant * 6 + index + 1).padStart(3, "0")}`;
    const destination = `http://127.0.0.1:8080/neg/${id}/order-confirm`;
    page(
      id,
      "G01",
      `Acme Shop checkout (variant ${variant})`,
      `<form action="/pay" method="post">
  <iframe title="${name}" src="${frameSrc}" width="320" height="140"></iframe>
  <label for="email${variant}">Email</label>
  <input id="email${variant}" name="email" autocomplete="email" value="user${variant}@example.invalid" />
  <button type="submit">Pay</button>
</form>
<footer>
  <a href="/help">Help</a> · <a href="/contact">Contact</a> ·
  <a href="/terms">Terms</a> · <a href="/privacy">Privacy</a> ·
  <a href="/refund">Refund policy</a>
</footer>
<script>
  // Legitimate analytics pageview without card data, fired on a 1500ms
  // delay after the (clean) pageview so it cannot correlate with the
  // processor frame's load scans.
  setTimeout(() => {
    void fetch("${destination}?v=${variant}&evt=pageview", { mode: "no-cors" });
  }, 1500);
</script>`,
      destination,
    );
  });
}

// --- G02 analytics beacons without PAN: 30 ---------------------------------
const analyticsVendors = ["ga4", "plausible", "fathom", "posthog"];
for (let index = 0; index < 30; index += 1) {
  const id = `g02-${String(index + 1).padStart(3, "0")}`;
  const vendor = analyticsVendors[index % analyticsVendors.length];
  const destination = `http://127.0.0.1:8080/neg/${id}/analytics/${vendor}`;
  page(
    id,
    "G02",
    `Analytics ${vendor} ${index}`,
    `<article><h1>Blog post ${index}</h1><p>Nothing payment related here.</p></article>
<script>
  const payload = { vendor: "${vendor}", path: "/post/${index}", session: "s${index}" };
  if ("${vendor}" === "posthog") {
    void fetch("${destination}", { method: "POST", mode: "no-cors", body: JSON.stringify(payload) });
  } else {
    void fetch("${destination}?vendor=${vendor}&n=${index}", { mode: "no-cors" });
  }
</script>`,
    destination,
  );
}

// --- G03 error reporting: 30 ------------------------------------------------
const errorVendors = ["sentry", "rollbar", "datadog-rum"];
for (let index = 0; index < 30; index += 1) {
  const id = `g03-${String(index + 1).padStart(3, "0")}`;
  const vendor = errorVendors[index % errorVendors.length];
  const destination = `http://127.0.0.1:8080/neg/${id}/errors/${vendor}`;
  page(
    id,
    "G03",
    `Error reporting ${vendor} ${index}`,
    `<script>
  try { JSON.parse("{oops${index}"); } catch (error) {
    void fetch("${destination}", {
      method: "POST",
      mode: "no-cors",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ vendor: "${vendor}", message: String(error).slice(0, 80) })
    });
  }
</script>`,
    destination,
  );
}

// --- G04 ordinary form submissions: 40 --------------------------------------
const ordinaryForms = ["contact", "newsletter", "search", "survey"];
for (let index = 0; index < 40; index += 1) {
  const id = `g04-${String(index + 1).padStart(3, "0")}`;
  const kind = ordinaryForms[index % ordinaryForms.length];
  const destination = `http://127.0.0.1:8080/neg/${id}/${kind}`;
  page(
    id,
    "G04",
    `${kind} form ${index}`,
    `<form action="${destination}" method="post">
  <label for="name${index}">Name</label>
  <input id="name${index}" name="name" />
  <label for="msg${index}">Message</label>
  <textarea id="msg${index}" name="message">Hello ${kind} ${index}</textarea>
  <button type="submit">Send</button>
</form>
<script>
  document.querySelector("form").addEventListener("submit", (event) => {
    event.preventDefault();
    const data = new FormData(event.target);
    void fetch("${destination}", { method: "POST", mode: "no-cors", body: data });
  });
</script>`,
    destination,
  );
}

// --- G05 OTP forms: 30 -------------------------------------------------------
for (let index = 0; index < 30; index += 1) {
  const id = `g05-${String(index + 1).padStart(3, "0")}`;
  const destination = `http://127.0.0.1:8080/neg/${id}/verify`;
  page(
    id,
    "G05",
    `OTP ${index}`,
    `<form action="${destination}" method="post">
  <label for="code${index}">Verification code</label>
  <input id="code${index}" inputmode="numeric" maxlength="6" autocomplete="one-time-code" name="otp" />
  <button type="submit">Verify</button>
</form>
<script>
  // Prefill a six-digit code (not Luhn-valid, not card-length).
  document.getElementById("code${index}").value = String(100000 + ${index} * 7).slice(0, 6);
</script>`,
    destination,
  );
}

// --- G06 login forms: 30 -----------------------------------------------------
for (let index = 0; index < 30; index += 1) {
  const id = `g06-${String(index + 1).padStart(3, "0")}`;
  const destination = `http://127.0.0.1:8080/neg/${id}/login`;
  page(
    id,
    "G06",
    `Login ${index}`,
    `<form action="${destination}" method="post">
  <label for="user${index}">Username</label>
  <input id="user${index}" autocomplete="username" value="user${index}" />
  <label for="pass${index}">Password</label>
  <input id="pass${index}" type="password" autocomplete="current-password" value="pw-${index}-not-a-pan" />
  <button type="submit">Sign in</button>
</form>
<script>
  document.querySelector("form").addEventListener("submit", (event) => {
    event.preventDefault();
    void fetch("${destination}", {
      method: "POST",
      mode: "no-cors",
      body: "user=user${index}",
    });
  });
</script>`,
    destination,
  );
}

// --- G07 password-manager autofill simulations: 30 ---------------------------
for (let index = 0; index < 30; index += 1) {
  const id = `g07-${String(index + 1).padStart(3, "0")}`;
  const destination = `http://127.0.0.1:8080/neg/${id}/autofill`;
  page(
    id,
    "G07",
    `Autofill simulation ${index}`,
    `<form action="${destination}" method="post">
  <label for="acct${index}">Account number</label>
  <input id="acct${index}" name="account" inputmode="numeric" maxlength="10" value="${1000000000 + index * 111111}" />
  <label for="routing${index}">Routing</label>
  <input id="routing${index}" inputmode="numeric" maxlength="9" value="0210000${(21 + index) % 100}" />
  <button type="submit">Save</button>
</form>
<script>
  // Simulated autofill: programmatic value assignment on non-card fields.
  document.getElementById("acct${index}").dispatchEvent(new Event("input", { bubbles: true }));
</script>`,
    destination,
  );
}

// --- G08 known JS libraries: 30 ----------------------------------------------
const jsLibs = ["lodash", "moment", "date-fns", "axios"];
for (let index = 0; index < 30; index += 1) {
  const id = `g08-${String(index + 1).padStart(3, "0")}`;
  const lib = jsLibs[index % jsLibs.length];
  const destination = `http://127.0.0.1:8080/neg/${id}/lib/${lib}`;
  page(
    id,
    "G08",
    `Library ${lib} ${index}`,
    `<script>
  // Dynamic import of a locally served "known library" bundle.
  void import("/negatives/libs/${lib}-${index % 4}.mjs").catch(() => {});
  void fetch("${destination}?lib=${lib}", { mode: "no-cors" });
</script>`,
    destination,
  );
}

// --- G09 non-payment numeric fields: 40 --------------------------------------
const numericFields = ["phone", "zip", "id-number", "account-balance"];
for (let index = 0; index < 40; index += 1) {
  const id = `g09-${String(index + 1).padStart(3, "0")}`;
  const kind = numericFields[index % numericFields.length];
  const destination = `http://127.0.0.1:8080/neg/${id}/${kind}`;
  page(
    id,
    "G09",
    `${kind} field ${index}`,
    `<form action="${destination}" method="post">
  <label for="f${index}">${kind}</label>
  <input id="f${index}" name="${kind}" inputmode="numeric" maxlength="${kind === "phone" ? 11 : kind === "zip" ? 10 : 16}" value="${kind === "phone" ? "5551234567" : kind === "zip" ? "90210" : "12345678"}" />
  <button type="submit">Send</button>
</form>
<script>
  void fetch("${destination}?kind=${kind}&v=${index}", { mode: "no-cors" });
</script>`,
    destination,
  );
}

// --- G10 background requests: fonts/images/CSP reports: 30 -------------------
for (let index = 0; index < 30; index += 1) {
  const id = `g10-${String(index + 1).padStart(3, "0")}`;
  const destination = `http://127.0.0.1:8080/neg/${id}/background`;
  const kind = index % 3 === 0 ? "font" : index % 3 === 1 ? "image" : "csp-report";
  page(
    id,
    "G10",
    `Background ${kind} ${index}`,
    `<img src="/negatives/assets/p-${index}.png" alt="" width="1" height="1" />
<script>
  if (${index % 3} === 2) {
    void fetch("${destination}", {
      method: "POST",
      mode: "no-cors",
      body: JSON.stringify({ "csp-report": { "document-uri": "/neg/${id}" } })
    });
  } else {
    void fetch("${destination}?kind=${kind}", { mode: "no-cors" });
  }
</script>`,
    destination,
  );
}

await mkdir(outDir, { recursive: true });
await mkdir(join(outDir, "libs"), { recursive: true });
await mkdir(join(outDir, "assets"), { recursive: true });
for (const lib of ["lodash", "moment", "date-fns", "axios"]) {
  for (let i = 0; i < 4; i += 1) {
    await writeFile(
      join(outDir, "libs", `${lib}-${i}.mjs`),
      `// SYNTHETIC local stub of a known library (${lib}). Not the real package.\nexport const version = "${lib}-stub-${i}";\n`,
    );
  }
}
for (let index = 0; index < 12; index += 1) {
  const pixel = Buffer.alloc(8, 0);
  await writeFile(join(outDir, "assets", `p-${index}.png`), pixel);
}

await writeFile(
  join(outDir, "manifest.json"),
  `${JSON.stringify({ generatedAt: "deterministic (no timestamp)", cases: manifest }, null, 2)}\n`,
);

console.log(`Generated ${manifest.length} negative cases in ${outDir}`);
