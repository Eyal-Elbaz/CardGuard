import { toUnicode } from "punycode/";
import brands from "./brands.json";
import { registrableDomain } from "./domains";
import { isPopularDomain } from "./popular-domains";
import type { Signal } from "./scoring";

interface Brand {
  name: string;
  domains: string[];
}

export interface PageReputationContext {
  title: string;
  logoAlts: string[];
  hasSupportLinks: boolean;
  hasUrgencyText: boolean;
}

const brandList = brands as Brand[];
const confusables = new Map<string, string>([
  ["а", "a"],
  ["α", "a"],
  ["в", "b"],
  ["Ь", "b"],
  ["с", "c"],
  ["ϲ", "c"],
  ["ԁ", "d"],
  ["е", "e"],
  ["ε", "e"],
  ["һ", "h"],
  ["і", "i"],
  ["ι", "i"],
  ["ј", "j"],
  ["κ", "k"],
  ["м", "m"],
  ["ո", "n"],
  ["о", "o"],
  ["ο", "o"],
  ["р", "p"],
  ["ρ", "p"],
  ["ԛ", "q"],
  ["ѕ", "s"],
  ["τ", "t"],
  ["υ", "u"],
  ["ν", "v"],
  ["х", "x"],
  ["χ", "x"],
  ["у", "y"],
  ["զ", "z"],
]);

function domainLabel(domain: string): string {
  return registrableDomain(domain)?.split(".")[0] ?? domain.split(".")[0] ?? "";
}

function asciiSkeleton(value: string): string {
  return Array.from(value.normalize("NFKC").toLowerCase())
    .map((character) => confusables.get(character) ?? character)
    .join("")
    .replace(/[^a-z0-9]/g, "");
}

function editDistance(left: string, right: string): number {
  const previous = Array.from(
    { length: right.length + 1 },
    (_, index) => index,
  );
  for (let leftIndex = 1; leftIndex <= left.length; leftIndex += 1) {
    let diagonal = previous[0] ?? 0;
    previous[0] = leftIndex;
    for (let rightIndex = 1; rightIndex <= right.length; rightIndex += 1) {
      const above = previous[rightIndex] ?? 0;
      previous[rightIndex] = Math.min(
        above + 1,
        previous[rightIndex - 1]! + 1,
        diagonal + (left[leftIndex - 1] === right[rightIndex - 1] ? 0 : 1),
      );
      diagonal = above;
    }
  }
  return previous[right.length] ?? Number.POSITIVE_INFINITY;
}

function brandLabels(brand: Brand): string[] {
  return brand.domains.map((domain) => domainLabel(domain).toLowerCase());
}

/**
 * ASCII confusable pairs that survive NFKC + homoglyph normalization:
 * visually similar digit/letter substitutions a typosquatter uses.
 */
const asciiConfusables = new Set([
  "1l", "1i", "li", "0o", "0q", "oq", "5s", "2z", "8b", "9g", "uv",
]);

function isConfusablePair(a: string, b: string): boolean {
  return asciiConfusables.has(`${a}${b}`) || asciiConfusables.has(`${b}${a}`);
}

/** Adjacent-character transposition (classic typosquat), e.g. paypla/paypal. */
function isAdjacentTransposition(a: string, b: string): boolean {
  if (a.length !== b.length || a.length < 4) {
    return false;
  }
  let differences = 0;
  let first = -1;
  for (let index = 0; index < a.length; index += 1) {
    if (a[index] !== b[index]) {
      differences += 1;
      if (first === -1) {
        first = index;
      }
    }
  }
  return (
    differences === 2 &&
    first !== -1 &&
    a[first] === b[first + 1] &&
    a[first + 1] === b[first]
  );
}

/**
 * Distance-1 lookalike only when the single edit is a visually-confusable
 * substitution (homoglyph/digit swap) — or an adjacent transposition.
 * Arbitrary ASCII typos (apply vs apple: y/e) are NOT flagged, which keeps
 * coincidentally-similar labels out of the warning set.
 */
function isLookalikeDomain(domain: string): boolean {
  const label = domainLabel(domain).toLowerCase();
  const unicodeLabel = toUnicode(label);
  const skeleton = asciiSkeleton(unicodeLabel);
  const knownDomain = brandList.some((brand) =>
    brand.domains.includes(domain.toLowerCase()),
  );
  if (knownDomain) {
    return false;
  }

  return brandList.some((brand) =>
    brandLabels(brand).some((brandLabelRaw) => {
      const brandLabel = asciiSkeleton(brandLabelRaw);
      // Short labels (visa, ebay, hp) are too ambiguous for edit-distance
      // lookalike matching — "viva.com" must not warn because of "visa".
      if (brandLabel.length < 5) {
        return false;
      }
      if (skeleton === brandLabel) {
        // Homoglyph-normalized exact match (e.g. Cyrillic р/а).
        return true;
      }
      if (isAdjacentTransposition(skeleton, brandLabel)) {
        return true;
      }
      const distance = editDistance(skeleton, brandLabel);
      if (distance !== 1) {
        return false;
      }
      // Equal length + one differing position = a substitution.
      if (skeleton.length === brandLabel.length) {
        for (let index = 0; index < skeleton.length; index += 1) {
          if (skeleton[index] !== brandLabel[index]) {
            return isConfusablePair(
              skeleton[index] ?? "",
              brandLabel[index] ?? "",
            );
          }
        }
      }
      // Pure insertion/deletion distance-1 is neither a confusable
      // substitution nor a transposition: do not flag.
      return false;
    }),
  );
}

/**
 * Payment acceptance marks shown at checkout. Merchants display Visa /
 * Mastercard / PayPal / Stripe logos legitimately, so these names in
 * logo alt text never count as brand impersonation.
 */
const paymentMarks = new Set(["visa", "mastercard", "paypal", "stripe"]);

/**
 * True when `text` mentions the brand as a whole word (or phrase). Word
 * boundaries prevent substrings in other words ("apply" contains "apple"
 * matching? No — but "pineapple" would) from firing.
 */
function mentionsBrandWord(text: string, brandName: string): boolean {
  const escaped = brandName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`\\b${escaped}\\b`, "i").test(text);
}

function hasBrandMismatch(
  domain: string,
  title: string,
  logoAlts: readonly string[],
): boolean {
  const lowerDomain = domain.toLowerCase();

  return brandList.some((brand) => {
    const key = brand.name.toLowerCase();
    // Payment marks in logo alts are legitimate acceptance logos.
    const inTitle = mentionsBrandWord(title, brand.name);
    const inLogos =
      !paymentMarks.has(key) &&
      logoAlts.some((alt) => mentionsBrandWord(alt, brand.name));
    if (!inTitle && !inLogos) {
      return false;
    }
    return !brand.domains.includes(lowerDomain);
  });
}

export function getPageReputationSignals(
  domain: string,
  context: PageReputationContext,
): Signal[] {
  const signals: Signal[] = [];
  const popular = isPopularDomain(domain);

  if (isLookalikeDomain(domain)) {
    signals.push("lookalike-domain");
  }
  if (hasBrandMismatch(domain, context.title, context.logoAlts)) {
    signals.push("brand-domain-mismatch");
  }
  // Popular properties legitimately omit footer links and run promotions;
  // those low-confidence heuristics are noise there.
  if (!popular && !context.hasSupportLinks) {
    signals.push("missing-support-links");
  }
  if (!popular && context.hasUrgencyText) {
    signals.push("urgency-text");
  }

  return signals;
}
