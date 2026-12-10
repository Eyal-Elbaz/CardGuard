const cardLength = { min: 13, max: 19 };

function isKnownIssuer(digits: string): boolean {
  const length = digits.length;
  const firstTwo = Number(digits.slice(0, 2));
  const firstThree = Number(digits.slice(0, 3));
  const firstFour = Number(digits.slice(0, 4));
  const firstSix = Number(digits.slice(0, 6));

  if (digits.startsWith("4")) {
    return [13, 16, 19].includes(length);
  }

  if (length === 16 && firstTwo >= 51 && firstTwo <= 55) {
    return true;
  }

  if (length === 16 && firstFour >= 2221 && firstFour <= 2720) {
    return true;
  }

  if (length === 15 && (digits.startsWith("34") || digits.startsWith("37"))) {
    return true;
  }

  if (
    length >= 16 &&
    length <= 19 &&
    (digits.startsWith("6011") ||
      digits.startsWith("65") ||
      (firstThree >= 644 && firstThree <= 649) ||
      (firstSix >= 622126 && firstSix <= 622925))
  ) {
    return true;
  }

  if (length >= 16 && length <= 19 && firstFour >= 3528 && firstFour <= 3589) {
    return true;
  }

  if (
    length === 14 &&
    ((firstThree >= 300 && firstThree <= 305) ||
      digits.startsWith("3095") ||
      digits.startsWith("36") ||
      digits.startsWith("38") ||
      digits.startsWith("39"))
  ) {
    return true;
  }

  return length >= 16 && length <= 19 && digits.startsWith("62");
}

export function luhn(value: string): boolean {
  if (!/^\d(?:[ -]?\d)*$/.test(value)) {
    return false;
  }

  const digits = value.replace(/[ -]/g, "");
  let sum = 0;
  let doubleDigit = false;

  for (let index = digits.length - 1; index >= 0; index -= 1) {
    let digit = Number(digits[index]);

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

export function looksLikeCardNumber(value: string): boolean {
  if (!/^\d(?:[ -]?\d)*$/.test(value)) {
    return false;
  }

  const digits = value.replace(/[ -]/g, "");

  return (
    digits.length >= cardLength.min &&
    digits.length <= cardLength.max &&
    luhn(digits) &&
    isKnownIssuer(digits)
  );
}
