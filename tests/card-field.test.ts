import { describe, expect, it } from "vitest";
import {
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
  it("recognizes card autocomplete tokens and numeric length patterns", () => {
    expect(
      isCardFieldMetadata(field({ autocomplete: "section-pay cc-number" })),
    ).toBe(true);
    expect(isCardFieldMetadata(field({ autocomplete: "cc-exp-year" }))).toBe(
      true,
    );
    expect(
      isCardFieldMetadata(field({ inputMode: "numeric", maxLength: "4" })),
    ).toBe(true);
    expect(isCardFieldMetadata(field({ maxLength: "16" }))).toBe(true);
  });

  it("recognizes labels in English, Hebrew, Spanish, French, and German", () => {
    const labels = [
      "Card number",
      "מספר כרטיס אשראי",
      "Número de tarjeta",
      "Numéro de carte bancaire",
      "Kreditkartennummer",
    ];

    for (const label of labels) {
      expect(isCardFieldMetadata(field({ labels: [label] }))).toBe(true);
    }
  });

  it("does not classify unrelated text or an unqualified numeric input", () => {
    expect(
      isCardFieldMetadata(field({ name: "search", inputMode: "numeric" })),
    ).toBe(false);
    expect(
      isCardFieldMetadata(
        field({ placeholder: "Email address", maxLength: "2" }),
      ),
    ).toBe(false);
  });
});
