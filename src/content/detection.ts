import {
  isKnownProcessorOrigin,
  isKnownDomain,
  isPopularDomain,
  assessOverlay,
  getPageReputationSignals,
  registrableDomain,
  scoreSignals,
  type OverlaySample,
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

/** Tag name of CardGuard's own inline badge; never counts as an overlay. */
const badgeHostName = "cardguard-inline-badge";

/** How long an overlay must persist before the signal fires. */
const OVERLAY_CONFIRM_DELAY_MS = 250;

type OverlayPersistence = "clear" | "pending" | "confirmed";
const overlayStates = new WeakMap<HTMLInputElement, OverlayPersistence>();
let requestRescan: (() => void) | null = null;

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

/**
 * Off-screen check in DOCUMENT coordinates (rect + scroll offsets), so a
 * legitimate below-the-fold checkout (e.g. a form at margin-top:120vh) is
 * not flagged — it is perfectly reachable by scrolling. Only fields at
 * negative document coordinates or so far out that scrolling cannot reach
 * them (beyond practical document extents) count as off-screen.
 */
function isOffscreen(
  input: HTMLInputElement,
  rect: DOMRect,
  view: Window | null,
): boolean {
  if (rect.width <= 0 || rect.height <= 0) {
    return false;
  }
  const doc = input.ownerDocument;
  const scrollX = view?.scrollX ?? doc.documentElement.scrollLeft ?? 0;
  const scrollY = view?.scrollY ?? doc.documentElement.scrollTop ?? 0;
  const docX = rect.left + scrollX;
  const docY = rect.top + scrollY;
  const docRight = docX + rect.width;
  const docBottom = docY + rect.height;

  // Negative document coordinates: unreachable by scrolling.
  if (docX < 0 || docY < 0 || docRight <= 0 || docBottom <= 0) {
    return true;
  }

  // Beyond any plausible document extent: also unreachable. Use generous
  // bounds (100k px) so long legitimate pages are never flagged.
  const generousExtent = 100_000;
  return docX > generousExtent || docY > generousExtent;
}

function parseBackgroundAlpha(value: string): number | null {
  const match = /rgba?\(([^)]+)\)/i.exec(value);
  if (!match) {
    return null;
  }
  const components = (match[1] ?? "").split(/[\s,/]+/).filter(Boolean);
  if (components.length < 3) {
    return null;
  }
  const alpha = components[3];
  if (alpha === undefined) {
    return 1;
  }
  const parsed = Number.parseFloat(alpha);
  return Number.isFinite(parsed) ? parsed : null;
}

const paintedTags = /^(?:IMG|VIDEO|CANVAS|IFRAME|EMBED|OBJECT|PICTURE|BUTTON|SELECT|TEXTAREA|MAP)$/;

/**
 * True when an element paints pixels over the point. Fully transparent
 * elements are see-through decorators, not visual covers.
 */
function isPainted(element: Element, view: Window | null): boolean {
  if (paintedTags.test(element.tagName)) {
    return true;
  }
  const style = view?.getComputedStyle(element);
  if (!style) {
    return false;
  }
  const alpha = parseBackgroundAlpha(style.backgroundColor);
  if (alpha === null) {
    // Unparseable color functions are treated conservatively as painted.
    return style.backgroundColor !== "rgba(0, 0, 0, 0)";
  }
  if (alpha > 0) {
    return true;
  }
  return style.backgroundImage !== "none";
}

function isAssociatedWithField(
  hit: Element,
  input: HTMLInputElement,
): boolean {
  if (hit === input || input.contains(hit) || hit.contains(input)) {
    return true;
  }
  if (hit.tagName.toLowerCase() === badgeHostName) {
    return true;
  }
  if (hit instanceof HTMLLabelElement && (input.labels ?? []).length > 0) {
    for (const label of input.labels ?? []) {
      if (label === hit || label.contains(hit)) {
        return true;
      }
    }
  }
  const closestLabel = hit.closest("label");
  if (closestLabel) {
    for (const label of input.labels ?? []) {
      if (label === closestLabel) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Hit-tests five points across the field (center and edge midpoints),
 * walking up through open shadow roots. Elements unrelated to the field that
 * occupy a point count as covers; CardGuard's own badge, associated labels,
 * and ancestors never do.
 */
function collectOverlaySamples(
  input: HTMLInputElement,
  rect: DOMRect,
  view: Window | null,
): OverlaySample[] {
  if (rect.width <= 0 || rect.height <= 0) {
    return [];
  }

  const fractions: [number, number][] = [
    [0.5, 0.5],
    [0.25, 0.5],
    [0.75, 0.5],
    [0.5, 0.25],
    [0.5, 0.75],
  ];
  const samples: OverlaySample[] = [];
  const inputRoot = input.getRootNode();

  for (const [fx, fy] of fractions) {
    const x = rect.left + rect.width * fx;
    const y = rect.top + rect.height * fy;
    let root: SearchRoot =
      inputRoot instanceof ShadowRoot ? inputRoot : input.ownerDocument;
    let target: Element = input;
    let sample: OverlaySample = {
      covered: false,
      painted: false,
      associated: false,
    };

    while (true) {
      const hit = root.elementFromPoint(x, y);
      if (hit) {
        if (hit !== target && !target.contains(hit)) {
          const associated = isAssociatedWithField(hit, input);
          sample = {
            covered: true,
            painted: associated ? false : isPainted(hit, view),
            associated,
          };
          break;
        }
      }

      if (!(root instanceof ShadowRoot)) {
        break;
      }
      target = root.host;
      const parentRoot = target.getRootNode();
      root = parentRoot instanceof ShadowRoot ? parentRoot : input.ownerDocument;
    }

    samples.push(sample);
  }

  return samples;
}

function scheduleOverlayConfirmation(input: HTMLInputElement): void {
  window.setTimeout(() => {
    const rect = input.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0 || !input.isConnected) {
      overlayStates.set(input, "clear");
      return;
    }
    const trusted = isKnownDomain(
      registrableDomain(input.ownerDocument.location.hostname) ?? "",
    );
    const decision = assessOverlay(
      collectOverlaySamples(input, rect, input.ownerDocument.defaultView),
      trusted,
    );
    if (decision.overlaid) {
      overlayStates.set(input, "confirmed");
      requestRescan?.();
    } else {
      overlayStates.set(input, "clear");
    }
  }, OVERLAY_CONFIRM_DELAY_MS);
}

/**
 * Returns the overlay persistence state, applying the confirm rule: an
 * overlay must survive a recheck after a short delay before the signal
 * fires, so transient decorations (dropdowns, toasts, CardGuard's own
 * badge) never produce warnings.
 */
function updateOverlayState(
  input: HTMLInputElement,
  overlaidNow: boolean,
): boolean {
  const current = overlayStates.get(input) ?? "clear";
  if (!overlaidNow) {
    overlayStates.set(input, "clear");
    return false;
  }
  if (current === "confirmed") {
    return true;
  }
  if (current === "pending") {
    return false;
  }
  overlayStates.set(input, "pending");
  scheduleOverlayConfirmation(input);
  return false;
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

function getPageSignals(trustedDomain: boolean): Signal[] {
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

  const signals = getPageReputationSignals(
    registrableDomain(location.hostname) ?? location.hostname,
    {
      title: document.title.slice(0, 200),
      logoAlts,
      hasSupportLinks,
      hasUrgencyText: urgencyPattern.test(textParts.join(" ")),
    },
  );

  // App-style checkouts on well-known services legitimately lack footer
  // support links and run promotions; those heuristics are noise there.
  if (trustedDomain) {
    return signals.filter(
      (signal) => signal !== "missing-support-links" && signal !== "urgency-text",
    );
  }
  return signals;
}

export function getPageReputationSignalsForCurrentDocument(): Signal[] {
  return getPageSignals(
    isLowContextDomain(registrableDomain(location.hostname) ?? ""),
  );
}

function analyzeField(
  input: HTMLInputElement,
  topLevel: boolean,
  formHasProcessorIframe: boolean,
  trustedDomain: boolean,
): CardFieldRecord {
  const rect = input.getBoundingClientRect();
  const hidden = isHidden(input);
  const zeroSize = rect.width <= 0 || rect.height <= 0;
  const offscreen = isOffscreen(input, rect, input.ownerDocument.defaultView);
  const decision = assessOverlay(
    collectOverlaySamples(input, rect, input.ownerDocument.defaultView),
    trustedDomain,
  );
  const overlaid = updateOverlayState(input, decision.overlaid);
  const signals: Signal[] = [];

  // On known/popular service domains the bare "card field in top-level
  // page" contextual signal has weight 0 (expected first-party checkout);
  // hidden/overlaid/form signals below still apply.
  if (topLevel && !formHasProcessorIframe && !trustedDomain) {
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

function isLowContextDomain(domain: string): boolean {
  return isKnownDomain(domain) || isPopularDomain(domain);
}

function scanDocument(roots: readonly SearchRoot[]): CardFieldSnapshot {
  const topLevel = window === window.top;
  const trustedDomain = isLowContextDomain(
    registrableDomain(location.hostname) ?? "",
  );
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
        trustedDomain,
      ),
    );
  }

  const signals = [...new Set(fields.flatMap((field) => field.signals))];
  if (fields.length > 0 && topLevel) {
    signals.push(...getPageSignals(trustedDomain));
  }
  const uniqueSignals = [...new Set(signals)];

  return {
    fields,
    signals: uniqueSignals,
    hasCardField: fields.length > 0,
    assessment: scoreSignals(uniqueSignals),
  };
}

/** Hard cap on debounce delay: continuous mutations must not starve scans. */
export const SCAN_MAX_WAIT_MS = 500;

export function observeCardFields(
  onSnapshot: (snapshot: CardFieldSnapshot) => void,
  debounceMs = 80,
): () => void {
  const observers: MutationObserver[] = [];
  const observedRoots = new WeakSet<SearchRoot>();
  let roots: SearchRoot[] = [];
  let rootsDirty = true;
  let timeout: number | undefined;
  let firstScheduledAt: number | null = null;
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
    const now = performance.now();
    if (firstScheduledAt === null) {
      firstScheduledAt = now;
    }
    if (timeout !== undefined) {
      clearTimeout(timeout);
    }
    const elapsed = now - firstScheduledAt;
    const delay = elapsed >= SCAN_MAX_WAIT_MS ? 0 : debounceMs;
    timeout = window.setTimeout(() => {
      firstScheduledAt = null;
      scan();
    }, delay);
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

  requestRescan = scheduleScan;
  scan();

  return () => {
    stopped = true;
    requestRescan = null;
    if (timeout !== undefined) {
      clearTimeout(timeout);
    }
    rootObserver.disconnect();
    for (const observer of observers) {
      observer.disconnect();
    }
  };
}
