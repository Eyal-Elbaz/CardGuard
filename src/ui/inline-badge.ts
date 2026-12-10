import type { SignalScore } from "../core/scoring";

export function createInlineBadge(assessment: SignalScore): HTMLSpanElement {
  const badge = document.createElement("span");
  badge.textContent =
    assessment.level === "danger"
      ? "CardGuard: suspicious payment form"
      : assessment.level === "warn"
        ? "CardGuard: review this payment form"
        : "CardGuard: no warning signs detected";
  badge.setAttribute("role", "status");
  badge.dataset.riskLevel = assessment.level;
  return badge;
}
