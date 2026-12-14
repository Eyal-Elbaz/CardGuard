import popularDomainsData from "./popular-domains.json";

interface PopularDomainsData {
  domains: string[];
}

const popularDomains = new Set(
  (popularDomainsData as PopularDomainsData).domains.map((domain) =>
    domain.toLowerCase(),
  ),
);

/**
 * True for genuinely popular registrable domains. Low-confidence page
 * heuristics (missing support links, urgency wording) are suppressed
 * there — their checkouts legitimately omit footers and run
 * promotions. High-confidence signals are never affected.
 */
export function isPopularDomain(domain: string): boolean {
  return popularDomains.has(domain.toLowerCase());
}
