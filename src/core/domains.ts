import { getDomain } from "tldts";

export function registrableDomain(host: string): string | null {
  return getDomain(host, { allowPrivateDomains: true });
}
