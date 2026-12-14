import blocklistData from "../../data/blocklist.json";
import {
  registrableDomain,
  type CardGuardSettings,
  type Signal,
} from "../core";

interface BlocklistData {
  updatedAt: string | null;
  openphish: string[];
  urlhaus: string[];
}

interface CachedRegistration {
  checkedAt: number;
  registrationDate: string | null;
  failed?: boolean;
}

export interface DomainAgeCache {
  get(domain: string): Promise<CachedRegistration | undefined>;
  set(domain: string, value: CachedRegistration): Promise<void>;
}

interface CachedSafeBrowsingResult {
  checkedAt: number;
  matched: boolean;
}

export interface SafeBrowsingCache {
  get(domain: string): Promise<CachedSafeBrowsingResult | undefined>;
  set(domain: string, value: CachedSafeBrowsingResult): Promise<void>;
}

export interface ReputationDependencies {
  fetcher?: typeof fetch;
  now?: () => number;
  ageCache?: DomainAgeCache;
  safeBrowsingCache?: SafeBrowsingCache;
  blocklists?: BlocklistData;
  digest?: (input: Uint8Array) => Promise<Uint8Array>;
}

export interface ReputationResult {
  signals: Signal[];
  unavailable: string[];
}

export const DOMAIN_AGE_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

/** Failed lookups are retried sooner than successful ones. */
export const RDAP_FAILURE_TTL_MS = 60 * 60 * 1000;

const bundledBlocklists = blocklistData as BlocklistData;
const inMemoryAgeCache = new Map<string, CachedRegistration>();
const inFlightAgeLookups = new Map<
  string,
  Promise<CachedRegistration | undefined>
>();
const inMemorySafeBrowsingCache = new Map<string, CachedSafeBrowsingResult>();
const inFlightSafeBrowsingLookups = new Map<string, Promise<boolean>>();

const defaultAgeCache: DomainAgeCache = {
  async get(domain) {
    return inMemoryAgeCache.get(domain);
  },
  async set(domain, value) {
    inMemoryAgeCache.set(domain, value);
  },
};
const defaultSafeBrowsingCache: SafeBrowsingCache = {
  async get(domain) {
    return inMemorySafeBrowsingCache.get(domain);
  },
  async set(domain, value) {
    inMemorySafeBrowsingCache.set(domain, value);
  },
};

function isValidDomain(value: string): boolean {
  return (
    value.length > 0 &&
    value.length <= 253 &&
    !value.includes("/") &&
    !value.includes(":") &&
    registrableDomain(value) === value.toLowerCase()
  );
}

function registrationDateFromRdap(value: unknown): string | null {
  if (typeof value !== "object" || value === null || !("events" in value)) {
    return null;
  }
  const events = value.events;
  if (!Array.isArray(events)) {
    return null;
  }

  for (const event of events) {
    if (typeof event !== "object" || event === null) {
      continue;
    }
    const action = "eventAction" in event ? event.eventAction : null;
    const date = "eventDate" in event ? event.eventDate : null;
    if (
      typeof action === "string" &&
      /^(?:registration|registered)$/i.test(action) &&
      typeof date === "string" &&
      Number.isFinite(Date.parse(date))
    ) {
      return date;
    }
  }
  return null;
}

async function fetchRegistrationDate(
  domain: string,
  fetcher: typeof fetch,
): Promise<string | null> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8_000);
  try {
    const response = await fetcher(
      `https://rdap.org/domain/${encodeURIComponent(domain)}`,
      {
        headers: { Accept: "application/rdap+json, application/json" },
        signal: controller.signal,
      },
    );
    if (!response.ok) {
      throw new Error(`rdap-http-${response.status}`);
    }
    return registrationDateFromRdap(await response.json());
  } finally {
    clearTimeout(timeout);
  }
}

async function getCachedRegistration(
  domain: string,
  dependencies: Required<Pick<ReputationDependencies, "fetcher" | "now">> &
    Pick<ReputationDependencies, "ageCache">,
): Promise<CachedRegistration | undefined> {
  const cache = dependencies.ageCache ?? defaultAgeCache;
  const cached = await cache.get(domain);
  if (cached) {
    const age = dependencies.now() - cached.checkedAt;
    const ttl = cached.failed ? RDAP_FAILURE_TTL_MS : DOMAIN_AGE_CACHE_TTL_MS;
    if (age >= 0 && age < ttl) {
      return cached;
    }
  }

  const existing = inFlightAgeLookups.get(domain);
  if (existing) {
    return existing;
  }

  const lookup = fetchRegistrationDate(domain, dependencies.fetcher)
    .then(async (registrationDate) => {
      const result = { checkedAt: dependencies.now(), registrationDate };
      await cache.set(domain, result);
      return result;
    })
    .catch(async (error: unknown) => {
      // Transient lookup failures are cached briefly so a flaky RDAP endpoint
      // does not turn every card-field scan into a new network request.
      const result = {
        checkedAt: dependencies.now(),
        registrationDate: null,
        failed: true,
      };
      await cache.set(domain, result);
      throw error;
    })
    .finally(() => {
      inFlightAgeLookups.delete(domain);
    });
  inFlightAgeLookups.set(domain, lookup);
  return lookup;
}

function getDomainAgeSignal(
  registrationDate: string | null,
  now: number,
): Signal | null {
  if (!registrationDate) {
    return null;
  }
  const ageDays = (now - Date.parse(registrationDate)) / 86_400_000;
  if (!Number.isFinite(ageDays) || ageDays < 0) {
    return null;
  }
  if (ageDays < 30) {
    return "domain-age-under-30-days";
  }
  if (ageDays < 90) {
    return "domain-age-under-90-days";
  }
  return null;
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

function toBase64Url(bytes: Uint8Array): string {
  return toBase64(bytes)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

async function defaultDigest(input: Uint8Array): Promise<Uint8Array> {
  const bytes = new Uint8Array(input);
  const digest = await crypto.subtle.digest("SHA-256", bytes.buffer);
  return new Uint8Array(digest);
}

async function queryHashPrefix(
  fullHash: Uint8Array,
  apiKey: string,
  fetcher: typeof fetch,
): Promise<boolean> {
  const url = new URL("https://webrisk.googleapis.com/v1/hashes:search");
  url.searchParams.set("hashPrefix", toBase64Url(fullHash.slice(0, 4)));
  url.searchParams.append("threatTypes", "MALWARE");
  url.searchParams.append("threatTypes", "SOCIAL_ENGINEERING");
  url.searchParams.append("threatTypes", "UNWANTED_SOFTWARE");
  url.searchParams.set("key", apiKey);

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8_000);
  let response: Response;
  try {
    response = await fetcher(url, {
      method: "GET",
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeout);
  }
  if (!response.ok) {
    throw new Error(`safe-browsing-http-${response.status}`);
  }
  const body: unknown = await response.json();
  if (typeof body !== "object" || body === null || !("threats" in body)) {
    return false;
  }
  const threats = body.threats;
  return (
    Array.isArray(threats) &&
    threats.some(
      (threat) =>
        typeof threat === "object" &&
        threat !== null &&
        "hash" in threat &&
        threat.hash === toBase64(fullHash),
    )
  );
}

/**
 * Canonical host expressions for Web Risk lookup: the host itself plus every
 * parent-host suffix, WITHOUT a scheme (e.g. for
 * `shop.example.com`: `shop.example.com/`, `example.com/`). Scheme-less
 * canonicalization matches how Google canonicalizes host expressions, and
 * parent suffixes catch threats registered at the registrable domain when
 * only a subdomain is known. Privacy constraint: only hosts are hashed,
 * never paths or full page URLs; path-scoped threat entries remain out of
 * reach (documented in README.md and docs/THREAT_MODEL.md).
 */
export function webRiskExpressions(host: string): string[] {
  const labels = host.toLowerCase().split(".").filter(Boolean);
  const expressions: string[] = [];
  for (let index = 0; index < labels.length; index += 1) {
    // Skip bare public-suffix tails single-label like "com".
    if (labels.length - index < 2) {
      continue;
    }
    expressions.push(`${labels.slice(index).join(".")}/`);
  }
  // The registrable domain itself is always included.
  const registrable = registrableDomain(host);
  if (registrable && !expressions.includes(`${registrable}/`)) {
    expressions.push(`${registrable}/`);
  }
  return expressions;
}

/**
 * Checks every canonical host expression (host + parent suffixes, no
 * scheme) against Google Web Risk.
 */
export async function querySafeBrowsingHashPrefix(
  domain: string,
  apiKey: string,
  dependencies: Pick<ReputationDependencies, "fetcher" | "digest"> = {},
): Promise<boolean> {
  const fetcher = dependencies.fetcher ?? fetch;
  const digest = dependencies.digest ?? defaultDigest;

  for (const expression of webRiskExpressions(domain)) {
    const fullHash = await digest(new TextEncoder().encode(expression));
    if (await queryHashPrefix(fullHash, apiKey, fetcher)) {
      return true;
    }
  }
  // Back-compat: also check the scheme-ful https root (some entries).
  const httpsHash = await digest(
    new TextEncoder().encode(`https://${domain}/`),
  );
  return queryHashPrefix(httpsHash, apiKey, fetcher);
}

async function getSafeBrowsingMatch(
  domain: string,
  apiKey: string,
  dependencies: ReputationDependencies,
): Promise<boolean> {
  const now = dependencies.now ?? Date.now;
  const cache = dependencies.safeBrowsingCache ?? defaultSafeBrowsingCache;
  const cached = await cache.get(domain);
  if (
    cached &&
    now() - cached.checkedAt >= 0 &&
    now() - cached.checkedAt < DOMAIN_AGE_CACHE_TTL_MS
  ) {
    return cached.matched;
  }
  const existing = inFlightSafeBrowsingLookups.get(domain);
  if (existing) {
    return existing;
  }

  const lookup = querySafeBrowsingHashPrefix(domain, apiKey, {
    ...dependencies,
  })
    .then(async (matched) => {
      await cache.set(domain, { checkedAt: now(), matched });
      return matched;
    })
    .finally(() => {
      inFlightSafeBrowsingLookups.delete(domain);
    });
  inFlightSafeBrowsingLookups.set(domain, lookup);
  return lookup;
}

let bundledBlocklistSet: Set<string> | null = null;

function blocklistDomainSet(lists: BlocklistData): Set<string> {
  if (lists === bundledBlocklists) {
    bundledBlocklistSet ??= new Set(
      [...lists.openphish, ...lists.urlhaus].map((entry) =>
        entry.toLowerCase(),
      ),
    );
    return bundledBlocklistSet;
  }
  return new Set(
    [...lists.openphish, ...lists.urlhaus].map((entry) => entry.toLowerCase()),
  );
}

export async function collectReputationSignals(
  domain: string,
  settings: CardGuardSettings,
  dependencies: ReputationDependencies = {},
): Promise<ReputationResult> {
  if (!isValidDomain(domain) || settings.allowlist.includes(domain)) {
    return { signals: [], unavailable: [] };
  }

  const signals: Signal[] = [];
  const unavailable: string[] = [];
  const now = dependencies.now ?? Date.now;
  const fetcher = dependencies.fetcher ?? fetch;

  if (settings.denylist.includes(domain)) {
    signals.push("denylisted-domain");
  }

  if (settings.blocklistsEnabled) {
    const lists = dependencies.blocklists ?? bundledBlocklists;
    if (blocklistDomainSet(lists).has(domain.toLowerCase())) {
      signals.push("blocklisted-domain");
    }
  }

  if (settings.rdapEnabled) {
    try {
      const cached = await getCachedRegistration(domain, {
        fetcher,
        now,
        ageCache: dependencies.ageCache ?? defaultAgeCache,
      });
      if (cached) {
        const signal = getDomainAgeSignal(cached.registrationDate, now());
        if (signal) {
          signals.push(signal);
        }
      }
    } catch {
      unavailable.push("rdap");
    }
  }

  if (settings.safeBrowsingEnabled && settings.safeBrowsingApiKey.trim()) {
    try {
      if (
        await getSafeBrowsingMatch(
          domain,
          settings.safeBrowsingApiKey.trim(),
          dependencies,
        )
      ) {
        signals.push("safe-browsing-match");
      }
    } catch {
      unavailable.push("safe-browsing");
    }
  }

  return {
    signals: [...new Set(signals)],
    unavailable,
  };
}
