// Finding a customer by the last digits of their phone ("5678" → 01712345678).

/** Digits only, without the 88 country code. */
export const phoneDigits = (v?: string | null) => (v ?? "").replace(/\D/g, "").replace(/^88(?=01)/, "");

/** True when the search is just a few digits (3+), e.g. the last 4 of a phone. */
export const isDigitSearch = (q: string) => /^\d{3,}$/.test(q.replace(/[\s-]/g, ""));

/** 2 = phone ends with the digits, 1 = contains them, 0 = no match. */
export function phoneMatch(phone: string | null | undefined, q: string): 0 | 1 | 2 {
  const d = q.replace(/\D/g, "");
  if (!d) return 0;
  const p = phoneDigits(phone);
  if (!p) return 0;
  if (p.endsWith(d)) return 2;
  return p.includes(d) ? 1 : 0;
}
