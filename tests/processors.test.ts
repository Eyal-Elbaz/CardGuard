import { describe, expect, it } from "vitest";
import {
  isKnownProcessorOrigin,
  isKnownProcessorHost,
} from "../src/core/processors";

describe("isKnownProcessorOrigin", () => {
  it("matches processor registrable domains over HTTPS (any subdomain)", () => {
    const allowedOrigins = [
      "https://js.stripe.com",
      "https://api.stripe.com",
      "https://anything.stripe.com",
      "https://checkoutshopper-live.adyen.com",
      "https://www.paypal.com",
      "https://js.braintreegateway.com",
      "https://web.squarecdn.com",
      "https://frames.checkout.com",
      "https://js.mollie.com",
      "https://x.klarnacdn.net",
      "https://cdn.shopify.com",
      "https://secure.authorize.net",
      "https://checkout.worldpay.com",
      "https://hosted.recurly.com",
      "https://pay.amazon.com",
    ];

    for (const origin of allowedOrigins) {
      expect(isKnownProcessorOrigin(origin), origin).toBe(true);
    }
  });

  it("requires HTTPS", () => {
    expect(isKnownProcessorOrigin("http://js.stripe.com")).toBe(false);
  });

  it("does not trust lookalikes or non-processor subdomains of shared parents", () => {
    expect(isKnownProcessorOrigin("https://stripe.com.evil.io")).toBe(false);
    expect(isKnownProcessorOrigin("https://js.stripe.com.evil.io")).toBe(false);
    expect(isKnownProcessorOrigin("https://stripe.com")).toBe(true);
    // amazon.com itself is not a processor domain (Amazon Pay is
    // pay.amazon.com exact-host only).
    expect(isKnownProcessorOrigin("https://www.amazon.com")).toBe(false);
    expect(isKnownProcessorOrigin("https://evilamazon.com")).toBe(false);
    expect(isKnownProcessorOrigin("https://js.stripe.com:8443")).toBe(true);
    expect(isKnownProcessorOrigin("https://js.stripe.com/path")).toBe(true);
  });

  it("matches hosts by registrable domain", () => {
    expect(isKnownProcessorHost("js.stripe.com")).toBe(true);
    expect(isKnownProcessorHost("shopify.com")).toBe(true);
    expect(isKnownProcessorHost("pay.amazon.com")).toBe(true);
    expect(isKnownProcessorHost("www.amazon.com")).toBe(false);
    expect(isKnownProcessorHost("evil.io")).toBe(false);
  });
});
