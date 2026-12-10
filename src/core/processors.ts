import processorAllowlist from "./processors.json";

const knownProcessorOrigins = new Set(processorAllowlist.origins);

export function isKnownProcessorOrigin(origin: string): boolean {
  return knownProcessorOrigins.has(origin);
}
