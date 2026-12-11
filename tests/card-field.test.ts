import { describe, expect, it } from "vitest";
import {
  hasStrongCardMetadata,
  hasWeakCardMetadata,
  isCardFieldMetadata,
  type CardFieldMetadata,
} from "../src/core/card-field";

function field(overrides: Partial<CardFieldMetadata>): CardFieldMetadata {
  return {
    autocomplete: "",
    name: "",
    id: "",
    placeholder: "",
    ariaLabel: "",
    labels: [],
    inputMode: "",
    maxLength: "",
    ...overrides,
  };
}

describe("isCardFieldMetadata", () => {
  it("recognizes card autocomplete tokens as strong evidence", () => {
    expect(
      isCardFieldMetadata(field({ autocomplete: "section-pay cc-number" })),
    ).toBe(true);
    expect(isCardFieldMetadata(field({ autocomplete: "cc-exp-year" }))).toBe(
      true,
    );
  });

  it("recognizes labels in English, Hebrew, Spanish, French, and German", () => {
    const labels = [
      "Card number",
      "מספר כרטיס אשראי",
      "Número de tarjeta",
      "Numéro de carte bancaire",
      "Kreditkartennummer",
      "Cryptogramme",
    ];

    for (const label of labels) {
      expect(isCardFieldMetadata(field({ labels: [label] }))).toBe(true);
    }
  });

  it("does not classify unrelated text without numeric evidence", () => {
    expect(
      isCardFieldMetadata(field({ name: "search", inputMode: "numeric" })),
    ).toBe(false);
    expect(
      isCardFieldMetadata(
        field({ placeholder: "Email address", maxLength: "2" }),
      ),
    ).toBe(false);
  });

  it("does not classify ordinary numeric inputs from length alone", () => {
    const falsePositives = [
      field({ name: "otp", inputMode: "numeric", maxLength: "6" }),
      field({ name: "pin", inputMode: "numeric", maxLength: "4" }),
      field({ name: "phone", inputMode: "tel", maxLength: "16" }),
      field({ name: "postalCode", maxLength: "16" }),
      field({ name: "amount", inputMode: "decimal", maxLength: "3" }),
      field({ name: "confirmation", maxLength: "19" }),
    ];

    for (const candidate of falsePositives) {
      expect(
        isCardFieldMetadata(candidate),
        `${candidate.name} without context`,
      ).toBe(false);
    }

    // Length patterns that overlap with card shapes are weak evidence only.
    const pin = field({ name: "pin", inputMode: "numeric", maxLength: "4" });
    const phone = field({ name: "phone", inputMode: "tel", maxLength: "16" });
    const postalCode = field({ name: "postalCode", maxLength: "16" });
    const confirmation = field({ name: "confirmation", maxLength: "19" });
    const otp = field({ name: "otp", inputMode: "numeric", maxLength: "6" });
    expect(hasWeakCardMetadata(pin)).toBe(true);
    expect(hasWeakCardMetadata(phone)).toBe(true);
    expect(hasWeakCardMetadata(postalCode)).toBe(true);
    expect(hasWeakCardMetadata(confirmation)).toBe(true);
    expect(hasWeakCardMetadata(otp)).toBe(false);
  });

  it("classifies weak numeric fields only with strong card context", () => {
    const cardNumberField = field({
      name: "cardnumber",
      maxLength: "16",
      inputMode: "numeric",
    });

    expect(
      isCardFieldMetadata(cardNumberField, true),
      "maxlength 16 inside a checkout form",
    ).toBe(true);

    const securityCodeField = field({
      name: "code",
      inputMode: "numeric",
      maxLength: "3",
    });
    expect(isCardFieldMetadata(securityCodeField, true)).toBe(true);
  });

  it("treats autocomplete and label evidence as strong in isolation", () => {
    const strong = field({ autocomplete: "cc-number" });
    const labelled = field({ labels: ["Expiry date"] });

    expect(hasStrongCardMetadata(strong)).toBe(true);
    expect(hasStrongCardMetadata(labelled)).toBe(true);
    expect(hasWeakCardMetadata(strong)).toBe(false);
    expect(hasWeakCardMetadata(labelled)).toBe(false);
  });
});
