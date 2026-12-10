import {
  isCardFieldMetadata,
  isKnownProcessorOrigin,
  getPageReputationSignals,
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
  hasCardField: boolean;
  assessment: SignalScore;
  scanDurationMs?: number;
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
const cardFieldHint =
  /card|cc|cvv|cvc|csc|security|expir|valid|כרטיס|אשראי|תוקף|אבטחה|tarjeta|cr[eé]dito|d[eé]bito|vencimiento|caducidad|seguridad|carte|bancaire|cr[eé]dit|d[eé]bit|cryptogramme|expiration|[eé]ch[eé]ance|karte|kredit|debit|sicherheitscode|pr[uü]f|ablaufdatum|g[uü]ltig/i;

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

export function isCardField(
  input: HTMLInputElement,
  hasLabelElements = true,
): boolean {
  const autocomplete = input.getAttribute("autocomplete") ?? "";
  const name = input.getAttribute("name") ?? "";
  const id = input.getAttribute("id") ?? "";
  const placeholder = input.getAttribute("placeholder") ?? "";
  const ariaLabel = input.getAttribute("aria-label") ?? "";
  const inputMode = input.getAttribute("inputmode") ?? "";
  const maxLength = input.getAttribute("maxlength") ?? "";
  const attributeText = `${name} ${id} ${placeholder} ${ariaLabel}`;
  const length = Number.parseInt(maxLength, 10);
  const likelyByAttributes =
    autocomplete.length > 0 ||
    cardFieldHint.test(attributeText) ||
    (length >= 13 && length <= 19) ||
    (["numeric", "decimal", "tel"].includes(inputMode.toLowerCase()) &&
      (length === 3 || length === 4));
  const labels = hasLabelElements ? input.labels : null;
  if (!likelyByAttributes && (labels?.length ?? 0) === 0) {
    return false;
  }

  const metadata = {
    autocomplete,
    name,
    id,
    placeholder,
    ariaLabel,
    inputMode,
    maxLength,
    labels: labels
      ? Array.from(labels, (label) => label.textContent ?? "")
      : [],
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

function getPageSignals(): Signal[] {
  const supportLinkPattern =
    /contact|support|refund|return|terms|privacy|help|contacto|devoluci[oó]n|condiciones|confidentialit[eé]|retour|kontakt|r[uü]ckerstattung|bedingungen|תנאים|החזר|צור קשר/i;
  const urgencyPattern =
    /act now|limited time|expires? soon|last chance|urgent|immediately|hurry|\b\d{1,2}:\d{2}(?::\d{2})?\b|\b\d+\s*(?:minutes?|hours?|days?)\s*(?:left|remaining)\b|oferta por tiempo|última oportunidad|offre limitée|jetzt handeln|sofort|מוגבל|דחוף/i;
  const anchors = Array.from(document.querySelectorAll("a"));
  const hasSupportLinks = anchors.some((anchor) =>
    supportLinkPattern.test(
      `${anchor.textContent ?? ""} ${anchor.getAttribute("aria-label") ?? ""} ${anchor.getAttribute("href") ?? ""}`,
    ),
  );
  const textParts: string[] = [];
  let textLength = 0;
  const body = document.body;
  if (body) {
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode();
    while (node && textLength < 8_000) {
      const parent = node.parentElement;
      if (
        parent &&
        !parent.closest(
          "input, textarea, select, option, script, style, [contenteditable]",
        )
      ) {
        const text = (node.textContent ?? "").slice(0, 8_000 - textLength);
        textParts.push(text);
        textLength += text.length;
      }
      node = walker.nextNode();
    }
  }
  const logoAlts = Array.from(document.querySelectorAll("img[alt]"))
    .slice(0, 32)
    .map((image) => image.getAttribute("alt")?.slice(0, 120) ?? "");

  return getPageReputationSignals(
    registrableDomain(location.hostname) ?? location.hostname,
    {
      title: document.title.slice(0, 200),
      logoAlts,
      hasSupportLinks,
      hasUrgencyText: urgencyPattern.test(textParts.join(" ")),
    },
  );
}

export function getPageReputationSignalsForCurrentDocument(): Signal[] {
  return getPageSignals();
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

function scanDocument(roots: readonly SearchRoot[]): CardFieldSnapshot {
  const topLevel = window === window.top;
  const hasProcessorIframe =
    topLevel &&
    roots
      .flatMap((root) => Array.from(root.querySelectorAll("iframe")))
      .some((iframe) => {
        const origin = getIframeOrigin(iframe);
        return origin !== null && isKnownProcessorOrigin(origin);
      });
  const inputs = roots.flatMap((root) =>
    Array.from(root.querySelectorAll("input")),
  );
  const hasLabelElements = roots.some((root) => root.querySelector("label"));
  const matchingInputs = inputs.filter((input) =>
    isCardField(input, hasLabelElements),
  );
  const fields = matchingInputs.map((input) =>
    analyzeField(input, topLevel, hasProcessorIframe),
  );
  const signals = [...new Set(fields.flatMap((field) => field.signals))];
  if (fields.length > 0 && topLevel) {
    signals.push(...getPageSignals());
  }
  const uniqueSignals = [...new Set(signals)];

  return {
    fields,
    signals: uniqueSignals,
    hasCardField: fields.length > 0,
    assessment: scoreSignals(uniqueSignals),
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

    const scanStartedAt = performance.now();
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

    onSnapshot({
      ...scanDocument(roots),
      scanDurationMs: performance.now() - scanStartedAt,
    });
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
