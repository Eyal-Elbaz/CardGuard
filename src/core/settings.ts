export interface CardGuardSettings {
  rdapEnabled: boolean;
  safeBrowsingEnabled: boolean;
  safeBrowsingApiKey: string;
  lookalikeEnabled: boolean;
  blocklistsEnabled: boolean;
  heuristicsEnabled: boolean;
  dnsCheckEnabled: boolean;
  mlScoringEnabled: boolean;
  allowlist: string[];
  denylist: string[];
  sensitivity: number;
}

export const DEFAULT_SETTINGS: CardGuardSettings = {
  rdapEnabled: false,
  safeBrowsingEnabled: false,
  safeBrowsingApiKey: "",
  lookalikeEnabled: true,
  blocklistsEnabled: true,
  heuristicsEnabled: true,
  dnsCheckEnabled: false,
  mlScoringEnabled: false,
  allowlist: [],
  denylist: [],
  sensitivity: 50,
};

function normalizeDomainList(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return [
    ...new Set(
      value
        .filter((entry): entry is string => typeof entry === "string")
        .map((entry) => entry.trim().toLowerCase())
        .filter(Boolean),
    ),
  ];
}

export function normalizeSettings(value: unknown): CardGuardSettings {
  if (typeof value !== "object" || value === null) {
    return { ...DEFAULT_SETTINGS };
  }

  const settings = value as Partial<CardGuardSettings>;
  const sensitivity =
    typeof settings.sensitivity === "number" &&
    Number.isFinite(settings.sensitivity)
      ? Math.max(0, Math.min(100, Math.round(settings.sensitivity)))
      : DEFAULT_SETTINGS.sensitivity;

  return {
    rdapEnabled: settings.rdapEnabled === true,
    safeBrowsingEnabled: settings.safeBrowsingEnabled === true,
    safeBrowsingApiKey:
      typeof settings.safeBrowsingApiKey === "string"
        ? settings.safeBrowsingApiKey
        : "",
    lookalikeEnabled: settings.lookalikeEnabled !== false,
    blocklistsEnabled: settings.blocklistsEnabled !== false,
    heuristicsEnabled: settings.heuristicsEnabled !== false,
    dnsCheckEnabled: settings.dnsCheckEnabled === true,
    mlScoringEnabled: settings.mlScoringEnabled === true,
    allowlist: normalizeDomainList(settings.allowlist),
    denylist: normalizeDomainList(settings.denylist),
    sensitivity,
  };
}
