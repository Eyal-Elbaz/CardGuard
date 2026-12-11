/**
 * Optional DNS-sanity check for known trusted domains (Chrome only;
 * requires the optional "dns" permission and stays off by default).
 *
 * A hosts-file or resolver hijack that maps a known brand domain to a local
 * or private address would defeat domain-based trust, so when the check is
 * enabled we verify that the registrable domain resolves to public
 * infrastructure before treating it as trusted. Resolution *failures* are
 * reported as "unavailable" (captive portals and offline states must not
 * create false alarms); only obviously bogus resolved addresses count as
 * anomalies.
 */

interface DnsResolveInfo {
  resultCode: number;
  data?: string;
  addresses?: string[];
}

interface DnsApi {
  resolve(
    hostname: string,
    callback: (resolveInfo: DnsResolveInfo) => void,
  ): void;
}

export type DnsSanity = "ok" | "anomaly" | "unavailable";

function isPrivateIPv4(ip: string): boolean {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return false;
  }
  const [first, second] = parts as [number, number, number, number];
  if (first === 0 || first === 10 || first === 127) {
    return true;
  }
  if (first === 100 && second >= 64 && second <= 127) {
    return true;
  }
  if (first === 172 && second >= 16 && second <= 31) {
    return true;
  }
  if (first === 192 && second === 168) {
    return true;
  }
  if (first === 169 && second === 254) {
    return true;
  }
  return false;
}

function isPrivateIPv6(ip: string): boolean {
  const normalized = ip.toLowerCase();
  return (
    normalized === "::1" ||
    normalized === "::" ||
    normalized.startsWith("fe80:") ||
    normalized.startsWith("fc") ||
    normalized.startsWith("fd")
  );
}

function isBogusAddress(address: string): boolean {
  return isPrivateIPv4(address) || isPrivateIPv6(address);
}

export function dnsApi(): DnsApi | undefined {
  const globalChrome = globalThis as { chrome?: { dns?: DnsApi } };
  const api = globalChrome.chrome?.dns;
  return typeof api?.resolve === "function" ? api : undefined;
}

export function checkDnsSanity(domain: string): Promise<DnsSanity> {
  const api = dnsApi();
  if (!api) {
    return Promise.resolve("unavailable");
  }

  return new Promise((resolve) => {
    try {
      api.resolve(domain, (info) => {
        const error = chrome.runtime.lastError;
        if (error || info.resultCode !== 0) {
          resolve("unavailable");
          return;
        }
        const addresses = [...(info.addresses ?? []), ...(info.data ? [info.data] : [])];
        if (addresses.length === 0) {
          resolve("unavailable");
          return;
        }
        resolve(addresses.some((address) => isBogusAddress(address)) ? "anomaly" : "ok");
      });
    } catch {
      resolve("unavailable");
    }
  });
}
