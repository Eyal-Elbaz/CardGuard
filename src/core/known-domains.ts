import knownDomainsData from "./known-domains.json";

interface KnownDomainsData {
  domains: string[];
}

const knownDomains = new Set(
  (knownDomainsData as KnownDomainsData).domains.map((domain) =>
    domain.toLowerCase(),
  ),
);

/**
 * True for registrable domains of well-known services. Trusted domains skip
 * low-confidence page heuristics (support links, urgency wording) that
 * app-style checkouts legitimately fail, and require stricter overlay
 * evidence. Trust never bypasses high-confidence signals.
 */
export function isKnownDomain(domain: string): boolean {
  return knownDomains.has(domain.toLowerCase());
}
