import { describe, expect, it } from "vitest";
import { extractCandidates } from "../../../../src/core/candidates";
import { looksLikeCardNumber, luhn } from "../../../../src/core/cards";
import { MAX_INSPECTED_BYTES, readBoundedText } from "../../../../src/main-world/bounded-read";
import { makeLuhnNumber } from "../helpers";

/**
 * Unit tests over the REAL payload decoders and card validators that the
 * MAIN-world hooks and webRequest path use. No browser required.
 */
function hexEncode(value: string): string {
  return [...value]
    .map((character) => character.charCodeAt(0).toString(16).padStart(2, "0"))
    .join("");
}

describe("payload decoders (extractCandidates)", () => {
  const pan = "4111111111111111";

  it("finds a PAN in a URL query parameter", () => {
    expect(extractCandidates(`http://evil.localhost:8080/t01?cc=${pan}`)).toContain(pan);
  });

  it("finds a PAN inside a hostname (subdomain encoding, localhost)", () => {
    expect(extractCandidates(`http://cc.${pan}.localhost:8080/beacon`)).toContain(pan);
  });

  it("finds a PAN in a JSON body", () => {
    expect(extractCandidates(`{"pan":"${pan}"}`)).toContain(pan);
  });

  it("decodes Base64-encoded PANs", () => {
    expect(extractCandidates(btoa(pan))).toContain(pan);
  });

  it("decodes hex-encoded PANs", () => {
    expect(extractCandidates(hexEncode(pan))).toContain(pan);
  });

  it("decodes URL-encoded PANs", () => {
    expect(extractCandidates(encodeURIComponent(pan))).toContain(pan);
  });

  it("decodes one level of nested encoding (base64 of url-encoded)", () => {
    expect(extractCandidates(btoa(encodeURIComponent(pan)))).toContain(pan);
  });

  it("extracts but does not validate digit runs; Luhn filtering is downstream", () => {
    // extractCandidates is a pure candidate extractor: validation happens in
    // looksLikeCardNumber at the hook call sites.
    const invalidLuhn = "4111111111111112";
    expect(extractCandidates(invalidLuhn)).toContain(invalidLuhn);
    expect(looksLikeCardNumber(invalidLuhn)).toBe(false);
  });

  it("rejects digit runs with unsupported issuer prefixes after validation", () => {
    const candidate = makeLuhnNumber("17", 16);
    expect(extractCandidates(candidate)).toContain(candidate);
    expect(looksLikeCardNumber(candidate)).toBe(false);
  });

  it("ignores malformed encodings without throwing", () => {
    expect(extractCandidates("%zz%%% and {{not base64!")).toEqual([]);
  });

  it("does not split a longer digit run into fake PANs", () => {
    const longRun = "4" + "1".repeat(24);
    expect(extractCandidates(longRun)).toEqual([]);
  });
});

describe("card validators (luhn/BIN)", () => {
  it("accepts the three public test PANs", () => {
    expect(looksLikeCardNumber("4111111111111111")).toBe(true);
    expect(looksLikeCardNumber("4242424242424242")).toBe(true);
    expect(looksLikeCardNumber("5555555555554444")).toBe(true);
  });

  it("rejects wrong check digits and unsupported lengths", () => {
    expect(luhn("4111111111111112")).toBe(false);
    expect(looksLikeCardNumber("4111111111111")).toBe(false);
    expect(looksLikeCardNumber("411111111111111")).toBe(false);
    expect(looksLikeCardNumber("41111111111111111")).toBe(false);
  });

  it("accepts spaced and dashed grouping", () => {
    expect(looksLikeCardNumber("4111 1111 1111 1111")).toBe(true);
    expect(looksLikeCardNumber("4111-1111-1111-1111")).toBe(true);
  });

  it("rejects non-digit payloads", () => {
    expect(looksLikeCardNumber("not-a-pan")).toBe(false);
    expect(looksLikeCardNumber("")).toBe(false);
  });
});

describe("bounded payload reader", () => {
  function streamOf(text: string, chunkSize = 4096): ReadableStream<Uint8Array> {
    const bytes = new TextEncoder().encode(text);
    let offset = 0;
    return new ReadableStream<Uint8Array>({
      pull(controller) {
        if (offset >= bytes.length) {
          controller.close();
          return;
        }
        const chunk = bytes.slice(offset, offset + chunkSize);
        offset += chunk.byteLength;
        controller.enqueue(chunk);
      },
    });
  }

  it("reads small payloads fully", async () => {
    await expect(readBoundedText(streamOf("small"), 100)).resolves.toBe("small");
  });

  it("truncates oversized payloads to the documented limit", async () => {
    const text = await readBoundedText(streamOf("x".repeat(500_000)));
    expect(new TextEncoder().encode(text).byteLength).toBeLessThanOrEqual(
      MAX_INSPECTED_BYTES,
    );
  });

  it("cancels the stream after the limit so large bodies are not buffered", async () => {
    let cancelled = false;
    let delivered = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        delivered += 65_536;
        controller.enqueue(new Uint8Array(65_536).fill(0x41));
      },
      cancel() {
        cancelled = true;
      },
    });
    await readBoundedText(stream);
    expect(cancelled).toBe(true);
    expect(delivered).toBeLessThanOrEqual(131_072);
  });

  it("replaces malformed UTF-8 instead of throwing (E05)", async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(Uint8Array.from([0xff, 0xfe, 0x41, 0x42]));
        controller.close();
      },
    });
    await expect(readBoundedText(stream)).resolves.toContain("AB");
  });
});
