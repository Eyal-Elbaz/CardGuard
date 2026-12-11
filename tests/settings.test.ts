import { describe, expect, it } from "vitest";
import {
  DEFAULT_SETTINGS,
  normalizeSettings,
} from "../src/core/settings";

describe("normalizeSettings", () => {
  it("returns defaults for missing or malformed settings", () => {
    expect(normalizeSettings(undefined)).toEqual(DEFAULT_SETTINGS);
    expect(normalizeSettings(null)).toEqual(DEFAULT_SETTINGS);
    expect(normalizeSettings("settings")).toEqual(DEFAULT_SETTINGS);
    expect(normalizeSettings(42)).toEqual(DEFAULT_SETTINGS);
  });

  it("keeps explicit opt-in toggles enabled only for true values", () => {
    expect(normalizeSettings({ rdapEnabled: true }).rdapEnabled).toBe(true);
    expect(normalizeSettings({ rdapEnabled: "yes" }).rdapEnabled).toBe(false);
    expect(normalizeSettings({ safeBrowsingEnabled: 1 }).safeBrowsingEnabled).toBe(
      false,
    );
  });

  it("defaults opt-out toggles to enabled", () => {
    expect(normalizeSettings({}).lookalikeEnabled).toBe(true);
    expect(normalizeSettings({ lookalikeEnabled: false }).lookalikeEnabled).toBe(
      false,
    );
    expect(normalizeSettings({ blocklistsEnabled: false }).blocklistsEnabled).toBe(
      false,
    );
    expect(normalizeSettings({ heuristicsEnabled: false }).heuristicsEnabled).toBe(
      false,
    );
  });

  it("clamps sensitivity to the supported range and rounds values", () => {
    expect(normalizeSettings({ sensitivity: 140 }).sensitivity).toBe(100);
    expect(normalizeSettings({ sensitivity: -5 }).sensitivity).toBe(0);
    expect(normalizeSettings({ sensitivity: 49.6 }).sensitivity).toBe(50);
    expect(normalizeSettings({ sensitivity: "80" }).sensitivity).toBe(
      DEFAULT_SETTINGS.sensitivity,
    );
  });

  it("normalizes allowlists and denylists to unique lowercase domains", () => {
    const normalized = normalizeSettings({
      allowlist: [" Example.com ", "example.com", "Shop.Example", "", 5],
      denylist: ["BAD.example", "bad.example"],
    });

    expect(normalized.allowlist).toEqual(["example.com", "shop.example"]);
    expect(normalized.denylist).toEqual(["bad.example"]);
  });

  it("drops non-string domain lists and preserves string API keys", () => {
    const normalized = normalizeSettings({
      allowlist: "example.com",
      safeBrowsingApiKey: " key ",
    });

    expect(normalized.allowlist).toEqual([]);
    expect(normalized.safeBrowsingApiKey).toBe(" key ");
    expect(normalizeSettings({ safeBrowsingApiKey: 5 }).safeBrowsingApiKey).toBe(
      "",
    );
  });
});
