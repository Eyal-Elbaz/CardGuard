import { describe, expect, it } from "vitest";
import {
  MAX_INSPECTED_BYTES,
  MAX_TYPED_SCAN_BYTES,
  readBoundedText,
  readFullTextBounded,
} from "../src/main-world/bounded-read";
import { extractCandidatesHeadTail } from "../src/core/candidates";

function streamOf(chunks: Uint8Array[]): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(chunk);
      }
      controller.close();
    },
  });
}

function textStream(text: string, chunkSize = 1024): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder().encode(text);
  const chunks: Uint8Array[] = [];
  for (let index = 0; index < bytes.length; index += chunkSize) {
    chunks.push(bytes.slice(index, index + chunkSize));
  }
  return streamOf(chunks);
}

describe("readBoundedText", () => {
  it("reads a small stream fully", async () => {
    await expect(
      readBoundedText(textStream("hello world"), 100),
    ).resolves.toBe("hello world");
  });

  it("stops reading at the limit and cancels the stream", async () => {
    let cancelled = false;
    let enqueuedBytes = 0;
    const large = new ReadableStream<Uint8Array>({
      pull(controller) {
        const chunk = new Uint8Array(4096).fill(0x41);
        enqueuedBytes += chunk.byteLength;
        controller.enqueue(chunk);
      },
      cancel() {
        cancelled = true;
      },
    });

    const text = await readBoundedText(large, 8192);
    expect(new TextEncoder().encode(text).byteLength).toBeLessThanOrEqual(8192);
    expect(cancelled).toBe(true);
    expect(enqueuedBytes).toBeLessThan(100_000);
  });

  it("caps inspection at the documented maximum by default", async () => {
    const text = await readBoundedText(textStream("x".repeat(200_000)));
    expect(text.length).toBeLessThanOrEqual(MAX_INSPECTED_BYTES);
  });

  it("decodes multi-byte characters without corrupting the boundary", async () => {
    const payload = "€".repeat(50_000);
    const text = await readBoundedText(textStream(payload), 512);
    expect(text.startsWith("€")).toBe(true);
  });

  it("replaces malformed byte sequences instead of throwing", async () => {
    const text = await readBoundedText(
      streamOf([Uint8Array.from([0xff, 0xfe, 0x41, 0x42])]),
      100,
    );
    expect(text.includes("AB")).toBe(true);
  });
});

describe("readFullTextBounded (typed-digit full-body search)", () => {
  it("reads the whole body when under the typed cap", async () => {
    const payload = `pad:${"x".repeat(50_000)}4111 1111 1111 1111:tail`;
    const text = await readFullTextBounded(textStream(payload));
    expect(text).toContain("4111 1111 1111 1111");
  });

  it("stops at the documented typed cap", async () => {
    const text = await readFullTextBounded(textStream("y".repeat(200_000)), 1024);
    expect(new TextEncoder().encode(text).byteLength).toBeLessThanOrEqual(1024);
    expect(MAX_TYPED_SCAN_BYTES).toBe(8 * 1024 * 1024);
  });
});

describe("extractCandidatesHeadTail", () => {
  it("finds a PAN at the head of an oversized body", () => {
    const body = `4111111111111111${"x".repeat(100_000)}`;
    expect(extractCandidatesHeadTail(body, 32_768, 32_768)).toContain(
      "4111111111111111",
    );
  });

  it("finds a PAN at the tail of an oversized body", () => {
    const body = `${"x".repeat(100_000)}4111-1111-1111-1111`;
    expect(extractCandidatesHeadTail(body, 32_768, 32_768)).toContain(
      "4111111111111111",
    );
  });

  it("falls back to the full scan for small bodies", () => {
    expect(extractCandidatesHeadTail("4111111111111111", 10, 10)).toEqual([
      "4111111111111111",
    ]);
  });
});
