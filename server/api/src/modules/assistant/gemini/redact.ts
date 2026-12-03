/**
 * Personal data is never sent to Gemini. Everything the assistant sends passes
 * through here first: email addresses, phone numbers, national identity numbers
 * (CNIC), tax numbers (NTN), bank account numbers (IBAN) and card numbers are
 * replaced with a placeholder naming what was removed. Amounts, record codes
 * (CUS-001, BP-2026-00000012) and dates are left as they are, so questions and
 * figures still read correctly.
 */
const patterns: readonly (readonly [RegExp, string])[] = [
  [/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[email]"],
  // IBANs, such as PK36SCBL0000001123456702.
  [/\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,4})?\b/g, "[bank account]"],
  // Pakistani CNIC, with or without dashes: 35202-1234567-1.
  [/\b\d{5}-?\d{7}-?\d\b/g, "[national ID]"],
  // NTN: 1234567-8.
  [/\b\d{7}-\d\b/g, "[tax number]"],
  // Card numbers: 13 to 19 digits in groups.
  [/\b(?:\d[ -]?){12,18}\d\b/g, "[card number]"],
  // Phone numbers: +92 300 1234567, 0300-1234567, 042 35761234, (021) 111-222-333.
  [/(?:\+|00)\d{1,3}[\s-]?\(?\d{2,4}\)?[\s-]?\d{3,4}[\s-]?\d{3,4}\b/g, "[phone]"],
  [/\b0\d{2,3}[\s-]?\d{7,8}\b/g, "[phone]"],
  [/\(0\d{2,4}\)\s?\d{3}[\s-]?\d{3,4}(?:[\s-]?\d{3})?\b/g, "[phone]"],
];

export function redactPersonalData(text: string): string {
  return patterns.reduce((current, [pattern, placeholder]) => current.replace(pattern, placeholder), text);
}
