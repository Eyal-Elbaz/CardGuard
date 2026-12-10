export function makeLuhnNumber(prefix: string, length: number): string {
  const base = `${prefix}${"0".repeat(length - prefix.length - 1)}`;

  for (let checkDigit = 0; checkDigit <= 9; checkDigit += 1) {
    const candidate = `${base}${checkDigit}`;
    if (referenceLuhn(candidate)) {
      return candidate;
    }
  }

  throw new Error("Unable to create Luhn-valid test value");
}

function referenceLuhn(value: string): boolean {
  let sum = 0;
  let doubleDigit = false;

  for (let index = value.length - 1; index >= 0; index -= 1) {
    let digit = Number(value[index]);
    if (doubleDigit) {
      digit *= 2;
      if (digit > 9) {
        digit -= 9;
      }
    }
    sum += digit;
    doubleDigit = !doubleDigit;
  }

  return sum % 10 === 0;
}
