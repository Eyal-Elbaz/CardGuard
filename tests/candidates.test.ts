import { describe, expect, it } from "vitest";
import { extractCandidates } from "../src/core/candidates";
import { makeLuhnNumber } from "./helpers";

function hexEncode(value: string): string {
  return [...value]
    .map((character) => character.charCodeAt(0).toString(16).padStart(2, "0"))
    .join("");
}

describe("extractCandidates", () => {
  it("extracts runs with spaces and dashes and normalizes separators", () => {
    const number = makeLuhnNumber("4", 16);
    const spaced = `${number.slice(0, 4)} ${number.slice(4, 8)}-${number.slice(8, 12)} ${number.slice(12)}`;

    expect(extractCandidates(`payment: ${spaced};`)).toEqual([number]);
  });

  it("does not return partial matches from runs outside the 13-19 digit range", () => {
    const shortRun = "4" + "1".repeat(11);
    const longRun = "4" + "1".repeat(19);

    expect(extractCandidates(`${shortRun} ${longRun}`)).toEqual([]);
  });

  it("extracts URL-, base64-, and hex-encoded values", () => {
    const number = makeLuhnNumber("4", 16);

    expect(extractCandidates(`value=${encodeURIComponent(number)}`)).toContain(
      number,
    );
    expect(extractCandidates(`value=${btoa(number)}`)).toContain(number);
    expect(extractCandidates(`value=${hexEncode(number)}`)).toContain(number);
  });

  it("decodes one level of nested encodings", () => {
    const number = makeLuhnNumber("5", 16);
    const nested = btoa(encodeURIComponent(number));
    const nestedHex = encodeURIComponent(hexEncode(number));

    expect(extractCandidates(nested)).toContain(number);
    expect(extractCandidates(nestedHex)).toContain(number);
  });

  it("deduplicates values discovered in multiple representations", () => {
    const number = makeLuhnNumber("4", 16);
    const payload = `${number};${encodeURIComponent(number)}`;

    expect(extractCandidates(payload)).toEqual([number]);
  });

  it("ignores malformed encodings without throwing", () => {
    expect(extractCandidates("%zz and not valid base64 =")).toEqual([]);
  });
});
