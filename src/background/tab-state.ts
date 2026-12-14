import type { CardGuardSettings, Signal } from "../core";

/**
 * Per-tab signal state split by evidence source:
 *
 * - `dom`: the latest signal snapshot reported by each frame. A frame's new
 *   snapshot fully replaces its previous one, so corrected or removed DOM
 *   conditions stop contributing, and frames never overwrite each other.
 * - `network`: observed outbound-payload events. They accumulate for the
 *   current navigation because a past exfiltration attempt stays relevant
 *   until the page changes.
 * - `reputation`: results collected for a specific page domain, kept separate
 *   so DOM updates cannot discard them and so they expire with navigation.
 */
export interface TabState {
  dom: Record<string, Signal[]>;
  network: Signal[];
  reputation: { domain: string; signals: Signal[] } | null;
}

export function emptyTabState(): TabState {
  return { dom: {}, network: [], reputation: null };
}

function appendUnique(
  signals: readonly Signal[],
  incoming: readonly Signal[],
): Signal[] {
  return [...new Set([...signals, ...incoming])];
}

export function applyDomSnapshot(
  state: TabState,
  frameId: number,
  signals: readonly Signal[],
): TabState {
  return { ...state, dom: { ...state.dom, [frameId]: [...new Set(signals)] } };
}

export function applyNetworkObservation(
  state: TabState,
  signals: readonly Signal[],
): TabState {
  if (signals.length === 0) {
    return state;
  }
  return { ...state, network: appendUnique(state.network, signals) };
}

export function applyReputation(
  state: TabState,
  domain: string,
  signals: readonly Signal[],
): TabState {
  const previous = state.reputation;
  if (previous && previous.domain === domain) {
    return {
      ...state,
      reputation: {
        domain,
        signals: appendUnique(previous.signals, signals),
      },
    };
  }
  return { ...state, reputation: { domain, signals: [...new Set(signals)] } };
}

export function clearFrame(state: TabState, frameId: number): TabState {
  if (!(frameId in state.dom)) {
    return state;
  }
  const dom = { ...state.dom };
  delete dom[frameId];
  return { ...state, dom };
}

/** All signals currently contributing to this tab's assessment. */
export function tabStateSignals(state: TabState): Signal[] {
  const frameSignals = Object.values(state.dom).flat();
  return [
    ...new Set([
      ...frameSignals,
      ...state.network,
      ...(state.reputation?.signals ?? []),
    ]),
  ];
}

export function isValidTabState(value: unknown): value is TabState {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const state = value as Partial<TabState>;
  return (
    typeof state.dom === "object" &&
    state.dom !== null &&
    Array.isArray(state.network) &&
    (state.reputation === null ||
      (typeof state.reputation === "object" &&
        state.reputation !== null &&
        typeof state.reputation.domain === "string" &&
        Array.isArray(state.reputation.signals)))
  );
}

/**
 * Settings act as a filter over stored evidence at scoring time, so toggling a
 * lookup or heuristic recalculates assessments without losing the underlying
 * observations.
 */
export function visibleSignals(
  state: TabState,
  settings: CardGuardSettings,
  domain: string | null,
): Signal[] {
  return tabStateSignals(state).filter((signal) => {
    if (
      !settings.lookalikeEnabled &&
      ["lookalike-domain", "brand-domain-mismatch"].includes(signal)
    ) {
      return false;
    }
    if (
      !settings.heuristicsEnabled &&
      ["missing-support-links", "urgency-text"].includes(signal)
    ) {
      return false;
    }
    if (
      !settings.rdapEnabled &&
      ["domain-age-under-30-days", "domain-age-under-90-days"].includes(signal)
    ) {
      return false;
    }
    if (!settings.safeBrowsingEnabled && signal === "safe-browsing-match") {
      return false;
    }
    if (!settings.blocklistsEnabled && signal === "blocklisted-domain") {
      return false;
    }
    if (!settings.dnsCheckEnabled && signal === "dns-anomaly") {
      return false;
    }
    if (!settings.mlScoringEnabled && signal === "ml-risk") {
      return false;
    }
    if (
      signal === "denylisted-domain" &&
      (!domain || !settings.denylist.includes(domain))
    ) {
      return false;
    }
    return true;
  });
}
