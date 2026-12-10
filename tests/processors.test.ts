import { describe, expect, it } from "vitest";
import { isKnownProcessorOrigin } from "../src/core/processors";

describe("isKnownProcessorOrigin", () => {
  it("matches the exact origins listed for supported processors", () => {
    const allowedOrigins = [
      "https://js.stripe.com",
      "https://checkoutshopper-live.adyen.com",
      "https://www.paypal.com",
      "https://js.braintreegateway.com",
      "https://web.squarecdn.com",
      "https://frames.checkout.com",
      "https://js.mollie.com",
      "https://x.klarnacdn.net",
    ];

    for (const origin of allowedOrigins) {
      expect(isKnownProcessorOrigin(origin)).toBe(true);
    }
  });

  it("rejects spoofed, unlisted, and non-origin URLs", () => {
    expect(isKnownProcessorOrigin("https://stripe.com.evil.io")).toBe(false);
    expect(isKnownProcessorOrigin("https://js.stripe.com.evil.io")).toBe(false);
    expect(isKnownProcessorOrigin("https://stripe.com")).toBe(false);
    expect(isKnownProcessorOrigin("https://js.stripe.com:8443")).toBe(false);
    expect(isKnownProcessorOrigin("https://js.stripe.com/path")).toBe(false);
  });
});
