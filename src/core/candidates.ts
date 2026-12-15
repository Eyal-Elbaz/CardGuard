const cardLikeRun = /(?<!\d)(?<!\d[ -])(?:\d[ -]?){12,18}\d(?![ -]*\d)/g;

/**
 * Cheap extraction of raw digit runs (13-19 digits, optional spaces/dashes)
 * WITHOUT base64/hex/URL decoding. Used for whole-body typed-digit and
 * card-like scanning where running the full decoder pipeline is too costly.
 * Returns normalized (separator-stripped) candidate strings.
 */
export function extractRawDigitRuns(value: string): string[] {
  const runs = new Set<string>();
  for (const match of value.matchAll(cardLikeRun)) {
    runs.add(match[0].replace(/[ -]/g, ""));
  }
  return [...runs];
}
const base64Token = /[A-Za-z0-9+/_-]{16,}={0,2}/g;
const hexToken = /\b(?:[0-9a-f]{2}){13,}\b/gi;
const base64Alphabet =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function decodeUrl(value: string): string[] {
  if (!value.includes("%")) {
    return [];
  }

  try {
    return [decodeURIComponent(value)];
  } catch {
    const decoded = value.replace(/(?:%[0-9a-f]{2})+/gi, (encoded) => {
      let output = "";
      for (let index = 0; index < encoded.length; index += 3) {
        output += String.fromCharCode(
          Number.parseInt(encoded.slice(index + 1, index + 3), 16),
        );
      }
      return output;
    });
    return decoded === value ? [] : [decoded];
  }
}

function decodeBase64Token(value: string): string | undefined {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(normalized)) {
    return undefined;
  }

  const unpadded = normalized.replace(/=+$/, "");
  const existingPadding = normalized.length - unpadded.length;
  const expectedPadding = (4 - (unpadded.length % 4)) % 4;
  if (
    unpadded.length % 4 === 1 ||
    (existingPadding > 0 &&
      (existingPadding !== expectedPadding || normalized.length % 4 !== 0))
  ) {
    return undefined;
  }

  let output = "";
  let buffer = 0;
  let bitCount = 0;

  for (const character of unpadded) {
    const valueIndex = base64Alphabet.indexOf(character);
    if (valueIndex < 0) {
      return undefined;
    }

    buffer = (buffer << 6) | valueIndex;
    bitCount += 6;

    if (bitCount >= 8) {
      bitCount -= 8;
      const byte = (buffer >> bitCount) & 0xff;
      if (byte > 0x7f) {
        return undefined;
      }
      output += String.fromCharCode(byte);
    }
  }

  return output;
}

function decodeBase64(value: string): string[] {
  const sources = new Set<string>();
  const trimmed = value.trim();
  if (trimmed) {
    sources.add(trimmed);
  }
  for (const match of value.matchAll(base64Token)) {
    sources.add(match[0]);
  }

  const decoded = new Set<string>();
  for (const source of sources) {
    const result = decodeBase64Token(source);
    if (result !== undefined && result !== source) {
      decoded.add(result);
    }
  }

  return [...decoded];
}

function decodeHex(value: string): string[] {
  const decoded = new Set<string>();

  for (const match of value.matchAll(hexToken)) {
    let output = "";
    for (let index = 0; index < match[0].length; index += 2) {
      const byte = Number.parseInt(match[0].slice(index, index + 2), 16);
      if (byte > 0x7f) {
        output = "";
        break;
      }
      output += String.fromCharCode(byte);
    }
    if (output) {
      decoded.add(output);
    }
  }

  return [...decoded];
}

function decodeOneLevel(value: string): string[] {
  return [...decodeUrl(value), ...decodeBase64(value), ...decodeHex(value)];
}

export function extractCandidates(payload: string): string[] {
  const decodedValues = new Set<string>([payload]);
  const firstLevel = decodeOneLevel(payload);

  for (const decoded of firstLevel) {
    decodedValues.add(decoded);
  }

  for (const decoded of firstLevel) {
    for (const nested of decodeOneLevel(decoded)) {
      decodedValues.add(nested);
    }
  }

  const candidates = new Set<string>();
  for (const value of decodedValues) {
    for (const match of value.matchAll(cardLikeRun)) {
      candidates.add(match[0].replace(/[ -]/g, ""));
    }
  }

  return [...candidates];
}

/**
 * Extracts candidates from an oversized text body by scanning its head and
 * tail windows. A card number at either end (common append/prepend body
 * shapes) is still found; a number split across the omitted middle is not.
 */
export function extractCandidatesHeadTail(
  payload: string,
  headBytes: number,
  tailBytes: number,
): string[] {
  if (payload.length <= headBytes + tailBytes) {
    return extractCandidates(payload);
  }
  const head = payload.slice(0, headBytes);
  const tail = payload.slice(payload.length - tailBytes);
  return [...new Set([...extractCandidates(head), ...extractCandidates(tail)])];
}
