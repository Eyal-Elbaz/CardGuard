import { describe, expect, it } from "vitest";
import {
  MAX_INSPECTED_BYTES,
  readBoundedText,
} from "../src/main-world/bounded-read";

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
