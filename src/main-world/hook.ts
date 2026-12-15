import { extractCandidates } from "../core/candidates";
import { looksLikeCardNumber } from "../core/cards";
import { isCardFieldElement } from "../shared/card-input";
import { MAX_INSPECTED_BYTES, readBoundedText, readFullTextBounded } from "./bounded-read";

type Channel = "fetch" | "xhr" | "beacon" | "websocket" | "image";
type Activity = "blur" | "submit" | "click" | "pagehide" | null;

/**
 * Per-second inspection budget (sliding window over trailing samples).
 * Replaces the old lifetime budget, which permanently disabled body
 * inspection after 1 MiB total and let delayed exfiltration through.
 * Typed-digit searching is exempt from this budget (see inspectText).
 */
const BUDGET_WINDOW_MS = 1_000;
const MAX_INSPECTION_BYTES_PER_SECOND = 1_048_576;

interface BudgetSample {
  at: number;
  bytes: number;
}
const budgetSamples: BudgetSample[] = [];

function budgetRemainingBytes(now: number): number {
  while (budgetSamples.length > 0 && (budgetSamples[0]?.at ?? 0) < now - BUDGET_WINDOW_MS) {
    budgetSamples.shift();
  }
  const used = budgetSamples.reduce((sum, sample) => sum + sample.bytes, 0);
  return Math.max(0, MAX_INSPECTION_BYTES_PER_SECOND - used);
}

function accountInspectedBytes(text: string, now: number): void {
  const bytes = new TextEncoder().encode(text).byteLength;
  budgetSamples.push({ at: now, bytes });
}

/** Head+tail windows for the generic scan of oversized text bodies. */
const HEAD_TAIL_HEAD_BYTES = 32_768;
const HEAD_TAIL_TAIL_BYTES = 32_768;

/** Content types whose payloads never carry card-like text worth decoding. */
const binaryTopLevelType = /^(?:image|audio|video|font)\//i;
const binaryApplicationType =
  /^application\/(?:octet-stream|zip|gzip|x-gzip|pdf|msword|vnd\.)/i;

function isBinaryContentType(contentType: string | null): boolean {
  return (
    contentType !== null &&
    (binaryTopLevelType.test(contentType) ||
      binaryApplicationType.test(contentType))
  );
}

interface OutboundReport {
  destinationOrigin: string;
  channel: Channel;
  typedMatch: boolean;
  cardLike: boolean;
  scriptAssignedMatch: boolean;
  lastActivity: Activity;
  elapsedMs: number | null;
}

function addListener(
  target: EventTarget,
  type: string,
  listener: EventListener,
  options?: boolean | AddEventListenerOptions,
): void {
  try {
    nativeAddEventListener.call(target, type, listener, options);
  } catch {
    return;
  }
}

const typedDigits = new Set<string>();
const scriptAssignedDigits = new Set<string>();
const xhrOrigins = new WeakMap<XMLHttpRequest, string | null>();
const NativeURL = window.URL;
const NativeRequest = window.Request;
const NativeFormData = window.FormData;
const NativeBlob = window.Blob;
const NativeArrayBuffer = window.ArrayBuffer;
const NativeTextDecoder = window.TextDecoder;
const NativeURLSearchParams = window.URLSearchParams;
const NativeInputElement = window.HTMLInputElement;
const NativeFormElement = window.HTMLFormElement;
const NativeCustomEvent = window.CustomEvent;
const nativeAddEventListener = EventTarget.prototype.addEventListener;
const nativeDispatchEvent = EventTarget.prototype.dispatchEvent;
const nativeNow = window.performance.now.bind(window.performance);
const nativeQueueMicrotask = window.queueMicrotask.bind(window);
const nativeRandom = Math.random.bind(Math);
let lastActivity: { type: Exclude<Activity, null>; at: number } | null = null;

function isCardInput(input: HTMLInputElement): boolean {
  return isCardFieldElement(input);
}

function normalizeTypedDigits(value: string): string | null {
  if (!/^\d(?:[ -]?\d)*$/.test(value)) {
    return null;
  }

  const digits = value.replace(/[ -]/g, "");
  return digits.length >= 13 && digits.length <= 19 ? digits : null;
}

function remember(set: Set<string>, digits: string): void {
  set.add(digits);
  if (set.size > 32) {
    const oldest = set.values().next().value;
    if (oldest !== undefined) {
      set.delete(oldest);
    }
  }
}

function rememberTypedInput(input: HTMLInputElement): void {
  if (!isCardInput(input)) {
    return;
  }

  const digits = normalizeTypedDigits(input.value);
  if (digits) {
    remember(typedDigits, digits);
  }
}

function recordActivity(type: Exclude<Activity, null>): void {
  lastActivity = { type, at: nativeNow() };
}

function originOf(url: string | URL): string | null {
  try {
    const parsed = new NativeURL(
      url instanceof NativeURL ? url.href : url,
      location.href,
    );
    if (!["http:", "https:", "ws:", "wss:"].includes(parsed.protocol)) {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

function createReportEventName(): string {
  const bytes = new Uint8Array(16);
  try {
    window.crypto.getRandomValues(bytes);
  } catch {
    for (let index = 0; index < bytes.length; index += 1) {
      bytes[index] = Math.floor(nativeRandom() * 256);
    }
  }
  return `cardguard-report-${Array.from(bytes, (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("")}`;
}

const reportEventName = createReportEventName();

interface CandidateVerdict {
  typedMatch: boolean;
  scriptAssignedMatch: boolean;
  cardLike: boolean;
}

function verdictFromCandidates(candidates: readonly string[]): CandidateVerdict {
  return {
    typedMatch: candidates.some((candidate) => typedDigits.has(candidate)),
    scriptAssignedMatch: candidates.some((candidate) =>
      scriptAssignedDigits.has(candidate),
    ),
    cardLike: candidates.some(looksLikeCardNumber),
  };
}

function reportVerdict(
  verdict: CandidateVerdict,
  destinationOrigin: string,
  channel: Channel,
): void {
  if (!verdict.typedMatch && !verdict.scriptAssignedMatch && !verdict.cardLike) {
    return;
  }
  const elapsedMs = lastActivity
    ? Math.max(0, Math.round(nativeNow() - lastActivity.at))
    : null;
  const report: OutboundReport = {
    destinationOrigin,
    channel,
    typedMatch: verdict.typedMatch,
    cardLike: verdict.cardLike,
    scriptAssignedMatch: verdict.scriptAssignedMatch,
    lastActivity: lastActivity?.type ?? null,
    elapsedMs,
  };
  try {
    nativeDispatchEvent.call(
      document,
      new NativeCustomEvent(reportEventName, { detail: report }),
    );
  } catch {
    return;
  }
}

function mergeVerdicts(a: CandidateVerdict, b: CandidateVerdict): CandidateVerdict {
  return {
    typedMatch: a.typedMatch || b.typedMatch,
    scriptAssignedMatch: a.scriptAssignedMatch || b.scriptAssignedMatch,
    cardLike: a.cardLike || b.cardLike,
  };
}

/**
 * Inspects textual payloads. Tracked typed digits are ALWAYS searched across
 * the full body (plain, spaced, and dashed forms) regardless of size — the
 * 8 MiB full-body reader bounds memory, not visibility. The generic
 * card-like scan is budget-gated per second and uses head+tail windows for
 * oversized bodies (a truncated mid-body run cannot fabricate a match).
 */
function inspectText(
  value: string,
  destinationOrigin: string | null,
  channel: Channel,
): void {
  if (!destinationOrigin || !value) {
    return;
  }
  try {
    const now = nativeNow();
    let verdict: CandidateVerdict = { typedMatch: false, scriptAssignedMatch: false, cardLike: false };

    // 1) Typed/script-assigned digits: full-body search, always.
    if (typedDigits.size > 0 || scriptAssignedDigits.size > 0) {
      verdict = mergeVerdicts(verdict, verdictFromCandidates(extractCandidates(value)));
    }

    // 2) Generic card-like scan: per-second budget; head+tail when oversized.
    const remaining = budgetRemainingBytes(now);
    if (remaining > 0) {
      const isOversized = value.length > HEAD_TAIL_HEAD_BYTES + HEAD_TAIL_TAIL_BYTES;
      const inspected = isOversized
        ? `${value.slice(0, HEAD_TAIL_HEAD_BYTES)}${value.slice(value.length - HEAD_TAIL_TAIL_BYTES)}`
        : value.slice(0, Math.min(value.length, MAX_INSPECTED_BYTES));
      accountInspectedBytes(inspected, now);
      verdict = mergeVerdicts(verdict, verdictFromCandidates(extractCandidates(inspected)));
    }

    reportVerdict(verdict, destinationOrigin, channel);
  } catch {
    return;
  }
}

/**
 * Reads a copy of the request body. The typed-digit search reads the full
 * body (bounded at 8 MiB); the generic scan uses the bounded reader plus
 * head+tail candidates. The original request is never consumed, modified,
 * cancelled, or delayed beyond reading a clone.
 */
function inspectRequestBody(
  request: Request,
  destinationOrigin: string,
  channel: Channel,
): void {
  try {
    if (request.body === null) {
      return;
    }
    if (isBinaryContentType(request.headers.get("content-type"))) {
      return;
    }
    void (async () => {
      try {
        const bodyStream = (request.clone().body ?? request.body);
        if (!bodyStream) {
          return;
        }
        const [fullText, prefixText] = await Promise.all([
          readFullTextBounded(bodyStream),
          readBoundedText(request.clone().body ?? bodyStream),
        ]);
        let verdict: CandidateVerdict = {
          typedMatch: false,
          scriptAssignedMatch: false,
          cardLike: false,
        };
        if (typedDigits.size > 0 || scriptAssignedDigits.size > 0) {
          verdict = mergeVerdicts(
            verdict,
            verdictFromCandidates(extractCandidates(fullText)),
          );
        }
        const now = nativeNow();
        if (budgetRemainingBytes(now) > 0) {
          accountInspectedBytes(prefixText, now);
          verdict = mergeVerdicts(
            verdict,
            verdictFromCandidates(extractCandidates(prefixText)),
          );
          if (fullText.length > prefixText.length) {
            const tail = fullText.slice(fullText.length - HEAD_TAIL_TAIL_BYTES);
            verdict = mergeVerdicts(
              verdict,
              verdictFromCandidates(extractCandidates(tail)),
            );
          }
        }
        reportVerdict(verdict, destinationOrigin, channel);
      } catch {
        return;
      }
    })();
  } catch {
    return;
  }
}

function inspectPayload(
  value: unknown,
  destinationOrigin: string | null,
  channel: Channel,
): void {
  if (!destinationOrigin || value === null || value === undefined) {
    return;
  }

  try {
    if (typeof value === "string") {
      inspectText(value, destinationOrigin, channel);
      return;
    }
    if (value instanceof NativeURL) {
      inspectText(value.href, destinationOrigin, channel);
      return;
    }
    if (value instanceof NativeRequest) {
      inspectText(value.url, destinationOrigin, channel);
      inspectRequestBody(value, destinationOrigin, channel);
      return;
    }
    if (value instanceof NativeURLSearchParams) {
      inspectText(value.toString(), destinationOrigin, channel);
      return;
    }
    if (value instanceof NativeFormData) {
      for (const [, entry] of value.entries()) {
        inspectPayload(entry, destinationOrigin, channel);
      }
      return;
    }
    if (value instanceof NativeBlob) {
      // No size gate: inspectText performs the full-body typed search and
      // the budget-gated generic scan. Blob.text() still respects the
      // typed cap internally via the bounded-head selection in inspectText.
      void value
        .text()
        .then((text) => inspectText(text, destinationOrigin, channel))
        .catch(() => undefined);
      return;
    }
    if (value instanceof NativeArrayBuffer) {
      inspectText(
        new NativeTextDecoder().decode(value),
        destinationOrigin,
        channel,
      );
      return;
    }
    if (NativeArrayBuffer.isView(value)) {
      const bytes = new Uint8Array(
        value.buffer,
        value.byteOffset,
        value.byteLength,
      );
      inspectText(
        new NativeTextDecoder().decode(bytes),
        destinationOrigin,
        channel,
      );
    }
  } catch {
    return;
  }
}

function installValueSetterHook(): void {
  try {
    const prototype = HTMLInputElement.prototype;
    const descriptor = Object.getOwnPropertyDescriptor(prototype, "value");
    if (!descriptor?.set || !descriptor.configurable) {
      return;
    }

    const nativeSetter = descriptor.set;
    Object.defineProperty(prototype, "value", {
      ...descriptor,
      set(value: string) {
        nativeSetter.call(this, value);
        try {
          if (isCardInput(this)) {
            return;
          }
          for (const candidate of extractCandidates(value)) {
            if (looksLikeCardNumber(candidate)) {
              remember(scriptAssignedDigits, candidate);
            }
          }
        } catch {
          return;
        }
      },
    });
  } catch {
    return;
  }
}

function installFetchHook(): void {
  try {
    const nativeFetch = window.fetch;
    const wrappedFetch: typeof window.fetch = function (
      this: Window,
      input,
      init,
    ) {
      const callNative = () =>
        arguments.length <= 1
          ? nativeFetch.call(this, input)
          : nativeFetch.call(this, input, init);
      try {
        const request = input instanceof NativeRequest ? input : undefined;
        const requestUrl =
          typeof input === "string"
            ? input
            : input instanceof NativeURL
              ? input.href
              : request?.url;
        const destinationOrigin = requestUrl ? originOf(requestUrl) : null;
        if (requestUrl) {
          inspectText(requestUrl, destinationOrigin, "fetch");
        }

        if (init?.body !== undefined) {
          inspectPayload(init.body, destinationOrigin, "fetch");
        } else if (request) {
          inspectRequestBody(request, destinationOrigin ?? "", "fetch");
        }
      } catch {
        return callNative();
      }
      return callNative();
    };

    Object.defineProperty(window, "fetch", {
      configurable: true,
      enumerable: true,
      writable: true,
      value: wrappedFetch,
    });
  } catch {
    return;
  }
}

function installXhrHooks(): void {
  try {
    const prototype = XMLHttpRequest.prototype;
    const nativeOpen = prototype.open;
    prototype.open = function (
      this: XMLHttpRequest,
      method: string,
      url: string | URL,
      ...options: [
        async?: boolean,
        username?: string | null,
        password?: string | null,
      ]
    ) {
      const result = Reflect.apply(nativeOpen, this, [method, url, ...options]);
      try {
        xhrOrigins.set(this, originOf(url));
      } catch {
        xhrOrigins.set(this, null);
      }
      return result;
    };

    const nativeSend = prototype.send;
    prototype.send = function (
      this: XMLHttpRequest,
      ...bodyArgs: [body?: Document | XMLHttpRequestBodyInit | null]
    ) {
      try {
        inspectPayload(bodyArgs[0], xhrOrigins.get(this) ?? null, "xhr");
      } catch {
        return Reflect.apply(nativeSend, this, bodyArgs);
      }
      return Reflect.apply(nativeSend, this, bodyArgs);
    };
  } catch {
    return;
  }
}

function installBeaconHook(): void {
  try {
    const nativeSendBeacon = navigator.sendBeacon;
    const wrappedSendBeacon: typeof navigator.sendBeacon = function (
      this: Navigator,
      url,
      data,
    ) {
      const callNative = () =>
        arguments.length <= 1
          ? nativeSendBeacon.call(this, url)
          : nativeSendBeacon.call(this, url, data);
      try {
        const destinationOrigin = originOf(url);
        inspectText(
          url instanceof NativeURL ? url.href : url,
          destinationOrigin,
          "beacon",
        );
        inspectPayload(data, destinationOrigin, "beacon");
      } catch {
        return callNative();
      }
      return callNative();
    };
    Object.defineProperty(navigator, "sendBeacon", {
      configurable: true,
      enumerable: false,
      writable: true,
      value: wrappedSendBeacon,
    });
  } catch {
    return;
  }
}

function installWebSocketHook(): void {
  try {
    const prototype = WebSocket.prototype;
    const nativeSend = prototype.send;
    prototype.send = function (this: WebSocket, data) {
      try {
        inspectPayload(data, originOf(this.url), "websocket");
      } catch {
        return nativeSend.call(this, data);
      }
      return nativeSend.call(this, data);
    };
  } catch {
    return;
  }
}

function installImageHooks(): void {
  try {
    const prototype = HTMLImageElement.prototype;
    const descriptor = Object.getOwnPropertyDescriptor(prototype, "src");
    if (descriptor?.set && descriptor.configurable) {
      const nativeSetter = descriptor.set;
      const nativeGetter = descriptor.get;
      Object.defineProperty(prototype, "src", {
        ...descriptor,
        set(this: HTMLImageElement, value: string) {
          nativeSetter.call(this, value);
          try {
            const assignedUrl = nativeGetter?.call(this);
            if (assignedUrl) {
              inspectText(assignedUrl, originOf(assignedUrl), "image");
            }
          } catch {
            return;
          }
        },
      });
    }
  } catch {
    return;
  }
}

/** The real event target, un-retargeted for shadow-DOM inputs. */
function composedInputTarget(event: Event): HTMLInputElement | null {
  const path = event.composedPath();
  const first = path[0];
  return first instanceof NativeInputElement ? first : null;
}

function installTypedInputTracking(): void {
  addListener(
    document,
    "input",
    (event) => {
      if (!event.isTrusted) {
        return;
      }
      const input = composedInputTarget(event);
      if (!input) {
        return;
      }
      rememberTypedInput(input);
    },
    true,
  );

  addListener(
    document,
    "blur",
    (event) => {
      if (!event.isTrusted) {
        return;
      }
      const input = composedInputTarget(event);
      if (!input) {
        return;
      }
      if (isCardInput(input)) {
        rememberTypedInput(input);
        recordActivity("blur");
      }
    },
    true,
  );

  addListener(
    document,
    "submit",
    (event) => {
      if (!event.isTrusted || !(event.target instanceof NativeFormElement)) {
        return;
      }
      const cardInputs = Array.from(
        event.target.querySelectorAll("input"),
      ).filter(isCardInput);
      if (cardInputs.length > 0) {
        for (const input of cardInputs) {
          rememberTypedInput(input);
        }
        recordActivity("submit");
      }
    },
    true,
  );

  // Trusted clicks on buttons/inputs record a "click" activity so the
  // content script can distinguish a first-party checkout activation
  // (click Pay → fetch) from a blur-triggered skimmer beacon.
  addListener(
    document,
    "click",
    (event) => {
      if (!event.isTrusted) {
        return;
      }
      const path = event.composedPath();
      const target = path[0];
      if (
        target instanceof HTMLButtonElement ||
        target instanceof HTMLInputElement ||
        (target instanceof Element && target.closest("button, input[type=submit], input[type=button], [role=button]"))
      ) {
        recordActivity("click");
      }
    },
    true,
  );

  addListener(
    window,
    "pagehide",
    () => {
      recordActivity("pagehide");
      budgetSamples.length = 0;
      try {
        nativeQueueMicrotask(() => {
          typedDigits.clear();
          scriptAssignedDigits.clear();
        });
      } catch {
        typedDigits.clear();
        scriptAssignedDigits.clear();
      }
    },
    true,
  );
}

installTypedInputTracking();
installValueSetterHook();
installFetchHook();
installXhrHooks();
installBeaconHook();
installWebSocketHook();
installImageHooks();

function announceReady(): void {
  try {
    nativeDispatchEvent.call(
      document,
      new NativeCustomEvent("cardguard-hook-ready", {
        detail: reportEventName,
      }),
    );
  } catch {
    return;
  }
}

// Initial announce (covers content scripts that load after the hook).
announceReady();

// Handshake: the isolated content script pings for readiness; re-announce
// so a hook loaded before the content listener attached is still picked up.
addListener(document, "cardguard-hook-ping", () => announceReady(), true);
