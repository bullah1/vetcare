// Edit a sale's lines in place (admin): quantity, price, discount, add or remove
// products. The database function edit_sale moves stock by the difference, takes or
// refunds the money difference (through the open cash drawer) and records the edit.
import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { Plus, Search, Trash2, Lock } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { fetchAll } from "@/lib/fetch-all";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

type Line = {
  key: string;
  id?: string;               // existing sale line
  product_id: string | null;
  name: string;
  quantity: string;
  unit_price: string;
  discount: string;
  tax: number;
  origQty: number;           // quantity on the bill before this edit (0 for new lines)
  locked: boolean;           // clinic / doctor line: unchanged
};
type Prod = { id: string; name: string; selling_price: number; stock_quantity: number; is_service: boolean | null; loose_sale: boolean | null; unit: string | null };

const METHODS = [
  ["cash", "Cash"], ["bkash", "bKash"], ["nagad", "Nagad"], ["rocket", "Rocket"], ["card", "Card"], ["bank", "Bank"],
] as const;
const money = (n: number) => `৳${(Math.round(n * 100) / 100).toLocaleString("en-BD", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const num = (v: string) => { const n = Number(v); return Number.isFinite(n) ? n : NaN; };
const qtyStr = (n: number) => String(Math.round(n * 1000) / 1000);

export function SaleItemsEditDialog({ saleId, open, onOpenChange, onSaved }: {
  saleId: string | null; open: boolean; onOpenChange: (v: boolean) => void; onSaved?: (saleId: string) => void;
}) {
  const { data: sale, isLoading } = useQuery({
    queryKey: ["sale-items-edit", saleId],
    enabled: open && !!saleId,
    staleTime: 0,
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("sales")
        .select("id,invoice_no,project,owner_id,total,paid,due,discount,status,cod, owner:pet_owners(full_name,due_allowed), sale_items(id,product_id,name,quantity,unit_price,discount,tax,returned_quantity,doctor_id,service_id), payments(method,amount)")
        .eq("id", saleId!)
        .maybeSingle();
      if (error) throw error;
      return data as any;
    },
  });

  const { data: products = [] } = useQuery({
    queryKey: ["sale-edit-products", sale?.project],
    enabled: open && !!sale,
    queryFn: async () => {
      const rows = await fetchAll<any>(() => (supabase as any).from("products")
        .select("id,name,selling_price,stock_quantity,is_service,loose_sale,unit,no_stock,project")
        .eq("is_active", true).eq("project", sale!.project ?? "pcv").order("name"));
      return rows.filter((p) => !p.no_stock) as Prod[];
    },
  });
  const byId = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);

  const [lines, setLines] = useState<Line[]>([]);
  const [discount, setDiscount] = useState("0");
  const [collect, setCollect] = useState({ method: "cash", amount: "" });
  const [refundMethod, setRefundMethod] = useState("cash");
  const [note, setNote] = useState("");
  const [q, setQ] = useState("");
  const [review, setReview] = useState(false);
  const requestId = useRef<string>(crypto.randomUUID());

  useEffect(() => {
    if (!sale || !open) return;
    requestId.current = crypto.randomUUID();
    setLines((sale.sale_items ?? []).map((it: any): Line => ({
      key: it.id, id: it.id, product_id: it.product_id, name: String(it.name ?? "").trim(),
      quantity: qtyStr(Number(it.quantity)), unit_price: String(Number(it.unit_price)), discount: String(Number(it.discount || 0)),
      tax: Number(it.tax || 0), origQty: Number(it.quantity), locked: !!(it.doctor_id || it.service_id),
    })));
    setDiscount(String(Number(sale.discount || 0)));
    setCollect({ method: "cash", amount: "" });
    setRefundMethod("cash");
    setNote(""); setQ(""); setReview(false);
  }, [sale, open]);

  const blocked: string | null = !sale ? null
    : sale.status !== "completed" ? "Only a normal bill can be edited (this one is cancelled or has a return)."
    : (sale.payments ?? []).some((p: any) => p.method === "credit" && Number(p.amount) < 0) ? "This bill gave store credit — use Return instead."
    : null;

  // Totals and checks.
  const calc = useMemo(() => {
    const errors: string[] = [];
    let sub = 0, tax = 0;
    const origByProduct = new Map<string, number>();
    for (const it of sale?.sale_items ?? []) if (it.product_id) origByProduct.set(it.product_id, (origByProduct.get(it.product_id) ?? 0) + Number(it.quantity));
    const newByProduct = new Map<string, number>();
    for (const l of lines) {
      const qn = num(l.quantity), p = num(l.unit_price), d = num(l.discount || "0");
      if (!(qn > 0)) errors.push(`${l.name}: quantity must be above 0`);
      if (!(p >= 0) || !(d >= 0) || d > qn * p + 0.004) errors.push(`${l.name}: check price / discount`);
      const prod = l.product_id ? byId.get(l.product_id) : undefined;
      if (prod && qn !== Math.trunc(qn) && !prod.loose_sale) errors.push(`${l.name}: whole numbers only`);
      if (qn > 0 && p >= 0) sub += qn * p - (d || 0);
      tax += l.tax;
      if (l.product_id) newByProduct.set(l.product_id, (newByProduct.get(l.product_id) ?? 0) + (qn > 0 ? qn : 0));
    }
    const stock: { name: string; d: number; short: boolean }[] = [];
    for (const id of new Set([...origByProduct.keys(), ...newByProduct.keys()])) {
      const d = (newByProduct.get(id) ?? 0) - (origByProduct.get(id) ?? 0);
      if (Math.abs(d) < 0.0005) continue;
      const prod = byId.get(id);
      const name = prod?.name?.trim() ?? lines.find((l) => l.product_id === id)?.name ?? "Product";
      const short = !!prod && !prod.is_service && d > Number(prod.stock_quantity) + 0.0005;
      if (short) errors.push(`${name}: only ${Number(prod!.stock_quantity)} more in stock`);
      stock.push({ name, d: -d, short });
    }
    const disc = num(discount || "0");
    if (!(disc >= 0)) errors.push("Bill discount must be 0 or more");
    const total = Math.round((sub + tax - (disc || 0)) * 100) / 100;
    if (total < 0) errors.push("The discount is bigger than the bill");
    if (lines.length === 0) errors.push("A bill needs at least one line");
    const paid = (sale?.payments ?? []).reduce((t: number, p: any) => t + Number(p.amount || 0), 0);
    const diff = Math.round((total - paid) * 100) / 100;
    return { errors, total, paid, diff, stock };
  }, [lines, discount, sale, byId]);

  const collectAmt = calc.diff > 0 ? Math.min(collect.amount === "" ? calc.diff : Math.max(0, num(collect.amount) || 0), calc.diff) : 0;
  const dueLeft = calc.diff > 0 ? Math.round((calc.diff - collectAmt) * 100) / 100 : 0;
  const dueBlocked = dueLeft > 0.004 && !sale?.cod && !(sale?.owner_id && sale?.owner?.due_allowed);
  const changed = sale && (Math.abs(calc.total - Number(sale.total)) > 0.004 || calc.stock.length > 0 ||
    lines.length !== (sale.sale_items ?? []).length ||
    lines.some((l) => { const o = (sale.sale_items ?? []).find((x: any) => x.id === l.id); return !o || Math.abs(num(l.unit_price) - Number(o.unit_price)) > 0.004 || Math.abs(num(l.discount || "0") - Number(o.discount || 0)) > 0.004; }) ||
    Math.abs((num(discount || "0") || 0) - Number(sale.discount || 0)) > 0.004);

  const setLine = (key: string, patch: Partial<Line>) => setLines((ls) => ls.map((l) => (l.key === key && !l.locked ? { ...l, ...patch } : l)));
  const addProduct = (p: Prod) => {
    setLines((ls) => {
      const i = ls.findIndex((l) => l.product_id === p.id && !l.locked);
      if (i >= 0) return ls.map((l, j) => (j === i ? { ...l, quantity: qtyStr((num(l.quantity) || 0) + 1) } : l));
      return [...ls, { key: crypto.randomUUID(), product_id: p.id, name: p.name.trim(), quantity: "1", unit_price: String(Number(p.selling_price || 0)), discount: "0", tax: 0, origQty: 0, locked: false }];
    });
    setQ("");
  };
  const matches = useMemo(() => {
    const s = q.trim().toLowerCase();
    if (!s) return [];
    return products.filter((p) => p.name.toLowerCase().includes(s)).slice(0, 8);
  }, [q, products]);

  const save = useMutation({
    mutationFn: async () => {
      const items = lines.map((l) => ({
        ...(l.id ? { id: l.id } : {}),
        product_id: l.product_id, name: l.name,
        quantity: num(l.quantity), unit_price: num(l.unit_price), discount: num(l.discount || "0") || 0,
      }));
      const { data, error } = await (supabase.rpc as any)("edit_sale", {
        _sale_id: sale.id, _items: items, _discount: num(discount || "0") || 0,
        _collect: calc.diff > 0 && collectAmt > 0 ? [{ method: collect.method, amount: collectAmt }] : [],
        _refund_method: calc.diff < 0 ? refundMethod : null,
        _note: note.trim() || null, _client_request_id: requestId.current,
      });
      if (error) throw error;
      return data as any;
    },
    onSuccess: (r) => {
      const parts = [`${r.invoice_no}: ${money(Number(r.total_before))} → ${money(Number(r.total_after))}`];
      if (Number(r.collected) > 0) parts.push(`took ${money(Number(r.collected))}`);
      if (Number(r.refund) > 0) parts.push(`refunded ${money(Number(r.refund))}`);
      if (Number(r.due) > 0) parts.push(`due ${money(Number(r.due))}`);
      toast.success(`Sale edited — ${parts.join(" · ")}`);
      setReview(false);
      onOpenChange(false);
      onSaved?.(sale.id);
    },
    onError: (e: any) => { setReview(false); toast.error(e?.message ?? "Could not save the edit"); },
  });

  const canSave = !!sale && !blocked && calc.errors.length === 0 && !!changed && !dueBlocked;

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!save.isPending) onOpenChange(v); }}>
      <DialogContent className="max-h-[92vh] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Edit sale {sale?.invoice_no ?? ""}</DialogTitle>
          <DialogDescription>
            {sale?.owner?.full_name ?? "Walk-in customer"} · stock, money and due are corrected by the difference.
          </DialogDescription>
        </DialogHeader>

        {isLoading || !sale ? <p className="py-8 text-center text-sm text-muted-foreground">Loading…</p> : blocked ? (
          <p className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">{blocked}</p>
        ) : (
          <div className="space-y-4 text-sm">
            {/* Lines */}
            <div className="overflow-x-auto rounded-lg border">
              <table className="w-full min-w-[34rem] text-sm">
                <thead className="bg-muted/50 text-xs text-muted-foreground">
                  <tr>
                    <th className="px-2 py-2 text-left font-medium">Item</th>
                    <th className="w-20 px-2 py-2 text-right font-medium">Qty</th>
                    <th className="w-24 px-2 py-2 text-right font-medium">Price</th>
                    <th className="w-20 px-2 py-2 text-right font-medium">Disc</th>
                    <th className="w-24 px-2 py-2 text-right font-medium">Total</th>
                    <th className="w-9" />
                  </tr>
                </thead>
                <tbody>
                  {lines.map((l) => {
                    const qn = num(l.quantity), p = num(l.unit_price), d = num(l.discount || "0");
                    const lt = qn > 0 && p >= 0 ? qn * p - (d || 0) + l.tax : 0;
                    const moved = l.product_id ? (qn || 0) - l.origQty : 0;
                    return (
                      <tr key={l.key} className={`border-t ${l.locked ? "bg-muted/40" : ""}`}>
                        <td className="px-2 py-1.5">
                          <span className="font-medium">{l.name}</span>
                          {l.locked && <span className="ml-1 inline-flex items-center gap-1 text-[11px] text-muted-foreground"><Lock className="h-3 w-3" /> clinic line</span>}
                          {!l.id && <span className="ml-1 text-[11px] font-medium text-emerald-700">new</span>}
                          {l.id && Math.abs(moved) > 0.0005 && (
                            <span className={`ml-1 text-[11px] ${moved > 0 ? "text-amber-700" : "text-emerald-700"}`}>{moved > 0 ? `+${qtyStr(moved)}` : qtyStr(moved)} qty</span>
                          )}
                        </td>
                        <td className="px-1 py-1"><Input aria-label={`Quantity of ${l.name}`} inputMode="decimal" disabled={l.locked} className="h-8 text-right tabular-nums" value={l.quantity}
                          onFocus={(e) => e.currentTarget.select()} onChange={(e) => setLine(l.key, { quantity: e.target.value.replace(/[^0-9.]/g, "") })} /></td>
                        <td className="px-1 py-1"><Input aria-label={`Price of ${l.name}`} inputMode="decimal" disabled={l.locked} className="h-8 text-right tabular-nums" value={l.unit_price}
                          onFocus={(e) => e.currentTarget.select()} onChange={(e) => setLine(l.key, { unit_price: e.target.value.replace(/[^0-9.]/g, "") })} /></td>
                        <td className="px-1 py-1"><Input aria-label={`Discount on ${l.name}`} inputMode="decimal" disabled={l.locked} className="h-8 text-right tabular-nums" value={l.discount}
                          onFocus={(e) => e.currentTarget.select()} onChange={(e) => setLine(l.key, { discount: e.target.value.replace(/[^0-9.]/g, "") })} /></td>
                        <td className="px-2 py-1.5 text-right font-semibold tabular-nums">{money(lt)}</td>
                        <td className="px-1 py-1">
                          <Button type="button" size="icon" variant="ghost" className="h-8 w-8 text-muted-foreground hover:text-destructive" disabled={l.locked}
                            aria-label={`Remove ${l.name}`} onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))}><Trash2 className="h-4 w-4" /></Button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Add */}
            <div className="flex flex-wrap items-start gap-2">
              <div className="relative min-w-0 flex-1">
                <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
                <Input className="h-9 pl-8" placeholder="Add a product…" value={q} onChange={(e) => setQ(e.target.value)} />
                {matches.length > 0 && (
                  <ul className="absolute z-20 mt-1 max-h-64 w-full overflow-y-auto rounded-md border bg-popover p-1 shadow-md">
                    {matches.map((p) => (
                      <li key={p.id}>
                        <button type="button" onClick={() => addProduct(p)} className="flex w-full items-center justify-between gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-muted">
                          <span className="truncate">{p.name.trim()}</span>
                          <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{money(Number(p.selling_price))} · {p.is_service ? "service" : `stock ${Number(p.stock_quantity)}`}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <Button type="button" variant="outline" size="sm" className="h-9"
                onClick={() => setLines((ls) => [...ls, { key: crypto.randomUUID(), product_id: null, name: "Delivery charge", quantity: "1", unit_price: "0", discount: "0", tax: 0, origQty: 0, locked: false }])}>
                <Plus className="h-4 w-4" /> Charge line
              </Button>
            </div>
            {lines.some((l) => !l.product_id && !l.id) && (
              <div className="space-y-1">
                {lines.filter((l) => !l.product_id && !l.id).map((l) => (
                  <Input key={l.key} className="h-8 text-sm" aria-label="Charge name" value={l.name} onChange={(e) => setLine(l.key, { name: e.target.value })} placeholder="Charge name (e.g. Delivery charge)" />
                ))}
              </div>
            )}

            {/* Totals + money */}
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5 rounded-lg bg-muted/40 p-3">
                <label className="flex items-center justify-between gap-2 text-muted-foreground">
                  <span>Bill discount</span>
                  <Input inputMode="decimal" className="h-8 w-28 text-right tabular-nums" value={discount}
                    onFocus={(e) => e.currentTarget.select()} onChange={(e) => setDiscount(e.target.value.replace(/[^0-9.]/g, ""))} />
                </label>
                <div className="flex justify-between text-muted-foreground"><span>Before</span><span className="tabular-nums">{money(Number(sale.total))}</span></div>
                <div className="flex items-baseline justify-between"><span className="font-medium">New total</span><span className="text-xl font-bold tabular-nums">{money(calc.total)}</span></div>
                <div className="flex justify-between text-muted-foreground"><span>Paid so far</span><span className="tabular-nums">{money(calc.paid)}</span></div>
              </div>
              <div className="space-y-2 rounded-lg border p-3">
                {calc.diff > 0.004 ? (
                  <>
                    <p className="font-medium">Customer pays <span className="tabular-nums">{money(calc.diff)}</span> more</p>
                    <div className="flex gap-2">
                      <select aria-label="Method" className="h-9 rounded-md border bg-background px-2 text-sm" value={collect.method} onChange={(e) => setCollect((c) => ({ ...c, method: e.target.value }))}>
                        {METHODS.map(([v, t]) => <option key={v} value={v}>{t}</option>)}
                      </select>
                      <Input aria-label="Amount taken now" inputMode="decimal" className="h-9 text-right tabular-nums" placeholder={calc.diff.toFixed(2)} value={collect.amount}
                        onChange={(e) => setCollect((c) => ({ ...c, amount: e.target.value.replace(/[^0-9.]/g, "") }))} />
                    </div>
                    {dueLeft > 0.004 && (
                      <p className={`text-xs ${dueBlocked ? "font-medium text-destructive" : "text-amber-700"}`}>
                        {dueBlocked ? `Due is closed for this customer — take the full ${money(calc.diff)}.` : `${money(dueLeft)} stays as due on this bill.`}
                      </p>
                    )}
                  </>
                ) : calc.diff < -0.004 ? (
                  <>
                    <p className="font-medium">Give back <span className="tabular-nums">{money(-calc.diff)}</span></p>
                    <select aria-label="Refund method" className="h-9 w-full rounded-md border bg-background px-2 text-sm" value={refundMethod} onChange={(e) => setRefundMethod(e.target.value)}>
                      {METHODS.map(([v, t]) => <option key={v} value={v}>{t}</option>)}
                      {sale.owner_id && <option value="credit">Store credit (keep for next bill)</option>}
                    </select>
                    {refundMethod === "cash" && <p className="text-xs text-muted-foreground">Cash comes out of today's open drawer shift.</p>}
                  </>
                ) : (
                  <p className="text-muted-foreground">No money changes hands.</p>
                )}
                <Input className="h-9" placeholder="Reason (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
              </div>
            </div>

            {calc.errors.length > 0 && (
              <ul className="list-disc space-y-0.5 rounded-md bg-destructive/10 px-6 py-2 text-xs text-destructive">
                {calc.errors.slice(0, 5).map((e) => <li key={e}>{e}</li>)}
              </ul>
            )}

            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => onOpenChange(false)} disabled={save.isPending}>Close</Button>
              <Button disabled={!canSave || save.isPending} onClick={() => setReview(true)}>Review &amp; save</Button>
            </div>
          </div>
        )}

        <AlertDialog open={review} onOpenChange={(v) => { if (!v && !save.isPending) setReview(false); }}>
          <AlertDialogContent className="max-w-lg">
            <AlertDialogHeader>
              <AlertDialogTitle>Save changes to {sale?.invoice_no}?</AlertDialogTitle>
              <AlertDialogDescription>Check once — this changes the bill, stock and money.</AlertDialogDescription>
            </AlertDialogHeader>
            {sale && (
              <div className="space-y-3 text-sm">
                <div className="flex items-baseline justify-between rounded-md bg-muted/40 p-2.5">
                  <span>Total</span>
                  <span className="tabular-nums"><span className="text-muted-foreground line-through">{money(Number(sale.total))}</span> → <b className="text-lg">{money(calc.total)}</b></span>
                </div>
                {calc.stock.length > 0 && (
                  <div className="rounded-md border p-2.5">
                    <p className="mb-1 text-xs font-medium text-muted-foreground">Stock</p>
                    <ul className="space-y-0.5 text-xs">
                      {calc.stock.map((s) => (
                        <li key={s.name} className="flex justify-between gap-2"><span>{s.name}</span>
                          <b className={s.d < 0 ? "text-destructive" : "text-emerald-700"}>{s.d > 0 ? "+" : ""}{qtyStr(s.d)}</b></li>
                      ))}
                    </ul>
                  </div>
                )}
                <div className="rounded-md border p-2.5 text-sm">
                  {calc.diff > 0.004 ? (
                    <>
                      {collectAmt > 0 && <p>Take now: <b>{money(collectAmt)}</b> by {METHODS.find((m) => m[0] === collect.method)?.[1]}</p>}
                      {dueLeft > 0.004 && <p className="text-amber-700">Due on the bill: <b>{money(dueLeft)}</b></p>}
                    </>
                  ) : calc.diff < -0.004 ? (
                    <p>Give back: <b>{money(-calc.diff)}</b> by {refundMethod === "credit" ? "store credit" : METHODS.find((m) => m[0] === refundMethod)?.[1]}</p>
                  ) : <p className="text-muted-foreground">No money changes hands.</p>}
                </div>
              </div>
            )}
            <AlertDialogFooter>
              <AlertDialogCancel disabled={save.isPending}>Go back</AlertDialogCancel>
              <AlertDialogAction disabled={save.isPending} onClick={(e) => { e.preventDefault(); save.mutate(); }}>
                {save.isPending ? "Saving…" : "Confirm & save"}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </DialogContent>
    </Dialog>
  );
}

/** Edit history of a sale (who changed what). */
export function SaleEditHistory({ saleId }: { saleId: string }) {
  const { data = [] } = useQuery({
    queryKey: ["sale-edits", saleId],
    queryFn: async () => {
      const { data, error } = await (supabase as any).from("sale_edits")
        .select("id,edited_at,total_before,total_after,before,after,settlement,note,edited_by")
        .eq("sale_id", saleId).order("edited_at");
      if (error) return [];
      return data as any[];
    },
  });
  if (!data.length) return null;
  return (
    <div className="rounded border border-amber-200 bg-amber-50/60 p-2 text-xs dark:bg-amber-950/20">
      <p className="mb-1 font-semibold text-amber-900 dark:text-amber-200">Edited {data.length} time{data.length > 1 ? "s" : ""}</p>
      <ul className="space-y-1.5">
        {data.map((e) => {
          const b = new Map<string, any>((e.before?.items ?? []).map((i: any) => [i.id, i]));
          const a = new Map<string, any>((e.after?.items ?? []).map((i: any) => [i.id, i]));
          const changes: string[] = [];
          for (const [id, o] of b) {
            const n = a.get(id);
            if (!n) changes.push(`removed ${o.name}`);
            else if (Math.abs(Number(n.quantity) - Number(o.quantity)) > 0.0005 || Math.abs(Number(n.unit_price) - Number(o.unit_price)) > 0.004)
              changes.push(`${o.name} ${Number(o.quantity)}×${Number(o.unit_price)} → ${Number(n.quantity)}×${Number(n.unit_price)}`);
          }
          for (const [id, n] of a) if (!b.has(id)) changes.push(`added ${n.name} ×${Number(n.quantity)}`);
          if (Math.abs(Number(e.before?.discount ?? 0) - Number(e.after?.discount ?? 0)) > 0.004) changes.push(`discount ${Number(e.before?.discount ?? 0)} → ${Number(e.after?.discount ?? 0)}`);
          const s = e.settlement ?? {};
          return (
            <li key={e.id}>
              <span className="text-muted-foreground">{new Date(e.edited_at).toLocaleString("en-GB", { timeZone: "Asia/Dhaka", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })}</span>
              {" · "}<b>{money(Number(e.total_before))} → {money(Number(e.total_after))}</b>
              {Number(s.collected) > 0 && <> · took {money(Number(s.collected))}</>}
              {Number(s.refund) > 0 && <> · refunded {money(Number(s.refund))} ({s.refund_method})</>}
              {changes.length > 0 && <span className="block text-muted-foreground">{changes.join("; ")}</span>}
              {e.note && <span className="block italic">“{e.note}”</span>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
