// Monthly physical stock count: the count itself and the verification report.
//
// A count is stored two ways, with no database change:
//   * each product whose stock changed gets a stock adjustment whose note starts
//     with "Monthly Count YYYY-MM" (before_qty = system stock, after_qty = counted);
//   * the whole count (matched products too) is kept in app_settings under
//     "stock_count_YYYY-MM", so the report also knows which products were counted
//     and matched.
// The report rebuilds the month for every product from purchases, sales, returns
// and adjustments, ending at the moment it was counted.

import { supabase } from "@/integrations/supabase/client";
import { fetchAll } from "@/lib/fetch-all";

export const COUNT_NOTE = (month: string) => `Monthly Count ${month}`;
const SETTING_KEY = (month: string) => `stock_count_${month}`;

/** "2026-11" for the month to close: up to the 10th, the month just ended. */
export function defaultCountMonth(now = new Date()) {
  const d = new Date(now.getFullYear(), now.getMonth() - (now.getDate() <= 10 ? 1 : 0), 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}
export function monthLabel(month: string) {
  const [y, m] = month.split("-").map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString("en-GB", { month: "long", year: "numeric" });
}
/** Month bounds in Dhaka time (UTC+6), as ISO strings. */
export function monthRange(month: string) {
  const [y, m] = month.split("-").map(Number);
  const from = new Date(Date.UTC(y, m - 1, 1, -6));
  const to = new Date(Date.UTC(y, m, 1, -6));
  return { from: from.toISOString(), to: to.toISOString() };
}

export type CountEntry = { system: number; counted: number; at: string; by?: string | null };
export type CountSession = { month: string; items: Record<string, CountEntry> };

export async function loadCountSession(month: string): Promise<CountSession> {
  const { data } = await (supabase as any).from("app_settings").select("value").eq("key", SETTING_KEY(month)).maybeSingle();
  const v = data?.value as CountSession | undefined;
  return v && v.items ? v : { month, items: {} };
}

/** Adds entries to the month's count (later counts of the same product win). Admin only. */
export async function saveCountSession(month: string, entries: Record<string, CountEntry>) {
  const cur = await loadCountSession(month);
  const value: CountSession = { month, items: { ...cur.items, ...entries } };
  const { error } = await (supabase as any).from("app_settings")
    .upsert({ key: SETTING_KEY(month), value, updated_at: new Date().toISOString() }, { onConflict: "key" });
  if (error) throw error;
}

// ---------------------------------------------------------------- report

export type VerifyRow = {
  id: string; name: string; unit: string | null; project: string; category: string; catRank: number;
  price: number; cost: number;
  opening: number; purchased: number; sold: number; salesReturn: number; purchaseReturn: number; adjusted: number;
  system: number;            // stock the POS expected at the count (or at month end if not counted)
  counted: number | null;    // physical count, null = not counted
  change: number | null;     // counted − system
  changeValue: number | null; // change × purchase price
  countedAt: string | null;
  status: "matched" | "short" | "excess" | "not_counted";
};

type Prod = {
  id: string; name: string; unit: string | null; project: string | null; category_id: string | null;
  selling_price: number; purchase_price: number | null; stock_quantity: number; is_active: boolean; is_service?: boolean | null;
};
type Cat = { id: string; name: string; project: string; sort: number | null };

const n = (v: unknown) => Number(v) || 0;
const r3 = (v: number) => Math.round(v * 1000) / 1000;

export async function buildVerification(month: string): Promise<{ rows: VerifyRow[]; from: string; to: string; counts: number }> {
  const { from, to } = monthRange(month);
  const db = supabase as any;

  const [products, cats, session, purchases, sales, sret, pret, adjs] = await Promise.all([
    fetchAll<Prod>(() => db.from("products")
      .select("id,name,unit,project,category_id,selling_price,purchase_price,stock_quantity,is_active,is_service").order("id")),
    db.from("product_categories").select("id,name,project,sort").then((r: any) => (r.data ?? []) as Cat[]),
    loadCountSession(month),
    // Everything from the month start to now: the stock today is walked back to the count / month end.
    fetchAll<any>(() => db.from("purchase_invoice_items")
      .select("product_id,quantity,purchase_invoices!inner(created_at,status)")
      .gte("purchase_invoices.created_at", from).order("id")),
    fetchAll<any>(() => db.from("sale_items")
      .select("product_id,quantity,sales!inner(created_at)")
      .gte("sales.created_at", from).not("product_id", "is", null).order("id")),
    fetchAll<any>(() => db.from("sale_return_items")
      .select("product_id,quantity,sale_returns!inner(created_at,restock)")
      .gte("sale_returns.created_at", from).not("product_id", "is", null).order("id")),
    fetchAll<any>(() => db.from("purchase_return_items")
      .select("product_id,quantity,purchase_returns!inner(created_at,restock)")
      .gte("purchase_returns.created_at", from).not("product_id", "is", null).order("id")),
    fetchAll<any>(() => db.from("stock_adjustments")
      .select("id,product_id,quantity_change,before_qty,after_qty,notes,created_at")
      .gte("created_at", from).order("created_at").order("id")),
  ]);

  type Mv = { t: string; kind: "pur" | "sale" | "sret" | "pret" | "adj"; q: number };
  const moves = new Map<string, Mv[]>();
  const push = (pid: string | null, m: Mv) => { if (!pid) return; (moves.get(pid) ?? moves.set(pid, []).get(pid)!).push(m); };

  for (const x of purchases) {
    const st = String(x.purchase_invoices?.status ?? "");
    if (st === "void" || st === "cancelled") continue;
    push(x.product_id, { t: x.purchase_invoices.created_at, kind: "pur", q: n(x.quantity) });
  }
  for (const x of sales) push(x.product_id, { t: x.sales.created_at, kind: "sale", q: -n(x.quantity) });
  for (const x of sret) if (x.sale_returns?.restock !== false) push(x.product_id, { t: x.sale_returns.created_at, kind: "sret", q: n(x.quantity) });
  for (const x of pret) if (x.purchase_returns?.restock !== false) push(x.product_id, { t: x.purchase_returns.created_at, kind: "pret", q: -n(x.quantity) });

  // The month's count. A product counted more than once (or first by a plain "Physical count" made
  // after the month ended, then by the monthly count) is one count: System = stock before the first
  // count, Change = the sum of every count's correction, Counted = System + Change.
  const note = COUNT_NOTE(month);
  const isMonthly = (a: any) => String(a.notes ?? "").startsWith(note);
  const lastMonthly = new Map<string, string>();
  const later = (pid: string, t: string) => { const c = lastMonthly.get(pid); if (!c || t > c) lastMonthly.set(pid, t); };
  for (const [pid, e] of Object.entries(session.items)) later(pid, e.at);
  for (const a of adjs) if (isMonthly(a)) later(a.product_id, a.created_at);

  const countAdjs = new Map<string, any[]>();
  for (const a of adjs) {
    const lm = lastMonthly.get(a.product_id);
    if (!lm) continue;
    const plainCount = /physical count/i.test(String(a.notes ?? "")) && a.created_at >= to && a.created_at <= lm;
    if (isMonthly(a) || plainCount) (countAdjs.get(a.product_id) ?? countAdjs.set(a.product_id, []).get(a.product_id)!).push(a);
  }

  type Count = { system: number; counted: number; at: string; first: string; ids: Set<string> };
  const countOf = new Map<string, Count>();
  for (const [pid, lm] of lastMonthly) {
    const list = (countAdjs.get(pid) ?? []).sort((x, y) => (x.created_at < y.created_at ? -1 : 1));
    const s = session.items[pid];
    let first = list[0]?.created_at as string | undefined, system = list.length ? n(list[0].before_qty) : 0;
    if (s && (!first || s.at < first)) { first = s.at; system = n(s.system); }
    const change = list.length ? list.reduce((t, a) => t + n(a.quantity_change), 0) : n(s?.counted) - n(s?.system);
    countOf.set(pid, { system, counted: system + change, at: lm, first: first ?? lm, ids: new Set(list.map((a) => a.id)) });
  }
  for (const a of adjs) {
    if (countOf.get(a.product_id)?.ids.has(a.id)) continue; // a count is not a movement
    push(a.product_id, { t: a.created_at, kind: "adj", q: n(a.quantity_change) });
  }

  const catById = new Map<string, Cat>((cats as Cat[]).map((c: Cat) => [c.id, c]));
  const now = new Date().toISOString();
  const rows: VerifyRow[] = [];
  for (const p of products) {
    const c = countOf.get(p.id);
    if (!p.is_active && !c) continue;
    const cat = p.category_id ? catById.get(p.category_id) : undefined;
    if (p.is_service || cat?.name === "Service") continue; // services are not stock

    const end = c ? c.first : (to < now ? to : now);
    const mv = moves.get(p.id) ?? [];
    const after = mv.filter((m) => m.t >= end).reduce((s, m) => s + m.q, 0);
    // Stock at the end of the window: the stock before the (first) count, or today's stock walked back.
    const system = c ? c.system : n(p.stock_quantity) - after;
    const inWin = mv.filter((m) => m.t >= from && m.t < end);
    const sum = (k: Mv["kind"]) => inWin.filter((m) => m.kind === k).reduce((s, m) => s + m.q, 0);
    const purchased = sum("pur"), sold = -sum("sale"), salesReturn = sum("sret"), purchaseReturn = -sum("pret"), adjusted = sum("adj");
    const opening = system - (purchased - sold + salesReturn - purchaseReturn + adjusted);

    const counted = c ? c.counted : null;
    const change = c ? r3(c.counted - c.system) : null;
    const cost = n(p.purchase_price);
    rows.push({
      id: p.id, name: p.name.trim(), unit: p.unit, project: p.project ?? "pcv",
      category: cat?.name ?? "Uncategorized",
      catRank: cat ? (cat.project === "ss" ? 1000 : 0) + n(cat.sort) : 5000,
      price: n(p.selling_price), cost,
      opening: r3(opening), purchased: r3(purchased), sold: r3(sold), salesReturn: r3(salesReturn),
      purchaseReturn: r3(purchaseReturn), adjusted: r3(adjusted), system: r3(system),
      counted, change, changeValue: change === null ? null : Math.round(change * cost * 100) / 100,
      countedAt: c?.at ?? null,
      status: change === null ? "not_counted" : Math.abs(change) < 0.0005 ? "matched" : change < 0 ? "short" : "excess",
    });
  }
  rows.sort((a, b) => a.catRank - b.catRank || a.category.localeCompare(b.category) || a.name.localeCompare(b.name));
  return { rows, from, to, counts: countOf.size };
}
