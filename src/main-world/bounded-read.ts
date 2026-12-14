/**
 * Maximum bytes inspected from any single outbound payload for the generic
 * card-like scan. Larger payloads are only inspected up to this prefix;
 * the remainder is skipped so that big uploads and downloads are never
 * buffered into memory by CardGuard. Tracked typed digits are always
 * searched across the whole body (see {@link readFullTextBounded}).
 */
export const MAX_INSPECTED_BYTES = 65_536;

/** Hard cap for the typed-digit full-body search. */
export const MAX_TYPED_SCAN_BYTES = 8 * 1024 * 1024;

/**
 * Reads a stream as text up to {@link limit} bytes and stops reading (and
 * cancels the stream) once the limit is reached. Malformed byte sequences are
 * replaced rather than thrown, so partial or binary payloads never break the
 * caller.
 */
export async function readBoundedText(
  stream: ReadableStream<Uint8Array>,
  limit: number = MAX_INSPECTED_BYTES,
): Promise<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = "";

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done || !value) {
        break;
      }
      bytes += value.byteLength;
      text += decoder.decode(value, { stream: true });
      if (bytes >= limit) {
        void reader.cancel().catch(() => undefined);
        return `${text}${decoder.decode()}`;
      }
    }
    return `${text}${decoder.decode()}`;
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // The stream may already be closed or canceled.
    }
  }
}

/**
 * Reads the entire stream as text, stopping only at {@link MAX_TYPED_SCAN_BYTES}.
 * Used for the tracked-typed-digit search, which must cover the full body —
 * exfiltration can place the PAN anywhere. The 8 MiB cap bounds memory while
 * covering realistic skimmer payloads (the fixture suite uses 10 MB bodies).
 */
export async function readFullTextBounded(
  stream: ReadableStream<Uint8Array>,
  limit: number = MAX_TYPED_SCAN_BYTES,
): Promise<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = "";

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done || !value) {
        break;
      }
      bytes += value.byteLength;
      text += decoder.decode(value, { stream: true });
      if (bytes >= limit) {
        void reader.cancel().catch(() => undefined);
        return `${text}${decoder.decode()}`;
      }
    }
    return `${text}${decoder.decode()}`;
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // The stream may already be closed or canceled.
    }
  }
}
