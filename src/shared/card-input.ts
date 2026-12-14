import {
  hasStrongCardMetadata,
  hasWeakCardMetadata,
  isCardFieldMetadata,
  type CardFieldMetadata,
} from "../core/card-field";

export function cardFieldMetadataFromElement(
  input: HTMLInputElement,
): CardFieldMetadata {
  return {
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
}

function metadataText(input: HTMLInputElement): string {
  const metadata = cardFieldMetadataFromElement(input);
  return `${metadata.autocomplete} ${metadata.name} ${metadata.id} ${metadata.placeholder} ${metadata.ariaLabel} ${metadata.labels.join(" ")}`;
}

function collectAssociatedInputs(input: HTMLInputElement): HTMLInputElement[] {
  const form = input.form;
  if (form) {
    return Array.from(form.querySelectorAll("input"));
  }

  const root = input.getRootNode();
  if (root instanceof Document || root instanceof ShadowRoot) {
    return Array.from(root.querySelectorAll("input"));
  }
  return [];
}

/**
 * Length-only numeric evidence (a bare maxlength 13-19 or a short numeric
 * field) is also consistent with OTP, PIN, and phone inputs, so it only
 * classifies as a card field when another field in the same form context has
 * strong card metadata.
 */
export function hasStrongCardContext(input: HTMLInputElement): boolean {
  return collectAssociatedInputs(input).some(
    (sibling) =>
      sibling !== input &&
      hasStrongCardMetadata(cardFieldMetadataFromElement(sibling)),
  );
}

function isCandidateField(input: HTMLInputElement): boolean {
  const metadata = cardFieldMetadataFromElement(input);
  const maxLength = Number.parseInt(metadata.maxLength, 10);
  return (
    metadataText(input).trim().length > 0 ||
    (maxLength >= 3 && maxLength <= 19)
  );
}

/**
 * Classifies an element as a card-entry field using autocomplete and label
 * evidence, plus numeric length patterns when the surrounding form context
 * supports them.
 */
export function isCardFieldElement(input: HTMLInputElement): boolean {
  if (!isCandidateField(input)) {
    return false;
  }
  return isCardFieldMetadata(
    cardFieldMetadataFromElement(input),
    hasStrongCardContext(input),
  );
}

export { hasStrongCardMetadata, hasWeakCardMetadata };
