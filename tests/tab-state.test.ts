import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, type Signal } from "../src/core";
import {
  applyDomSnapshot,
  applyNetworkObservation,
  applyReputation,
  clearFrame,
  emptyTabState,
  isValidTabState,
  tabStateSignals,
  visibleSignals,
} from "../src/background/tab-state";

const domSignals: Signal[] = [
  "top-level-card-field",
  "insecure-form-action",
];

describe("DOM snapshots", () => {
  it("replaces a frame's snapshot so corrected signals stop contributing", () => {
    let state = applyDomSnapshot(emptyTabState(), 0, [
      "top-level-card-field",
      "cross-origin-form-action",
    ]);
    state = applyDomSnapshot(state, 0, ["top-level-card-field"]);

    expect(tabStateSignals(state)).toEqual(["top-level-card-field"]);
  });

  it("keeps frames independent instead of overwriting each other", () => {
    let state = applyDomSnapshot(emptyTabState(), 0, [
      "top-level-card-field",
    ]);
    state = applyDomSnapshot(state, 2, ["untrusted-iframe-origin"]);
    state = applyDomSnapshot(state, 2, []);

    expect(tabStateSignals(state)).toEqual(["top-level-card-field"]);
  });

  it("removes a detached frame without touching other frames", () => {
    let state = applyDomSnapshot(emptyTabState(), 0, [
      "top-level-card-field",
    ]);
    state = applyDomSnapshot(state, 3, ["hidden-card-field"]);
    state = clearFrame(state, 3);

    expect(tabStateSignals(state)).toEqual(["top-level-card-field"]);
    expect(clearFrame(state, 42)).toEqual(state);
  });
});

describe("network observations", () => {
  it("accumulate across updates and deduplicate", () => {
    let state = applyNetworkObservation(emptyTabState(), [
      "typed-card-egress",
    ]);
    state = applyDomSnapshot(state, 0, domSignals);
    state = applyNetworkObservation(state, ["typed-card-egress"]);

    expect(tabStateSignals(state)).toEqual([
      "top-level-card-field",
      "insecure-form-action",
      "typed-card-egress",
    ]);
  });

  it("survive later DOM snapshot updates", () => {
    let state = applyNetworkObservation(emptyTabState(), [
      "cross-origin-card-payload",
    ]);
    state = applyDomSnapshot(state, 0, []);
    state = applyDomSnapshot(state, 1, ["top-level-card-field"]);

    expect(tabStateSignals(state)).toEqual(
      expect.arrayContaining([
        "cross-origin-card-payload",
        "top-level-card-field",
      ]),
    );
    expect(tabStateSignals(state)).toHaveLength(2);
  });
});

describe("reputation results", () => {
  it("accumulate for the same domain and reset when the domain changes", () => {
    let state = applyReputation(emptyTabState(), "shop.example", [
      "domain-age-under-30-days",
    ]);
    state = applyReputation(state, "shop.example", ["lookalike-domain"]);
    expect(state.reputation?.signals).toEqual([
      "domain-age-under-30-days",
      "lookalike-domain",
    ]);

    state = applyReputation(state, "other.example", []);
    expect(state.reputation).toEqual({
      domain: "other.example",
      signals: [],
    });
  });
});

describe("visibleSignals", () => {
  const state = (() => {
    let next = applyDomSnapshot(emptyTabState(), 0, [
      "top-level-card-field",
      "missing-support-links",
      "urgency-text",
      "safe-browsing-match",
      "blocklisted-domain",
      "denylisted-domain",
    ]);
    next = applyReputation(next, "shop.example", [
      "domain-age-under-90-days",
      "denylisted-domain",
    ]);
    return next;
  })();

  it("applies every settings toggle", () => {
    // External lookups are off by default, so their signals stay hidden while
    // the observations themselves are preserved in state.
    expect(visibleSignals(state, DEFAULT_SETTINGS, "shop.example")).toEqual([
      "top-level-card-field",
      "missing-support-links",
      "urgency-text",
      "blocklisted-domain",
    ]);

    expect(
      visibleSignals(
        state,
        { ...DEFAULT_SETTINGS, heuristicsEnabled: false },
        "shop.example",
      ),
    ).toEqual(["top-level-card-field", "blocklisted-domain"]);

    expect(
      visibleSignals(
        state,
        {
          ...DEFAULT_SETTINGS,
          rdapEnabled: true,
          safeBrowsingEnabled: true,
          denylist: ["shop.example"],
        },
        "shop.example",
      ),
    ).toEqual([
      "top-level-card-field",
      "missing-support-links",
      "urgency-text",
      "safe-browsing-match",
      "blocklisted-domain",
      "denylisted-domain",
      "domain-age-under-90-days",
    ]);
  });

  it("requires the current domain to be denied for denylisted-domain", () => {
    const withoutDenylist = visibleSignals(
      state,
      { ...DEFAULT_SETTINGS, denylist: ["other.example"] },
      "shop.example",
    );
    expect(withoutDenylist).not.toContain("denylisted-domain");
  });
});

describe("isValidTabState", () => {
  it("accepts well-formed state and rejects malformed values", () => {
    expect(isValidTabState(emptyTabState())).toBe(true);
    expect(isValidTabState({ dom: {}, network: [], reputation: null })).toBe(
      true,
    );
    expect(isValidTabState(null)).toBe(false);
    expect(isValidTabState({ dom: {}, network: "no" })).toBe(false);
    expect(isValidTabState({ dom: {}, network: [], reputation: {} })).toBe(
      false,
    );
  });
});
