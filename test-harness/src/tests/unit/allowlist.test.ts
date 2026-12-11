import { describe, expect, it } from "vitest";
import { isKnownProcessorOrigin } from "../../../../src/core/processors";
import { registrableDomain } from "../../../../src/core/domains";
import { getPageReputationSignals } from "../../../../src/core/reputation";

/**
 * Unit tests over the REAL processor allowlist matcher and domain helpers.
 */
describe("processor allowlist matcher", () => {
  it("matches exact processor origins (C01/C02/C03 allow)", () => {
    const allowed = [
      "https://js.stripe.com",
      "https://checkoutshopper-live.adyen.com",
      "https://js.braintreegateway.com",
      "https://www.paypal.com",
      "https://web.squarecdn.com",
      "https://frames.checkout.com",
      "https://js.mollie.com",
      "https://x.klarnacdn.net",
    ];
    for (const origin of allowed) {
      expect(isKnownProcessorOrigin(origin)).toBe(true);
    }
  });

  it("rejects spoofed and lookalike origins (C04)", () => {
    expect(isKnownProcessorOrigin("https://js.stripe.com.evil.io")).toBe(false);
    expect(isKnownProcessorOrigin("https://stripe.com")).toBe(false);
    expect(isKnownProcessorOrigin("https://unknown.localhost")).toBe(false);
    expect(isKnownProcessorOrigin("https://analytics.localhost")).toBe(false);
  });
});

describe("domain normalization", () => {
  it("computes registrable domains", () => {
    expect(registrableDomain("shop.example.co.uk")).toBe("example.co.uk");
    expect(registrableDomain("merchant.github.io")).toBe("merchant.github.io");
    expect(registrableDomain("127.0.0.1")).toBeNull();
    expect(registrableDomain("localhost")).toBeNull();
  });
});

describe("local reputation heuristics", () => {
  it("does not flag lookalikes for exact brand domains", () => {
    const signals = getPageReputationSignals("paypal.com", {
      title: "PayPal",
      logoAlts: [],
      hasSupportLinks: true,
      hasUrgencyText: false,
    });
    expect(signals).toEqual([]);
  });

  it("flags IDN homoglyph lookalikes as high tier", () => {
    const idnDomain = new URL("https://рaypal.com").hostname;
    const signals = getPageReputationSignals(idnDomain, {
      title: "PayPal",
      logoAlts: [],
      hasSupportLinks: true,
      hasUrgencyText: false,
    });
    expect(signals).toContain("lookalike-domain");
  });
});
