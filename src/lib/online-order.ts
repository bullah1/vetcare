/**
 * Pure helpers for online-order ingest (dibedex.com → POS pending bill).
 * Kept free of database / server imports so they can be unit-tested.
 */

export type OnlineOrderItemInput = {
  key: string;
  name: string;
  detail?: string | null;
  qty: number;
  unit_price: number;
};

export type OnlineOrderInput = {
  source: string;
  external_ref: string;
  customer: { name: string; phone: string; address?: string | null };
  items: OnlineOrderItemInput[];
  delivery_charge: number;
  total?: number | null;
  note?: string | null;
};

export type PosProductLite = {
  id: string;
  name: string;
  sku?: string | null;
  barcode?: string | null;
};

/** Normalize a Bangladeshi mobile to 11-digit local form (01XXXXXXXXX), or "". */
export function normalizeBdPhone(raw: string): string {
  const digits = (raw || "").replace(/\D+/g, "");
  if (digits.startsWith("880") && digits.length === 13) return "0" + digits.slice(3);
  if (digits.length === 11 && digits.startsWith("01")) return digits;
  if (digits.length === 10 && digits.startsWith("1")) return "0" + digits;
  return "";
}

const BN_DIGITS = "০১২৩৪৫৬৭৮৯";
export function toAsciiDigits(s: string): string {
  return s.replace(/[০-৯]/g, (d) => String(BN_DIGITS.indexOf(d)));
}

/** Lowercase, ASCII digits, letters/digits only — for name matching. */
export function normalizeName(s: string): string {
  return toAsciiDigits((s || "").toLowerCase()).replace(/[^a-z0-9]+/g, " ").trim();
}

function numbersIn(s: string): string[] {
  return normalizeName(s).split(" ").filter((t) => /^\d+$/.test(t));
}

/**
 * Match one website item to a POS product.
 * Returns the product only when there is a single clear winner; ambiguous or
 * weak matches return null so staff pick the product manually at the POS
 * (never guess a medicine).
 */
export function matchPosProduct(
  item: OnlineOrderItemInput,
  products: PosProductLite[],
): PosProductLite | null {
  const key = normalizeName(item.key).replace(/ /g, "-");
  const itemName = normalizeName(item.name);
  const itemNums = new Set([...numbersIn(item.detail ?? ""), ...numbersIn(item.key)]);
  const isDibedex = key.startsWith("dibedex") || itemName.includes("dibedex");
  // dibedex-p30 / p60 / p90 → capsule count decides the pack.
  const packMatch = key.match(/p(30|60|90)\b/);
  if (packMatch) itemNums.add(packMatch[1]);

  let best: PosProductLite | null = null;
  let bestScore = 0;
  let tied = false;

  for (const p of products) {
    const pName = normalizeName(p.name);
    const pSku = normalizeName(p.sku ?? "").replace(/ /g, "-");
    const pBarcode = normalizeName(p.barcode ?? "").replace(/ /g, "-");
    let score = 0;

    if (key && (pSku === key || pBarcode === key)) score += 100;
    if (itemName && pName === itemName) score += 60;
    else if (itemName && (pName.includes(itemName) || itemName.includes(pName))) score += 40;

    if (isDibedex) {
      if (!pName.includes("dibedex") && !pSku.includes("dibedex")) continue;
      score += 30;
      const pNums = new Set([...numbersIn(p.name), ...numbersIn(p.sku ?? "")]);
      // Pack size must agree when the website item names one (30/60/90).
      const packNums = [...itemNums].filter((n) => ["30", "60", "90"].includes(n));
      if (packNums.length > 0) {
        if (packNums.some((n) => pNums.has(n))) score += 40;
        else continue; // wrong pack — never substitute
      }
    } else {
      // Other catalog items: name overlap plus shared strength/pack numbers.
      const nameTokens = itemName.split(" ").filter((t) => t.length > 2);
      const hit = nameTokens.filter((t) => pName.includes(t)).length;
      if (hit === 0) continue;
      score += hit * 15;
      const pNums = new Set(numbersIn(p.name));
      for (const n of itemNums) if (pNums.has(n)) score += 10;
    }

    if (score > bestScore) {
      best = p;
      bestScore = score;
      tied = false;
    } else if (score === bestScore && score > 0) {
      tied = true;
    }
  }

  if (!best || tied || bestScore < 40) return null;
  return best;
}

export type HeldItem = {
  product_id: string | null;
  name: string;
  unit_price: number;
  quantity: number;
  discount: number;
  tax_percent: number;
  /** Website key/slug, kept so staff can see what the customer ordered. */
  external_key?: string;
  unmapped?: boolean;
};

/** Build held-bill items + totals. Delivery becomes a "Delivery charge" line. */
export function buildHeldItems(
  input: OnlineOrderInput,
  products: PosProductLite[],
): { items: HeldItem[]; subtotal: number; total: number; unmapped: string[] } {
  const items: HeldItem[] = [];
  const unmapped: string[] = [];
  let subtotal = 0;

  for (const it of input.items) {
    const qty = Math.max(1, Math.floor(it.qty));
    const unit = Math.max(0, Math.round(it.unit_price * 100) / 100);
    subtotal += unit * qty;
    const match = matchPosProduct(it, products);
    const label = it.detail ? `${it.name} — ${it.detail}` : it.name;
    if (!match) unmapped.push(label);
    items.push({
      product_id: match?.id ?? null,
      name: match ? label : `⚠ ${label} (POS product not matched)`,
      unit_price: unit,
      quantity: qty,
      discount: 0,
      tax_percent: 0,
      external_key: it.key,
      ...(match ? {} : { unmapped: true }),
    });
  }

  const delivery = Math.max(0, Math.round((input.delivery_charge || 0) * 100) / 100);
  if (delivery > 0) {
    items.push({
      product_id: null,
      name: "Delivery charge",
      unit_price: delivery,
      quantity: 1,
      discount: 0,
      tax_percent: 0,
    });
  }

  subtotal = Math.round(subtotal * 100) / 100;
  return { items, subtotal, total: Math.round((subtotal + delivery) * 100) / 100, unmapped };
}
