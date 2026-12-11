/**
 * Maximum bytes inspected from any single outbound payload. Larger payloads
 * are only inspected up to this prefix; the remainder is skipped so that big
 * uploads and downloads are never buffered into memory by CardGuard.
 */
export const MAX_INSPECTED_BYTES = 65_536;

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
