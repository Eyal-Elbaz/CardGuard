import {
  isCardFieldMetadata,
  isKnownProcessorOrigin,
  registrableDomain,
  scoreSignals,
  type Signal,
  type SignalScore,
} from "../core";

type SearchRoot = Document | ShadowRoot;
type FrameContext = "top-level" | "iframe";

export interface CardFieldRecord {
  frame: FrameContext;
  iframeOrigin: string | null;
  hidden: boolean;
  zeroSize: boolean;
  offscreen: boolean;
  overlaid: boolean;
  signals: Signal[];
}

export interface CardFieldSnapshot {
  fields: CardFieldRecord[];
  signals: Signal[];
  assessment: SignalScore;
}

const observedAttributes = [
  "autocomplete",
  "name",
  "id",
  "placeholder",
  "aria-label",
  "aria-hidden",
  "for",
  "inputmode",
  "maxlength",
  "type",
  "form",
  "hidden",
  "style",
  "class",
  "src",
  "action",
];

function collectRoots(
  root: SearchRoot,
  roots: SearchRoot[] = [],
): SearchRoot[] {
  roots.push(root);
  for (const element of root.querySelectorAll("*")) {
    if (element.shadowRoot) {
      collectRoots(element.shadowRoot, roots);
    }
  }
  return roots;
}

function isCardField(input: HTMLInputElement): boolean {
  const metadata = {
    autocomplete: input.getAttribute("autocomplete") ?? "",
    name: input.getAttribute("name") ?? "",
    id: input.getAttribute("id") ?? "",
    placeholder: input.getAttribute("placeholder") ?? "",
    ariaLabel: input.getAttribute("aria-label") ?? "",
    labels: Array.from(input.labels ?? []).map(
      (label) => label.textContent ?? "",
    ),
    inputMode: input.getAttribute("inputmode") ?? "",
    maxLength: input.getAttribute("maxlength") ?? "",
  };
  return isCardFieldMetadata(metadata);
}

function isHidden(input: HTMLInputElement): boolean {
  const view = input.ownerDocument.defaultView;
  let current: Element | null = input;

  while (current) {
    const style = view?.getComputedStyle(current);
    if (
      current.hasAttribute("hidden") ||
      current.getAttribute("aria-hidden") === "true" ||
      style?.display === "none" ||
      style?.visibility === "hidden" ||
      style?.visibility === "collapse" ||
      Number(style?.opacity) === 0
    ) {
      return true;
    }

    if (current.parentElement) {
      current = current.parentElement;
    } else {
      const root = current.getRootNode();
      current = root instanceof ShadowRoot ? root.host : null;
    }
  }

  return false;
}

function isOffscreen(rect: DOMRect, view: Window | null): boolean {
  if (rect.width <= 0 || rect.height <= 0) {
    return false;
  }

  return (
    rect.bottom <= 0 ||
    rect.right <= 0 ||
    rect.top >= (view?.innerHeight ?? 0) ||
    rect.left >= (view?.innerWidth ?? 0)
  );
}

function isCovered(input: HTMLInputElement, rect: DOMRect): boolean {
  if (rect.width <= 0 || rect.height <= 0) {
    return false;
  }

  const x = rect.left + rect.width / 2;
  const y = rect.top + rect.height / 2;
  const inputRoot = input.getRootNode();
  let root: SearchRoot =
    inputRoot instanceof ShadowRoot ? inputRoot : input.ownerDocument;
  let target: Element = input;

  while (true) {
    const hit = root.elementFromPoint(x, y);
    if (hit && hit !== target && !target.contains(hit)) {
      return true;
    }

    if (!(root instanceof ShadowRoot)) {
      return false;
    }

    target = root.host;
    const parentRoot = target.getRootNode();
    root = parentRoot instanceof ShadowRoot ? parentRoot : input.ownerDocument;
  }
}

function getIframeOrigin(iframe: HTMLIFrameElement): string | null {
  const source = iframe.getAttribute("src");
  if (!source) {
    return null;
  }

  try {
    return new URL(source, iframe.ownerDocument.location.href).origin;
  } catch {
    return null;
  }
}

function getFormSignals(input: HTMLInputElement): Signal[] {
  const form = input.form;
  if (!form) {
    return [];
  }

  const action = new URL(form.action, input.ownerDocument.location.href);
  const signals: Signal[] = [];

  if (action.protocol === "http:") {
    signals.push("insecure-form-action");
  }

  const pageDomain = registrableDomain(input.ownerDocument.location.hostname);
  const actionDomain = registrableDomain(action.hostname);
  if (pageDomain && actionDomain && pageDomain !== actionDomain) {
    signals.push("cross-origin-form-action");
  }

  return signals;
}

function analyzeField(
  input: HTMLInputElement,
  topLevel: boolean,
  hasProcessorIframe: boolean,
): CardFieldRecord {
  const rect = input.getBoundingClientRect();
  const hidden = isHidden(input);
  const zeroSize = rect.width <= 0 || rect.height <= 0;
  const offscreen = isOffscreen(rect, input.ownerDocument.defaultView);
  const overlaid = isCovered(input, rect);
  const signals: Signal[] = [];

  if (topLevel && !hasProcessorIframe) {
    signals.push("top-level-card-field");
  } else if (!topLevel && !isKnownProcessorOrigin(location.origin)) {
    signals.push("untrusted-iframe-origin");
  }

  if (hidden || zeroSize || offscreen) {
    signals.push("hidden-card-field");
  }
  if (overlaid) {
    signals.push("overlaid-card-field");
  }
  signals.push(...getFormSignals(input));

  return {
    frame: topLevel ? "top-level" : "iframe",
    iframeOrigin: topLevel ? null : location.origin,
    hidden,
    zeroSize,
    offscreen,
    overlaid,
    signals,
  };
}

function scanDocument(): CardFieldSnapshot {
  const roots = collectRoots(document);
  const topLevel = window === window.top;
  const hasProcessorIframe =
    topLevel &&
    roots
      .flatMap((root) => Array.from(root.querySelectorAll("iframe")))
      .some((iframe) => {
        const origin = getIframeOrigin(iframe);
        return origin !== null && isKnownProcessorOrigin(origin);
      });
  const fields = roots
    .flatMap((root) => Array.from(root.querySelectorAll("input")))
    .filter(isCardField)
    .map((input) => analyzeField(input, topLevel, hasProcessorIframe));
  const signals = [...new Set(fields.flatMap((field) => field.signals))];

  return {
    fields,
    signals,
    assessment: scoreSignals(signals),
  };
}

export function observeCardFields(
  onSnapshot: (snapshot: CardFieldSnapshot) => void,
  debounceMs = 80,
): () => void {
  const observers: MutationObserver[] = [];
  const observedRoots = new WeakSet<SearchRoot>();
  let timeout: number | undefined;
  let stopped = false;

  const scan = (): void => {
    if (stopped) {
      return;
    }

    const roots = collectRoots(document);
    for (const root of roots) {
      if (observedRoots.has(root)) {
        continue;
      }

      const observer = new MutationObserver(scheduleScan);
      observer.observe(root, {
        attributes: true,
        attributeFilter: observedAttributes,
        characterData: true,
        childList: true,
        subtree: true,
      });
      observers.push(observer);
      observedRoots.add(root);
    }

    onSnapshot(scanDocument());
  };

  function scheduleScan(): void {
    if (timeout !== undefined) {
      clearTimeout(timeout);
    }
    timeout = window.setTimeout(scan, debounceMs);
  }

  scan();

  return () => {
    stopped = true;
    if (timeout !== undefined) {
      clearTimeout(timeout);
    }
    for (const observer of observers) {
      observer.disconnect();
    }
  };
}
