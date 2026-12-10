import type { RiskAssessment } from "../core/scoring";

export function createInlineBadge(assessment: RiskAssessment): HTMLSpanElement {
  const badge = document.createElement("span");
  badge.textContent =
    assessment.level === "high"
      ? "CardGuard: suspicious payment form"
      : "CardGuard: review this payment form";
  badge.setAttribute("role", "status");
  badge.dataset.riskLevel = assessment.level;
  return badge;
}
