import { describe, expect, it } from "vitest";
import { registrableDomain } from "../src/core/domains";

describe("registrableDomain", () => {
  it("uses public suffix rules for multi-label suffixes", () => {
    expect(registrableDomain("checkout.store.example.co.uk")).toBe(
      "example.co.uk",
    );
  });

  it("uses private suffix rules for hosted tenants", () => {
    expect(registrableDomain("shop.example.github.io")).toBe(
      "example.github.io",
    );
  });

  it("returns null for hosts without a registrable domain", () => {
    expect(registrableDomain("localhost")).toBeNull();
    expect(registrableDomain("127.0.0.1")).toBeNull();
  });
});
