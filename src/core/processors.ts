import processorAllowlist from "./processors.json";
import { registrableDomain } from "./domains";

interface ProcessorAllowlist {
  domains: string[];
  exactHosts?: string[];
}

const data = processorAllowlist as ProcessorAllowlist;
const knownProcessorDomains = new Set(data.domains.map((d) => d.toLowerCase()));
const knownExactHosts = new Set((data.exactHosts ?? []).map((h) => h.toLowerCase()));

/**
 * True when the origin belongs to a known payment processor: registrable
 * domain matches the allowlist (any subdomain) over HTTPS, or the exact
 * host matches. amazon.com is intentionally NOT a processor domain —
 * Amazon Pay is covered via the exact host pay.amazon.com so ordinary
 * amazon.com pages never inherit processor trust.
 */
export function isKnownProcessorOrigin(origin: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:") {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  if (knownExactHosts.has(host)) {
    return parsed.origin === `https://${host}`;
  }
  const registrable = registrableDomain(host);
  if (!registrable) {
    return false;
  }
  return knownProcessorDomains.has(registrable.toLowerCase());
}

/**
 * Host-level check used by destination attribution: same when
 * registrable-domain classification is sufficient (iframes, forms).
 */
export function isKnownProcessorHost(host: string): boolean {
  const registrable = registrableDomain(host.toLowerCase());
  if (registrable && knownProcessorDomains.has(registrable.toLowerCase())) {
    return true;
  }
  return knownExactHosts.has(host.toLowerCase());
}
