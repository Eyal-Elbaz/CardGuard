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
  host.hidden = true;
  const shadow = host.attachShadow({ mode: "closed" });
  let currentAssessment = assessment;
  let anchor: HTMLInputElement | null = null;

  const render = (): void => {
    shadow.replaceChildren();
    const style = document.createElement("style");
    style.textContent = `
      :host {
        all: initial;
        color: #17212b;
        display: block;
        font: 14px/1.4 system-ui, sans-serif;
        max-width: 290px;
        pointer-events: auto;
        position: fixed;
        z-index: 2147483647;
      }
      .cardguard {
        background: #fff;
        border: 1px solid #53616d;
        border-left: 5px solid var(--accent);
        border-radius: 6px;
        box-shadow: 0 3px 14px #0004;
        padding: 9px 12px;
      }
      .level { font-weight: 700; }
      details { margin-top: 4px; }
      summary { cursor: pointer; font-weight: 600; }
      ul { margin: 6px 0 0; padding-left: 20px; }
      li + li { margin-top: 3px; }
      .danger { --accent: #bd2525; }
      .warn { --accent: #ad7000; }
      .ok { --accent: #237a43; }
    `;
    const container = document.createElement("section");
    container.className = `cardguard ${currentAssessment.level}`;
    container.setAttribute("role", "status");
    const level = document.createElement("div");
    level.className = "level";
    level.textContent = `CardGuard: ${levelText(currentAssessment.level)}`;
    const details = document.createElement("details");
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
      host.hidden = true;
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
      host.hidden = false;
      position();
    },
    update(nextAssessment) {
      currentAssessment = nextAssessment;
      render();
      position();
    },
    hide() {
      host.hidden = true;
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
