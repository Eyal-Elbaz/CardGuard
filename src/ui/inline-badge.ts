import type { Signal, SignalScore } from "../core";

export interface InlineBadgeController {
  showNear(input: HTMLInputElement): void;
  update(assessment: SignalScore): void;
  hide(): void;
  containsEvent(event: Event): boolean;
  destroy(): void;
}

const reasonLabels: Record<Signal, string> = {
  "top-level-card-field": "Card details are collected directly on this page.",
  "untrusted-iframe-origin": "Card details are in an untrusted iframe.",
  "cross-origin-form-action": "The form submits to a different site.",
  "insecure-form-action": "The form submits over an insecure connection.",
  "hidden-card-field": "A card field is hidden or outside the visible page.",
  "overlaid-card-field": "Another element covers a card field.",
  "cross-origin-card-payload": "Card-like data is sent to another site.",
  "same-domain-card-payload":
    "Card-like data is sent to a same-domain endpoint (possibly a compromised first-party checkout).",
  "typed-card-egress": "Typed card data appears to leave this page.",
  "domain-age-under-30-days":
    "This domain appears to be less than 30 days old.",
  "domain-age-under-90-days":
    "This domain appears to be less than 90 days old.",
  "lookalike-domain": "This domain resembles a known brand.",
  "brand-domain-mismatch":
    "A brand name on this page does not match its domain.",
  "blocklisted-domain": "This domain appears on a local threat list.",
  "safe-browsing-match": "A threat lookup reported this domain as unsafe.",
  "denylisted-domain": "This domain is on your denylist.",
  "dns-anomaly":
    "This domain resolves to an unusual (private/local) address; it may be spoofed.",
  "ml-risk":
    "On-device ML analysis of this checkout session flagged elevated risk.",
  "missing-support-links": "No contact, refund, or terms link was found.",
  "urgency-text": "The page uses urgent or countdown-style wording.",
};

function levelText(level: SignalScore["level"]): string {
  if (level === "danger") {
    return "High risk";
  }
  if (level === "warn") {
    return "Caution";
  }
  return "No warning signs";
}

export function createInlineBadge(
  assessment: SignalScore,
): InlineBadgeController {
  const host = document.createElement("cardguard-inline-badge");
  const shadow = host.attachShadow({ mode: "closed" });
  let currentAssessment = assessment;
  let anchor: HTMLInputElement | null = null;
  let isExpanded = false;

  // `hidden` cannot be used because the :host rule sets display: block;
  // visibility is controlled explicitly on the style.
  const setHostVisible = (visible: boolean): void => {
    host.style.display = visible ? "block" : "none";
  };
  setHostVisible(false);

  const render = (): void => {
    shadow.replaceChildren();
    const style = document.createElement("style");
    style.textContent = `
      :host {
        all: initial;
        color: #17212b;
        display: block;
        font: 13.5px/1.45 system-ui, -apple-system, sans-serif;
        max-width: 300px;
        /* The host overlay must never block page interaction; only the
           visible card itself receives pointer events. */
        pointer-events: none;
        position: fixed;
        z-index: 2147483647;
      }
      .cardguard {
        background: #fff;
        border: 1px solid #cbd5e1;
        border-left: 5px solid var(--accent);
        border-radius: 8px;
        box-shadow: 0 6px 20px #0f172a26;
        padding: 10px 12px;
        pointer-events: auto;
      }
      .level {
        align-items: center;
        display: flex;
        font-weight: 700;
        gap: 7px;
      }
      .dot {
        background: var(--accent);
        border-radius: 999px;
        display: inline-block;
        flex-shrink: 0;
        height: 8px;
        width: 8px;
      }
      details {
        margin-top: 5px;
      }
      summary {
        border-radius: 4px;
        color: #0f5cc0;
        cursor: pointer;
        font-size: 13px;
        font-weight: 600;
        padding: 2px 0;
      }
      summary:focus-visible {
        outline: 2px solid #0f5cc0;
        outline-offset: 2px;
      }
      ul {
        color: #334155;
        font-size: 13px;
        margin: 6px 0 0;
        padding-left: 18px;
      }
      li + li {
        margin-top: 4px;
      }
      .danger { --accent: #bd2525; }
      .warn { --accent: #ad7000; }
      .ok { --accent: #237a43; }
    `;
    const container = document.createElement("section");
    container.className = `cardguard ${currentAssessment.level}`;
    container.setAttribute("role", "status");
    const level = document.createElement("div");
    level.className = "level";
    const dot = document.createElement("span");
    dot.className = "dot";
    dot.setAttribute("aria-hidden", "true");
    const levelLabel = document.createElement("span");
    levelLabel.textContent = `CardGuard: ${levelText(currentAssessment.level)}`;
    level.append(dot, levelLabel);
    const details = document.createElement("details");
    details.open = isExpanded;
    details.addEventListener("toggle", () => {
      isExpanded = details.open;
    });
    const summary = document.createElement("summary");
    summary.textContent = "Why?";
    const list = document.createElement("ul");
    for (const reason of currentAssessment.reasons) {
      const item = document.createElement("li");
      item.textContent = reasonLabels[reason];
      list.append(item);
    }
    if (currentAssessment.reasons.length === 0) {
      const item = document.createElement("li");
      item.textContent = "No warning signals have been reported.";
      list.append(item);
    }
    details.append(summary, list);
    container.append(level, details);
    shadow.append(style, container);
  };

  const position = (): void => {
    if (!anchor?.isConnected) {
      setHostVisible(false);
      return;
    }
    const rect = anchor.getBoundingClientRect();
    const maxLeft = Math.max(8, window.innerWidth - 300);
    host.style.left = `${Math.max(8, Math.min(rect.left, maxLeft))}px`;
    const below = rect.bottom + 8;
    host.style.top =
      below + 100 <= window.innerHeight
        ? `${below}px`
        : `${Math.max(8, rect.top - 100)}px`;
  };

  render();
  document.documentElement.append(host);
  window.addEventListener("resize", position, true);
  window.addEventListener("scroll", position, true);

  return {
    showNear(input) {
      anchor = input;
      setHostVisible(true);
      position();
    },
    update(nextAssessment) {
      currentAssessment = nextAssessment;
      render();
      position();
    },
    hide() {
      setHostVisible(false);
      anchor = null;
    },
    containsEvent(event) {
      return event.composedPath().includes(host);
    },
    destroy() {
      window.removeEventListener("resize", position, true);
      window.removeEventListener("scroll", position, true);
      host.remove();
    },
  };
}
