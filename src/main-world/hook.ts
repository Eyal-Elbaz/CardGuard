import { extractCandidates, looksLikeCardNumber } from "../core";
import { isCardFieldElement } from "../shared/card-input";
import { MAX_INSPECTED_BYTES, readBoundedText } from "./bounded-read";

type Channel = "fetch" | "xhr" | "beacon" | "websocket" | "image";
type Activity = "blur" | "submit" | "pagehide" | null;

/**
 * Aggregate budget for payload inspection per page. Once exceeded, further
 * bodies are skipped so that pages streaming many large payloads cannot make
 * CardGuard consume unbounded time or memory. Digits typed before the budget
 * ran out are still tracked; only body reading is capped.
 */
const MAX_INSPECTION_BUDGET_BYTES = 1_048_576;

/** Content types whose payloads never carry card-like text worth decoding. */
const binaryTopLevelType = /^(?:image|audio|video|font)\//i;
const binaryApplicationType =
  /^application\/(?:octet-stream|zip|gzip|x-gzip|pdf|msword|vnd\.)/i;

let bytesInspected = 0;
const sharedTextEncoder = new TextEncoder();

function budgetRemaining(): boolean {
  return bytesInspected < MAX_INSPECTION_BUDGET_BYTES;
}

function accountInspectedBytes(text: string): void {
  bytesInspected += sharedTextEncoder.encode(text).byteLength;
}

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

function reportCandidatePayload(
  payload: string,
  destinationOrigin: string,
  channel: Channel,
): void {
  try {
    const candidates = extractCandidates(payload);
    const typedMatch = candidates.some((candidate) =>
      typedDigits.has(candidate),
    );
    const scriptAssignedMatch = candidates.some((candidate) =>
      scriptAssignedDigits.has(candidate),
    );
    const cardLike = candidates.some(looksLikeCardNumber);

    if (!typedMatch && !scriptAssignedMatch && !cardLike) {
      return;
    }

    const elapsedMs = lastActivity
      ? Math.max(0, Math.round(nativeNow() - lastActivity.at))
      : null;
    const report: OutboundReport = {
      destinationOrigin,
      channel,
      typedMatch,
      cardLike,
      scriptAssignedMatch,
      lastActivity: lastActivity?.type ?? null,
      elapsedMs,
    };

    try {
      nativeDispatchEvent.call(
        document,
        new NativeCustomEvent(reportEventName, {
          detail: report,
        }),
      );
    } catch {
      return;
    }
  } catch {
    return;
  }
}

/**
 * Inspects textual payloads within the per-payload and aggregate limits.
 * Oversized text is truncated to the inspection prefix; a truncated digit run
 * is shorter than a plausible card number, so truncation cannot fabricate a
 * match.
 */
function inspectText(
  value: string,
  destinationOrigin: string | null,
  channel: Channel,
): void {
  if (!destinationOrigin || !value || !budgetRemaining()) {
    return;
  }

  try {
    const inspected =
      value.length > MAX_INSPECTED_BYTES
        ? value.slice(0, MAX_INSPECTED_BYTES)
        : value;
    accountInspectedBytes(inspected);
    reportCandidatePayload(inspected, destinationOrigin, channel);
  } catch {
    return;
  }
}

/**
 * Reads a copy of the request body with a hard byte limit. The original
 * request is never consumed, modified, canceled, or slowed beyond reading a
 * small prefix from an already-created clone.
 */
function inspectRequestBody(
  request: Request,
  destinationOrigin: string,
  channel: Channel,
): void {
  try {
    if (!budgetRemaining() || request.body === null) {
      return;
    }
    if (isBinaryContentType(request.headers.get("content-type"))) {
      return;
    }
    void readBoundedText(request.clone().body ?? request.body)
      .then((text) => inspectText(text, destinationOrigin, channel))
      .catch(() => undefined);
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
        if (entry instanceof NativeBlob && entry.size > MAX_INSPECTED_BYTES) {
          continue;
        }
        inspectPayload(entry, destinationOrigin, channel);
      }
      return;
    }
    if (value instanceof NativeBlob) {
      if (value.size > MAX_INSPECTED_BYTES) {
        return;
      }
      void value
        .text()
        .then((text) => inspectText(text, destinationOrigin, channel))
        .catch(() => undefined);
      return;
    }
    if (value instanceof NativeArrayBuffer) {
      if (value.byteLength > MAX_INSPECTED_BYTES) {
        return;
      }
      inspectText(
        new NativeTextDecoder().decode(value),
        destinationOrigin,
        channel,
      );
      return;
    }
    if (NativeArrayBuffer.isView(value)) {
      if (value.byteLength > MAX_INSPECTED_BYTES) {
        return;
      }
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

function installTypedInputTracking(): void {
  addListener(
    document,
    "input",
    (event) => {
      if (!event.isTrusted || !(event.target instanceof NativeInputElement)) {
        return;
      }
      rememberTypedInput(event.target);
    },
    true,
  );

  addListener(
    document,
    "blur",
    (event) => {
      if (!event.isTrusted || !(event.target instanceof NativeInputElement)) {
        return;
      }
      const input = event.target;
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

  addListener(
    window,
    "pagehide",
    () => {
      recordActivity("pagehide");
      bytesInspected = 0;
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

try {
  nativeDispatchEvent.call(
    document,
    new NativeCustomEvent("cardguard-hook-ready", {
      detail: reportEventName,
    }),
  );
} catch {
  void 0;
}
