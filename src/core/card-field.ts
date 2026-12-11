export interface CardFieldMetadata {
  autocomplete: string;
  name: string;
  id: string;
  placeholder: string;
  ariaLabel: string;
  labels: string[];
  inputMode: string;
  maxLength: string;
}

const cardFieldTerms =
  /\b(?:cc\s*(?:number|num|no|csc|cvv|cvc|exp(?:iration|iry)?)|card\s*(?:number|no|holder)?|credit\s*card|debit\s*card|credit|debit|cvv|cvc|csc|security\s*(?:code|number)|expir(?:y|ation)|valid\s*(?:thru|through))\b|כרטיס|אשראי|תוקף|קוד\s*אבטחה|tarjeta|cr[eé]dito|d[eé]bito|vencimiento|caducidad|c[oó]digo\s*(?:de\s*)?seguridad|carte|bancaire|cr[eé]dit|d[eé]bit|cryptogramme|expiration|[eé]ch[eé]ance|karten?(?:nummer)?|kredit|debit|sicherheitscode|pr[uü]f(?:ziffer|nummer)|ablaufdatum|g[uü]ltig/iu;
const cardAutocomplete = /^(?:cc-number|cc-csc|cc-exp(?:-[a-z]+)?)$/i;

function normalizeText(value: string): string {
  return value.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ");
}

function hasCardAutocomplete(field: CardFieldMetadata): boolean {
  return field.autocomplete
    .split(/\s+/)
    .some((token) => cardAutocomplete.test(token));
}

function hasCardTextEvidence(field: CardFieldMetadata): boolean {
  return [
    field.name,
    field.id,
    field.placeholder,
    field.ariaLabel,
    ...field.labels,
  ].some((value) => cardFieldTerms.test(normalizeText(value)));
}

function hasNumericCardPattern(field: CardFieldMetadata): boolean {
  const maxLength = Number.parseInt(field.maxLength, 10);
  const inputMode = field.inputMode.toLowerCase();
  const numberLength = maxLength >= 13 && maxLength <= 19;
  const securityCodeLength =
    ["numeric", "decimal", "tel"].includes(inputMode) &&
    (maxLength === 3 || maxLength === 4);

  return numberLength || securityCodeLength;
}

/**
 * Strong evidence: the field metadata itself names a payment-card purpose.
 * Autocomplete tokens and card-specific text (names, labels, placeholders) are
 * reliable in isolation.
 */
export function hasStrongCardMetadata(field: CardFieldMetadata): boolean {
  return hasCardAutocomplete(field) || hasCardTextEvidence(field);
}

/**
 * Weak evidence: a numeric length pattern that also fits OTP codes, PINs,
 * phone numbers, and other everyday inputs. It classifies as a card field only
 * alongside strong card evidence in the same form context.
 */
export function hasWeakCardMetadata(field: CardFieldMetadata): boolean {
  return !hasStrongCardMetadata(field) && hasNumericCardPattern(field);
}

export function isCardFieldMetadata(
  field: CardFieldMetadata,
  hasStrongCardContext = false,
): boolean {
  return (
    hasStrongCardMetadata(field) ||
    (hasWeakCardMetadata(field) && hasStrongCardContext)
  );
}
