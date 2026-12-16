import { Buffer } from "node:buffer";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS, getPageReputationSignals, isKnownDomain, isPopularDomain } from "../src/core";
import {
  collectReputationSignals,
  DOMAIN_AGE_CACHE_TTL_MS,
  querySafeBrowsingHashPrefix,
  webRiskExpressions,
  type DomainAgeCache,
} from "../src/background/reputation";

function rdapResponse(registrationDate: string): Response {
  return new Response(
    JSON.stringify({
      events: [{ eventAction: "registration", eventDate: registrationDate }],
    }),
    { status: 200 },
  );
}

function settings(
  overrides: Partial<typeof DEFAULT_SETTINGS>,
): typeof DEFAULT_SETTINGS {
  return { ...DEFAULT_SETTINGS, ...overrides };
}

describe("reputation lookups", () => {
  it("keeps all external lookups opt-in by default", async () => {
    const fetcher = vi.fn();
    const result = await collectReputationSignals(
      "privacy-test.example",
      DEFAULT_SETTINGS,
      { fetcher: fetcher as typeof fetch },
    );

    expect(result.signals).toEqual([]);
    expect(result.unavailable).toEqual([]);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("uses only the registrable domain for RDAP and marks domains under 30 days", async () => {
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      expect(String(input)).toBe("https://rdap.org/domain/example.com");
      return rdapResponse("2026-12-01T00:00:00Z");
    });

    const result = await collectReputationSignals(
      "example.com",
      settings({ rdapEnabled: true }),
      {
        fetcher: fetcher as typeof fetch,
        now: () => Date.parse("2026-12-10T00:00:00Z"),
        ageCache: new MapAgeCache(),
      },
    );

    expect(result.signals).toContain("domain-age-under-30-days");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("caches registration dates per domain for 24 hours", async () => {
    let now = Date.parse("2026-12-10T00:00:00Z");
    const cache = new MapAgeCache();
    const fetcher = vi.fn(async () => rdapResponse("2026-11-11T00:00:00Z"));
    const dependencies = {
      fetcher: fetcher as typeof fetch,
      now: () => now,
      ageCache: cache,
    };

    const first = await collectReputationSignals(
      "cache-test.example",
      settings({ rdapEnabled: true }),
      dependencies,
    );
    now += DOMAIN_AGE_CACHE_TTL_MS - 1;
    const second = await collectReputationSignals(
      "cache-test.example",
      settings({ rdapEnabled: true }),
      dependencies,
    );
    expect(first.signals).toContain("domain-age-under-30-days");
    expect(second.signals).toContain("domain-age-under-30-days");
    expect(fetcher).toHaveBeenCalledTimes(1);

    now += 2;
    const refreshed = await collectReputationSignals(
      "cache-test.example",
      settings({ rdapEnabled: true }),
      dependencies,
    );
    expect(refreshed.signals).toContain("domain-age-under-90-days");
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("caches RDAP failures briefly instead of retrying on every scan", async () => {
    let now = Date.parse("2026-12-10T00:00:00Z");
    const cache = new MapAgeCache();
    const fetcher = vi.fn(async () => new Response("error", { status: 500 }));
    const dependencies = {
      fetcher: fetcher as typeof fetch,
      now: () => now,
      ageCache: cache,
    };

    const first = await collectReputationSignals(
      "failing.example",
      settings({ rdapEnabled: true }),
      dependencies,
    );
    expect(first.unavailable).toEqual(["rdap"]);

    now += 1;
    const second = await collectReputationSignals(
      "failing.example",
      settings({ rdapEnabled: true }),
      dependencies,
    );
    expect(second.signals).toEqual([]);
    expect(fetcher).toHaveBeenCalledTimes(1);

    now += DOMAIN_AGE_CACHE_TTL_MS;
    await collectReputationSignals(
      "failing.example",
      settings({ rdapEnabled: true }),
      dependencies,
    );
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("marks domains 30–89 days old as weak and leaves older domains unflagged", async () => {
    const weak = await collectReputationSignals(
      "weak-age.example",
      settings({ rdapEnabled: true }),
      {
        fetcher: vi.fn(async () =>
          rdapResponse("2026-10-12T00:00:00Z"),
        ) as typeof fetch,
        now: () => Date.parse("2026-12-10T00:00:00Z"),
        ageCache: new MapAgeCache(),
      },
    );
    const old = await collectReputationSignals(
      "old-age.example",
      settings({ rdapEnabled: true }),
      {
        fetcher: vi.fn(async () =>
          rdapResponse("2026-08-01T00:00:00Z"),
        ) as typeof fetch,
        now: () => Date.parse("2026-12-10T00:00:00Z"),
        ageCache: new MapAgeCache(),
      },
    );

    expect(weak.signals).toContain("domain-age-under-90-days");
    expect(weak.signals).not.toContain("domain-age-under-30-days");
    expect(old.signals).toEqual([]);
  });

  it("sends hash prefixes of scheme-less host expressions instead of the domain or URL", async () => {
    const rootHash = Uint8Array.from({ length: 32 }, (_, index) => index + 1);
    const otherHash = Uint8Array.from({ length: 32 }, (_, index) => index + 2);
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const requestUrl = new URL(String(input));
      expect(requestUrl.pathname).toBe("/v1/hashes:search");
      expect(requestUrl.toString()).not.toContain("example.net");
      expect(requestUrl.searchParams.get("key")).toBe("test-key");

      const hashPrefix = requestUrl.searchParams.get("hashPrefix");
      if (
        hashPrefix === Buffer.from(rootHash.slice(0, 4)).toString("base64url")
      ) {
        return new Response(
          JSON.stringify({
            threats: [{ hash: Buffer.from(rootHash).toString("base64") }],
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });

    await expect(
      querySafeBrowsingHashPrefix("example.net", "test-key", {
        fetcher: fetcher as typeof fetch,
        digest: async (input) =>
          new TextDecoder().decode(input) === "example.net/"
            ? rootHash
            : otherHash,
      }),
    ).resolves.toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("checks parent-host suffixes when only a subdomain is known", async () => {
    const parentHash = Uint8Array.from({ length: 32 }, () => 7);
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const requestUrl = new URL(String(input));
      if (
        requestUrl.searchParams.get("hashPrefix") ===
        Buffer.from(parentHash.slice(0, 4)).toString("base64url")
      ) {
        return new Response(
          JSON.stringify({
            threats: [{ hash: Buffer.from(parentHash).toString("base64") }],
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });

    await expect(
      querySafeBrowsingHashPrefix("shop.example.com", "test-key", {
        fetcher: fetcher as typeof fetch,
        digest: async (input) =>
          new TextDecoder().decode(input) === "example.com/"
            ? parentHash
            : Uint8Array.from({ length: 32 }, () => 9),
      }),
    ).resolves.toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("builds scheme-less host expressions with parent suffixes and no URL scheme", () => {
    expect(webRiskExpressions("shop.example.com")).toEqual([
      "shop.example.com/",
      "example.com/",
    ]);
    expect(webRiskExpressions("example.com")).toEqual(["example.com/"]);
    for (const expression of webRiskExpressions("shop.example.com")) {
      expect(expression).not.toMatch(/^https?:\/\//);
      expect(expression.endsWith("/")).toBe(true);
    }
  });

  it("matches a known SHA-256 vector for the scheme-less expression 'example.com/'", async () => {
    // SHA-256("example.com/") — independently computed reference vector.
    const KNOWN = Buffer.from(
      "c9mG4AkGXxgsELy2pF2z1u2pSY+JMGVK8mU/ipOM2AE=",
      "base64",
    );
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const requestUrl = new URL(String(input));
      expect(requestUrl.searchParams.get("hashPrefix")).toBe(
        KNOWN.slice(0, 4).toString("base64url"),
      );
      return new Response(
        JSON.stringify({ threats: [{ hash: KNOWN.toString("base64") }] }),
        { status: 200 },
      );
    });

    await expect(
      querySafeBrowsingHashPrefix("example.com", "test-key", {
        fetcher: fetcher as typeof fetch,
      }),
    ).resolves.toBe(true);
  });

  it("checks bundled blocklists locally and skips all checks for trusted domains", async () => {
    const fetcher = vi.fn();
    const blocked = await collectReputationSignals(
      "bad.example",
      settings({ rdapEnabled: true }),
      {
        fetcher: fetcher as typeof fetch,
        blocklists: {
          updatedAt: null,
          openphish: ["bad.example"],
          urlhaus: [],
        },
      },
    );
    const trustedFetcher = vi.fn();
    const trusted = await collectReputationSignals(
      "bad.example",
      settings({
        rdapEnabled: true,
        allowlist: ["bad.example"],
      }),
      { fetcher: trustedFetcher as typeof fetch },
    );

    expect(blocked.signals).toContain("blocklisted-domain");
    expect(trusted.signals).toEqual([]);
    expect(trustedFetcher).not.toHaveBeenCalled();
  });
});

describe("local page reputation", () => {
  it("detects IDN homoglyphs, edit-distance lookalikes, and brand mismatches", () => {
    const context = {
      title: "PayPal account",
      logoAlts: ["PayPal logo"],
      hasSupportLinks: true,
      hasUrgencyText: false,
    };
    const idnDomain = new URL("https://рaypal.com").hostname;

    expect(getPageReputationSignals(idnDomain, context)).toContain(
      "lookalike-domain",
    );
    expect(getPageReputationSignals("paypa1.com", context)).toContain(
      "lookalike-domain",
    );
    expect(getPageReputationSignals("merchant.example", context)).toContain(
      "brand-domain-mismatch",
    );
  });

  it("keeps missing support links and urgency text as low-weight local signals", () => {
    expect(
      getPageReputationSignals("merchant.example", {
        title: "Online shop",
        logoAlts: [],
        hasSupportLinks: false,
        hasUrgencyText: true,
      }),
    ).toEqual(["missing-support-links", "urgency-text"]);
  });

  it("does not warn for real Amazon ccTLDs", () => {
    const context = {
      title: "Online shop",
      logoAlts: ["Amazon logo"],
      hasSupportLinks: true,
      hasUrgencyText: false,
    };
    expect(getPageReputationSignals("amazon.de", context)).not.toContain(
      "brand-domain-mismatch",
    );
    expect(getPageReputationSignals("amazon.de", context)).not.toContain(
      "lookalike-domain",
    );
    expect(getPageReputationSignals("amazon.fr", context)).not.toContain(
      "brand-domain-mismatch",
    );
  });

  it("does not flag viva.com as a visa lookalike (short-label exclusion)", () => {
    const signals = getPageReputationSignals("viva.com", {
      title: "Viva",
      logoAlts: [],
      hasSupportLinks: true,
      hasUrgencyText: false,
    });
    expect(signals).not.toContain("lookalike-domain");
  });

  it("does not warn for apply.com (substring of 'apple' is not a mention)", () => {
    const signals = getPageReputationSignals("apply.com", {
      title: "Apply now for credit",
      logoAlts: [],
      hasSupportLinks: true,
      hasUrgencyText: false,
    });
    expect(signals).not.toContain("brand-domain-mismatch");
  });

  it("does not flag apply.com as an apple lookalike (non-confusable substitution)", () => {
    const signals = getPageReputationSignals("apply.com", {
      title: "Apply",
      logoAlts: [],
      hasSupportLinks: true,
      hasUrgencyText: false,
    });
    expect(signals).not.toContain("lookalike-domain");
  });

  it("still flags confusable digit/letter substitutions and transpositions", () => {
    const base = {
      title: "PayPal",
      logoAlts: [],
      hasSupportLinks: true,
      hasUrgencyText: false,
    };
    // l -> 1 visually confusable.
    expect(getPageReputationSignals("paypa1.com", base)).toContain("lookalike-domain");
    // Adjacent transposition of the final a/l.
    expect(getPageReputationSignals("paypla.com", base)).toContain("lookalike-domain");
  });

  it("does not warn for Visa/Mastercard payment logos on arbitrary merchants", () => {
    const signals = getPageReputationSignals("merchant.example", {
      title: "Acme Shop",
      logoAlts: ["Visa", "Mastercard", "PayPal", "Stripe accepted"],
      hasSupportLinks: true,
      hasUrgencyText: false,
    });
    expect(signals).not.toContain("brand-domain-mismatch");
  });

  it("does not trust multi-tenant/shared platform hosts by registrable domain", () => {
    // Shared platforms host arbitrary tenant/subdomain content; they must
    // not inherit checkout/domain trust across all subdomains.
    for (const host of [
      "google.com",
      "canva.com",
      "notion.so",
      "dropbox.com",
      "github.com",
      "live.com",
      "office.com",
    ]) {
      expect(isKnownDomain(host), `known:${host}`).toBe(false);
      expect(isPopularDomain(host), `popular:${host}`).toBe(false);
    }
    // A normal first-party retailer remains trusted/popular.
    expect(isPopularDomain("amazon.com")).toBe(true);
    expect(isKnownDomain("amazon.com")).toBe(true);
  });

  it("suppresses support/urgency heuristics on bundled popular domains", () => {
    const signals = getPageReputationSignals("amazon.com", {
      title: "Amazon",
      logoAlts: [],
      hasSupportLinks: false,
      hasUrgencyText: true,
    });
    expect(signals).not.toContain("missing-support-links");
    expect(signals).not.toContain("urgency-text");
  });
});

class MapAgeCache implements DomainAgeCache {
  private readonly values = new Map<
    string,
    { checkedAt: number; registrationDate: string | null }
  >();

  async get(domain: string) {
    return this.values.get(domain);
  }

  async set(
    domain: string,
    value: { checkedAt: number; registrationDate: string | null },
  ) {
    this.values.set(domain, value);
  }
}
