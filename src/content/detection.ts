import {
  isKnownProcessorOrigin,
  getPageReputationSignals,
  registrableDomain,
  scoreSignals,
  type Signal,
  type SignalScore,
} from "../core";
import {
  cardFieldMetadataFromElement,
  hasStrongCardMetadata,
  hasWeakCardMetadata,
} from "../shared/card-input";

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

function getFormOf(input: HTMLInputElement): HTMLFormElement | null {
  return input.form;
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
  const form = getFormOf(input);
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
  formHasProcessorIframe: boolean,
): CardFieldRecord {
  const rect = input.getBoundingClientRect();
  const hidden = isHidden(input);
  const zeroSize = rect.width <= 0 || rect.height <= 0;
  const offscreen = isOffscreen(rect, input.ownerDocument.defaultView);
  const overlaid = isCovered(input, rect);
  const signals: Signal[] = [];

  if (topLevel && !formHasProcessorIframe) {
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

/**
 * A known processor frame only reassures the fields of the form it is embedded
 * in. An unrelated form or a standalone card field on the same page keeps its
 * top-level-card-field signal.
 */
function collectProcessorForms(
  roots: readonly SearchRoot[],
): WeakSet<HTMLFormElement> {
  const processorForms = new WeakSet<HTMLFormElement>();
  if (window !== window.top) {
    return processorForms;
  }

  for (const root of roots) {
    for (const iframe of root.querySelectorAll("iframe")) {
      const origin = getIframeOrigin(iframe);
      if (origin === null || !isKnownProcessorOrigin(origin)) {
        continue;
      }
      const form = iframe.closest("form");
      if (form) {
        processorForms.add(form);
      }
    }
  }
  return processorForms;
}

type GroupKey = HTMLFormElement | SearchRoot;

function groupKeyOf(input: HTMLInputElement): GroupKey {
  return input.form ?? (input.getRootNode() as SearchRoot);
}

/**
 * Cheap pre-filter so the full metadata classification (which normalizes text
 * and runs the multilingual terms expression) only runs on plausible
 * candidates, keeping scans bounded on large pages.
 */
function isPossibleCardInput(
  input: HTMLInputElement,
  hasLabels: boolean,
): boolean {
  const autocomplete = input.getAttribute("autocomplete") ?? "";
  if (autocomplete.length > 0) {
    return true;
  }
  const attributeText = `${input.getAttribute("name") ?? ""} ${input.getAttribute("id") ?? ""} ${input.getAttribute("placeholder") ?? ""} ${input.getAttribute("aria-label") ?? ""}`;
  if (cardFieldHint.test(attributeText)) {
    return true;
  }
  if (hasLabels) {
    for (const label of input.labels ?? []) {
      if (cardFieldHint.test(label.textContent ?? "")) {
        return true;
      }
    }
  }
  const maxLength = Number.parseInt(input.getAttribute("maxlength") ?? "", 10);
  if (maxLength >= 13 && maxLength <= 19) {
    return true;
  }
  const inputMode = (input.getAttribute("inputmode") ?? "").toLowerCase();
  return (
    ["numeric", "decimal", "tel"].includes(inputMode) &&
    (maxLength === 3 || maxLength === 4)
  );
}

function scanDocument(roots: readonly SearchRoot[]): CardFieldSnapshot {
  const topLevel = window === window.top;
  const processorForms = collectProcessorForms(roots);
  const hasLabels = roots.some((root) => root.querySelector("label"));
  const inputs = roots
    .flatMap((root) => Array.from(root.querySelectorAll("input")))
    .filter((input) => isPossibleCardInput(input, hasLabels));
  const metadataByInput = new Map<
    HTMLInputElement,
    ReturnType<typeof cardFieldMetadataFromElement>
  >();
  for (const input of inputs) {
    metadataByInput.set(input, cardFieldMetadataFromElement(input));
  }

  // Fields with only weak numeric evidence (bare maxlength patterns) count as
  // card fields only when their form or root also holds a strongly identified
  // card field. This keeps OTP, PIN, and phone fields out of the results.
  const strongContexts = new Set<GroupKey>();
  for (const [input, metadata] of metadataByInput) {
    if (hasStrongCardMetadata(metadata)) {
      strongContexts.add(groupKeyOf(input));
    }
  }

  const fields: CardFieldRecord[] = [];
  for (const [input, metadata] of metadataByInput) {
    const strong = hasStrongCardMetadata(metadata);
    if (!strong && !hasWeakCardMetadata(metadata)) {
      continue;
    }
    if (!strong && !strongContexts.has(groupKeyOf(input))) {
      continue;
    }
    const form = input.form;
    fields.push(
      analyzeField(
        input,
        topLevel,
        form !== null && processorForms.has(form),
      ),
    );
  }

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
  let roots: SearchRoot[] = [];
  let rootsDirty = true;
  let timeout: number | undefined;
  let stopped = false;

  const scan = (): void => {
    if (stopped) {
      return;
    }

    const scanStartedAt = performance.now();
    if (rootsDirty) {
      roots = collectRoots(document);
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
      rootsDirty = false;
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

  function scheduleScanOnMutations(
    mutations: readonly MutationRecord[],
  ): void {
    if (
      mutations.some(
        (mutation) =>
          mutation.type === "childList" &&
          (mutation.addedNodes.length > 0 || mutation.removedNodes.length > 0),
      )
    ) {
      rootsDirty = true;
    }
    scheduleScan();
  }

  const rootObserver = new MutationObserver(scheduleScanOnMutations);
  rootObserver.observe(document, {
    attributes: true,
    attributeFilter: observedAttributes,
    characterData: true,
    childList: true,
    subtree: true,
  });

  scan();

  return () => {
    stopped = true;
    if (timeout !== undefined) {
      clearTimeout(timeout);
    }
    rootObserver.disconnect();
    for (const observer of observers) {
      observer.disconnect();
    }
  };
}
