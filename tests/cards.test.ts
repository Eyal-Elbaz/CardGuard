import { describe, expect, it } from "vitest";
import { luhn, looksLikeCardNumber } from "../src/core/cards";
import { makeLuhnNumber } from "./helpers";

describe("luhn", () => {
  it("validates a check-digit example", () => {
    expect(luhn("79927398713")).toBe(true);
    expect(luhn("7992 7398-713")).toBe(true);
    expect(luhn("79927398714")).toBe(false);
  });

  it("rejects empty and non-digit input", () => {
    expect(luhn("")).toBe(false);
    expect(luhn("7992--7398-713")).toBe(false);
    expect(luhn("7992739871x")).toBe(false);
  });
});

describe("looksLikeCardNumber", () => {
  it("requires a Luhn-valid number in the supported length range", () => {
    const card = makeLuhnNumber("4", 16);
    const invalidChecksum = `${card.slice(0, -1)}${(Number(card.at(-1)) + 1) % 10}`;

    expect(looksLikeCardNumber(card)).toBe(true);
    expect(looksLikeCardNumber(invalidChecksum)).toBe(false);
    expect(looksLikeCardNumber(makeLuhnNumber("4", 12))).toBe(false);
    expect(looksLikeCardNumber(makeLuhnNumber("4", 20))).toBe(false);
  });

  it("accepts supported issuer prefixes and lengths", () => {
    const supportedCards = [
      ["4", 13],
      ["4", 16],
      ["4", 19],
      ["51", 16],
      ["55", 16],
      ["2221", 16],
      ["2720", 16],
      ["34", 15],
      ["37", 15],
      ["6011", 16],
      ["65", 19],
      ["644", 16],
      ["649", 16],
      ["622126", 16],
      ["3528", 16],
      ["3589", 19],
      ["62", 16],
      ["300", 14],
      ["305", 14],
      ["3095", 14],
      ["36", 14],
      ["38", 14],
      ["39", 14],
    ] as const;

    for (const [prefix, length] of supportedCards) {
      expect(looksLikeCardNumber(makeLuhnNumber(prefix, length))).toBe(true);
    }
  });

  it("rejects unsupported issuer ranges and random 13-digit timestamps", () => {
    const timestamp = [
      "1",
      "7",
      "6",
      "0",
      "0",
      "0",
      "0",
      "0",
      "0",
      "0",
      "0",
      "0",
      "0",
    ].join("");

    expect(looksLikeCardNumber(timestamp)).toBe(false);
    expect(looksLikeCardNumber(makeLuhnNumber("17", 13))).toBe(false);
    expect(looksLikeCardNumber(makeLuhnNumber("2220", 16))).toBe(false);
    expect(looksLikeCardNumber(makeLuhnNumber("2721", 16))).toBe(false);
    expect(looksLikeCardNumber(makeLuhnNumber("3527", 16))).toBe(false);
    expect(looksLikeCardNumber(makeLuhnNumber("306", 14))).toBe(false);
  });

  it("accepts card digit groups separated by spaces or dashes", () => {
    const card = makeLuhnNumber("4", 16);

    expect(
      looksLikeCardNumber(
        `${card.slice(0, 4)} ${card.slice(4, 8)} ${card.slice(8, 12)} ${card.slice(12)}`,
      ),
    ).toBe(true);
    expect(
      looksLikeCardNumber(
        `${card.slice(0, 4)}-${card.slice(4, 8)}-${card.slice(8, 12)}-${card.slice(12)}`,
      ),
    ).toBe(true);
    expect(looksLikeCardNumber(`${card.slice(0, 4)}--${card.slice(4)}`)).toBe(
      false,
    );
  });
});
