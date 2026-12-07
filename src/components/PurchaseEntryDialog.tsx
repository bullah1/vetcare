// New purchase invoice — keyboard-first entry.
//
// Flow: search → Enter picks the product → Qty → Enter → Unit price (or Tab to
// Total) → Enter adds the line → focus returns to search. Ctrl+Enter saves.
// Saving still goes through the existing create_purchase_invoice RPC, which does
// stock and batches in one database transaction. Purchases are stock only:
// no payment or supplier due is recorded (accounts are kept separately).
import { BusinessBadge } from "@/components/BusinessBadge";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import { AlertTriangle, ChevronDown, ChevronRight, Keyboard, Lock, Plus, Trash2, Upload } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { PurchaseImportDialog, type ImportedLine } from "@/components/PurchaseImportDialog";
import { PurchaseItemSearch, type SearchProduct } from "@/components/PurchaseItemSearch";
import { todayDhaka } from "@/lib/sales-ledger";
import { cn } from "@/lib/utils";
import {
  averageCost, chargeSharesFixed, exactUnitPrice, fmtField, invoiceTotals, landedUnitCost, lineAmounts, lineError, num, onQuantity, onTotal, onUnitPrice,
  type AmountKind, type LineInput,
} from "@/lib/purchase-calc";

export type EntryProduct = SearchProduct & { selling_price: number; no_stock?: boolean | null };
export type EntrySupplier = { id: string; name: string; phone: string | null; balance_due: number; business?: string | null };

/** An existing purchase opened for editing. */
export type EditPurchase = {
  id: string; invoice_no: string; supplier_id: string | null; supplier_invoice_no: string | null; invoice_date: string;
  discount: number; vat: number; freight: number; notes: string | null; stock_only: boolean; paid: number;
  pending_receipt?: boolean | null;
  /** Products sold since this purchase came in: their lines cannot be changed or removed. */
  locked?: string[];
  items: { product_id: string; quantity: number; discount: number; line_total: number; batch_no: string | null; expiry_date: string | null; no_stock?: boolean; freight_fixed?: number | null }[];
};

type Row = LineInput & {
  key: string;
  product_id: string;
  new_selling_price: string;
  batch_no: string;
  expiry_date: string;
  /** Amount only — this line does not add stock (Bulk / Mixed goods). */
  no_stock: boolean;
  /** Courier typed for this line; "" = its share of the courier total by amount %. */
  freight: string;
  open?: boolean;
  /** Sold since the purchase: kept exactly as it is. */
  locked?: boolean;
};

/** Cost preview of a line: its courier share, landed unit cost and the new average. */
/** Per line: share = courier for the whole line; buy / courierEach / landed are per unit. */
type CostInfo = { share: number; buy: number; courierEach: number; landed: number; avg: number | null; jump: number | null };

const money = (n: number) => `৳${Number(n || 0).toLocaleString("en-BD", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const qtyFmt = (n: number) => Number(n || 0).toLocaleString("en-BD", { maximumFractionDigits: 2 });
let keySeq = 0;
const newKey = () => `r${++keySeq}`;
const emptyLine = (): LineInput => ({ quantity: "", unit_price: "", total: "", source: "unit", disc_value: "", disc_kind: "amt" });

/** Focus now (not on the next frame) and select the value so typing replaces it —
 *  fast typists and barcode scanners send the next key immediately. */
const focusSelect = (el: HTMLInputElement | null) => { el?.focus(); el?.select(); };

export function PurchaseEntryDialog({
  open, onOpenChange, suppliers, products, onCreated, startWithUpload = false, refreshProducts, refreshSuppliers, editing, page = false,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  suppliers: EntrySupplier[];
  products: EntryProduct[];
  onCreated: (created?: { id: string; invoice_no?: string }) => void;
  startWithUpload?: boolean;
  refreshProducts: () => Promise<unknown>;
  refreshSuppliers?: () => Promise<unknown>;
  /** Show as a full page (inline) instead of a popup. */
  page?: boolean;
  /** Open an existing purchase to change it (same invoice number; stock moves by the difference). */
  editing?: EditPurchase | null;
}) {
  const [uploadOpen, setUploadOpen] = useState(startWithUpload && !editing);
  // Product not found while typing: create it here, then pick it into the line.
  const [quickName, setQuickName] = useState<string | null>(null);
  const [quickSupplier, setQuickSupplier] = useState(false);
  const [pendingPick, setPendingPick] = useState<string | null>(null);
  const [supplierId, setSupplierId] = useState(editing?.supplier_id ?? "");
  const [supplierInvoiceNo, setSupplierInvoiceNo] = useState(editing?.supplier_invoice_no ?? "");
  const [invoiceDate, setInvoiceDate] = useState(editing?.invoice_date ?? todayDhaka());
  const [notes, setNotes] = useState(editing?.notes ?? "");
  // Goods not in yet: the purchase is recorded, but its stock is added only when "Stock received" is pressed.
  const [notYet, setNotYet] = useState(!!editing?.pending_receipt);
  const [rows, setRows] = useState<Row[]>(() => (editing?.items ?? []).map((it) => {
    // Rebuild the line from its saved total, so the exact unit price comes back.
    const disc = Number(it.discount) || 0;
    const gross = Number(it.line_total) + disc;
    const p = products.find((x) => x.id === it.product_id);
    return {
      ...onTotal({ ...emptyLine(), quantity: fmtField(Number(it.quantity), 2) }, fmtField(gross, 2)),
      disc_value: disc ? fmtField(disc, 2) : "", disc_kind: "amt" as AmountKind,
      key: newKey(), product_id: it.product_id,
      new_selling_price: p?.selling_price ? String(p.selling_price) : "",
      batch_no: it.batch_no ?? "", expiry_date: it.expiry_date ?? "",
      no_stock: !!it.no_stock || !!p?.no_stock,
      freight: it.freight_fixed != null ? fmtField(Number(it.freight_fixed), 2) : "",
      locked: !!editing?.locked?.includes(it.product_id),
    };
  }));

  // Totals inputs
  const amt = (n?: number) => (Number(n) ? fmtField(Number(n), 2) : "");
  const [discValue, setDiscValue] = useState(amt(editing?.discount));
  const [discKind, setDiscKind] = useState<AmountKind>("amt");
  const [vatValue, setVatValue] = useState(amt(editing?.vat));
  const [vatKind, setVatKind] = useState<AmountKind>("amt");
  const [charges, setCharges] = useState(amt(editing?.freight));

  // Entry bar
  const [entryProduct, setEntryProduct] = useState<EntryProduct | null>(null);
  const [entry, setEntry] = useState<LineInput>(emptyLine());
  const [entryError, setEntryError] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const qtyRef = useRef<HTMLInputElement>(null);
  const totalRef = useRef<HTMLInputElement>(null);
  const unitRef = useRef<HTMLInputElement>(null);
  const saving = useRef(false);

  const productById = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);

  // Courier typed on lines. With the courier total empty, the total is their sum.
  const fixedList = useMemo(() => rows.map((r) => (r.freight.trim() === "" ? null : num(r.freight))), [rows]);
  const fixedSum = fixedList.reduce<number>((s, v) => s + (v ?? 0), 0);
  const chargesEff = charges.trim() === "" ? (fixedSum > 0 ? fmtField(fixedSum, 2) : "") : charges;
  const courierError = fixedSum > (num(chargesEff) ?? 0) + 0.005
    ? `Courier on the lines (${money(fixedSum)}) is more than the courier total (${money(num(chargesEff) ?? 0)}).`
    : rows.some((r) => r.freight.trim() !== "" && num(r.freight) === null) ? "Courier on a line must be a number of 0 or more." : null;
  const totals = useMemo(
    () => invoiceTotals(rows, { overall_disc_value: discValue, overall_disc_kind: discKind, vat_value: vatValue, vat_kind: vatKind, charges: chargesEff }),
    [rows, discValue, discKind, vatValue, vatKind, chargesEff],
  );
  const dirty = editing ? true : rows.length > 0 || !!entryProduct;

  // Courier / additional charges split by line amount, landed cost and the
  // weighted average each product will get (same maths as the server).
  // When editing, the shelf stock still includes this purchase's old lines.
  const costInfo = useMemo(() => {
    const finals = rows.map((r) => lineAmounts(r).final);
    const shares = chargeSharesFixed(finals, totals.charges, fixedList);
    const oldQty = new Map<string, number>();
    for (const it of editing?.items ?? []) if (!it.no_stock) oldQty.set(it.product_id, (oldQty.get(it.product_id) ?? 0) + Number(it.quantity));
    const map = new Map<string, CostInfo>();
    rows.forEach((r, i) => {
      const q = num(r.quantity) ?? 0;
      const landed = landedUnitCost(finals[i], shares[i], q);
      const p = productById.get(r.product_id);
      let avg: number | null = null;
      if (!r.no_stock && p) {
        const onShelf = Number(p.stock_quantity) - (oldQty.get(r.product_id) ?? 0);
        avg = averageCost(onShelf, Number(p.purchase_price), q, landed);
      }
      const last = Number(p?.purchase_price) || 0;
      const jump = last > 0 && landed > 0 ? ((landed - last) / last) * 100 : null;
      map.set(r.key, { share: shares[i], buy: q > 0 ? finals[i] / q : 0, courierEach: q > 0 ? shares[i] / q : 0, landed, avg, jump });
    });
    return map;
  }, [rows, totals.charges, productById, editing, fixedList]);

  // ---------- entry bar ----------
  useEffect(() => {
    if (!pendingPick) return;
    const found = productById.get(pendingPick);
    if (found) { setPendingPick(null); pickProduct(found as unknown as SearchProduct); }
  }, [pendingPick, productById]);

  const pickProduct = (p: SearchProduct) => {
    const full = productById.get(p.id);
    if (!full) return;
    const price = Number(full.purchase_price) || 0;
    // Commit now so the quantity box is enabled and filled before we focus it.
    flushSync(() => {
      setEntryProduct(full);
      setEntryError(null);
      setEntry({ ...emptyLine(), quantity: "1", unit_price: price ? fmtField(price, 4) : "", total: price ? fmtField(price, 2) : "", source: "unit" });
    });
    focusSelect(qtyRef.current);
  };

  // Clicking Qty / price before choosing a product: go to the search box.
  const pickFirst = () => {
    toast.info("Choose a product first");
    focusSelect(searchRef.current);
  };

  const cancelEntry = () => {
    flushSync(() => {
      setEntryProduct(null);
      setEntry(emptyLine());
      setEntryError(null);
    });
    focusSelect(searchRef.current);
  };

  const addEntry = () => {
    if (!entryProduct) { focusSelect(searchRef.current); return; }
    const err = lineError(entry);
    if (err) {
      setEntryError(err);
      focusSelect(err.startsWith("Enter a quantity") ? qtyRef.current : entry.source === "total" ? totalRef.current : unitRef.current);
      return;
    }
    const p = entryProduct;
    flushSync(() => setRows((prev) => {
      // Same product at the same price with nothing else set → add to that line.
      const i = prev.findIndex((r) => r.product_id === p.id && !r.batch_no && !r.expiry_date && !r.disc_value
        && Math.abs(exactUnitPrice(r) - exactUnitPrice(entry)) < 1e-9);
      if (i >= 0) {
        const r = prev[i];
        const q = (num(r.quantity) ?? 0) + (num(entry.quantity) ?? 0);
        const merged = r.source === "total"
          ? onTotal({ ...r, quantity: fmtField(q, 2) }, fmtField((num(r.total) ?? 0) + (num(entry.total) ?? 0), 2))
          : onQuantity(r, fmtField(q, 2));
        return prev.map((x, j) => (j === i ? { ...x, ...merged } : x));
      }
      return [...prev, {
        ...entry, key: newKey(), product_id: p.id,
        new_selling_price: p.selling_price ? String(p.selling_price) : "", batch_no: "", expiry_date: "",
        no_stock: !!p.no_stock, freight: "",
      }];
    }));
    flushSync(() => {
      setEntryProduct(null);
      setEntry(emptyLine());
      setEntryError(null);
    });
    focusSelect(searchRef.current);
  };

  const entryKeys = (field: "qty" | "total" | "unit") => (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      if (e.ctrlKey || e.metaKey) return; // Ctrl+Enter is handled by the window (save)
      if (field === "qty") {
        if (lineError({ ...entry, unit_price: "0", source: "unit" })) { setEntryError("Enter a quantity above 0"); focusSelect(qtyRef.current); return; }
        setEntryError(null);
        focusSelect(unitRef.current);
      } else addEntry();
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      cancelEntry();
    }
  };

  // ---------- table ----------
  const updateRow = (key: string, fn: (r: Row) => Row) => setRows((prev) => prev.map((r) => (r.key === key ? fn(r) : r)));
  const removeRow = (key: string) => setRows((prev) => prev.filter((r) => r.key !== key || r.locked));
  // Locked (sold) lines never change.
  const updateRowSafe = (key: string, fn: (r: Row) => Row) => setRows((prev) => prev.map((r) => (r.key === key && !r.locked ? fn(r) : r)));

  const applyUpload = async (lines: ImportedLine[], created: number) => {
    if (created) await refreshProducts();
    setRows((prev) => [
      ...prev,
      ...lines.map((l): Row => ({
        ...onUnitPrice({ ...emptyLine(), quantity: l.quantity }, l.purchase_price),
        disc_value: Number(l.discount) ? l.discount : "",
        disc_kind: "amt",
        key: newKey(), product_id: l.product_id,
        new_selling_price: l.new_selling_price, batch_no: l.batch_no, expiry_date: l.expiry_date,
        no_stock: !!productById.get(l.product_id)?.no_stock,
        freight: l.freight && num(l.freight) !== null ? l.freight : "",
      })),
    ]);
  };

  // ---------- save ----------
  /** Checks the form; throws a readable error. */
  const validate = () => {
    if (rows.length === 0) throw new Error("Add at least one product");
    const bad = rows.find((r) => lineError(r));
    if (bad) {
      updateRow(bad.key, (r) => ({ ...r, open: true }));
      throw new Error(`${productById.get(bad.product_id)?.name ?? "A line"}: ${lineError(bad)}`);
    }
    if ([discValue, vatValue, charges].some((v) => v.trim() !== "" && num(v) === null)) {
      throw new Error("Discount, VAT and charges must be numbers of 0 or more");
    }
    if (courierError) throw new Error(courierError);
  };

  const create = useMutation({
    mutationFn: async () => {
      validate();

      const items = rows.map((r) => ({
        product_id: r.product_id,
        quantity: num(r.quantity),
        purchase_price: exactUnitPrice(r),
        discount: lineAmounts(r).discount,
        new_selling_price: num(r.new_selling_price),
        batch_no: r.batch_no.trim() || null,
        expiry_date: r.expiry_date || null,
        // Older databases ignore it (everything adds stock there).
        ...(r.no_stock ? { no_stock: true } : {}),
        // Courier fixed for this line (needs the line-courier SQL; older databases split it by amount).
        ...(r.freight.trim() !== "" ? { freight: num(r.freight) } : {}),
      }));

      if (editing) {
        const { data, error } = await supabase.rpc("update_purchase_invoice" as any, {
          _invoice_id: editing.id,
          _supplier_id: supplierId || null,
          _supplier_invoice_no: supplierInvoiceNo.trim() || null,
          _invoice_date: invoiceDate,
          _items: items,
          _discount: totals.overallDiscount,
          _vat: totals.vat,
          _freight: totals.charges,
          _notes: notes.trim() || null,
        });
        if (error) {
          if (/update_purchase_invoice|PGRST202|schema cache/i.test(`${error.message} ${(error as any).code ?? ""}`)) {
            throw new Error("Run the purchase edit SQL in Supabase first, then save again. Nothing was changed.");
          }
          throw error;
        }
        return data as any;
      }

      const { data, error } = await supabase.rpc("create_purchase_invoice" as any, {
        _supplier_id: supplierId || null,
        _supplier_invoice_no: supplierInvoiceNo.trim() || null,
        _invoice_date: invoiceDate,
        _items: items,
        _discount: totals.overallDiscount,
        _vat: totals.vat,
        _freight: totals.charges,
        _paid: 0,
        _payment_method: "cash" as any,
        _notes: notes.trim() || null,
        // Goods into stock only: no payment, cash or supplier due (accounts are kept separately).
        _stock_only: true,
        _pending: notYet,
      });
      if (error) {
        if (/create_purchase_invoice|_stock_only|PGRST202|schema cache/i.test(`${error.message} ${(error as any).code ?? ""}`)) {
          throw new Error("Run the new purchase SQL (stock only) in Supabase first, then save again. Nothing was saved.");
        }
        throw error;
      }
      return data as any;
    },
    onSuccess: (data) => {
      toast.success(editing ? `Purchase ${editing.invoice_no} updated` : `Purchase ${data?.invoice_no ?? ""} saved`);
      onCreated(data ? { id: data.id, invoice_no: data.invoice_no } : undefined);
      onOpenChange(false);
    },
    onError: (e: any) => toast.error(e?.message ?? "Could not save the purchase"),
  });

  // "Is everything right?" — shown before every save.
  const [reviewOpen, setReviewOpen] = useState(false);
  const save = () => {
    if (saving.current || create.isPending || reviewOpen) return;
    try { validate(); } catch (e: any) { toast.error(e?.message ?? "Check the purchase"); return; }
    setReviewOpen(true);
  };
  const confirmSave = () => {
    // One save at a time, even with a double-click or a held Ctrl+Enter.
    if (saving.current || create.isPending) return;
    setReviewOpen(false);
    saving.current = true;
    create.mutate(undefined, { onSettled: () => { saving.current = false; } });
  };

  // What the review shows: each line, stock change (edit) and warnings.
  const review = useMemo(() => {
    if (!reviewOpen) return null;
    const oldQty = new Map<string, number>();
    for (const it of editing?.items ?? []) if (!it.no_stock) oldQty.set(it.product_id, (oldQty.get(it.product_id) ?? 0) + Number(it.quantity));
    const newQty = new Map<string, number>();
    const lines = rows.map((r) => {
      const p = productById.get(r.product_id);
      const q = num(r.quantity) ?? 0;
      if (!r.no_stock) newQty.set(r.product_id, (newQty.get(r.product_id) ?? 0) + q);
      const c = costInfo.get(r.key);
      const sell = Number(num(r.new_selling_price) ?? p?.selling_price ?? 0);
      const warn: string[] = [];
      if (c?.jump != null && Math.abs(c.jump) >= 20) warn.push(`cost ${c.jump > 0 ? "+" : ""}${Math.round(c.jump)}% vs last`);
      if (c && sell > 0 && c.landed > sell) warn.push("cost above selling price");
      if (p && !(sell > 0)) warn.push("no selling price");
      const a = lineAmounts(r);
      return { key: r.key, name: p?.name?.trim() ?? "Unknown product", unit: p?.unit ?? "", q, unitPrice: q > 0 ? a.final / q : 0, final: a.final, noStock: r.no_stock, locked: !!r.locked, warn };
    });
    const changes: { name: string; d: number }[] = [];
    if (editing && !editing.pending_receipt) {
      for (const id of new Set([...oldQty.keys(), ...newQty.keys()])) {
        const d = (newQty.get(id) ?? 0) - (oldQty.get(id) ?? 0);
        if (Math.abs(d) > 0.0005) changes.push({ name: productById.get(id)?.name?.trim() ?? "Product", d });
      }
    }
    return { lines, changes, warnings: lines.filter((l) => l.warn.length).length };
  }, [reviewOpen, rows, editing, productById, costInfo]);

  const requestClose = (v: boolean) => {
    if (v) return onOpenChange(true);
    if (create.isPending) return;
    // Page mode: Back keeps the unfinished purchase (it is still here when you come back).
    if (page) return onOpenChange(false);
    if (dirty && !confirm(editing ? "Close without saving? Your changes will be lost." : "Close without saving? The products you added will be lost.")) return;
    onOpenChange(false);
  };

  const entryProductLabel = entryProduct
    ? [entryProduct.sku && `SKU ${entryProduct.sku}`, entryProduct.unit, `Stock ${qtyFmt(entryProduct.stock_quantity)}`, `Last cost ৳${qtyFmt(entryProduct.purchase_price)}`].filter(Boolean).join("   ")
    : null;

  const TitleEl = page ? "h2" : DialogTitle;
  const DescEl = page ? "p" : DialogDescription;
  const shortcuts = (e: KeyboardEvent<HTMLElement>) => {
    if ((e.ctrlKey || e.metaKey) && (e.key === "Enter" || e.key.toLowerCase() === "s")) { e.preventDefault(); save(); }
    else if (e.key === "F2") { e.preventDefault(); focusSelect(searchRef.current); }
  };
  useEffect(() => {
    if (page && !startWithUpload) requestAnimationFrame(() => focusSelect(searchRef.current));
  }, [page]);
  const bodyEl = (
    <>        {/* Header: supplier + invoice details */}
        <div className="border-b px-4 py-3 pr-12 sm:px-5">
          {page && <Button variant="ghost" size="sm" className="mb-1 -ml-2" onClick={() => requestClose(false)}>← Back to purchases</Button>}
          <TitleEl className="text-lg font-semibold">{editing ? `Edit purchase ${editing.invoice_no}` : "New purchase"}</TitleEl>
          <DescEl className="sr-only">Add products with the keyboard and save the purchase invoice.</DescEl>
          <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,160px)]">
            <div className="col-span-2 min-w-0 sm:col-span-1">
              <Select value={supplierId} onValueChange={(v) => { if (v === "__new__") setQuickSupplier(true); else setSupplierId(v); }}>
                <SelectTrigger className="h-9" aria-label="Supplier"><SelectValue placeholder="Supplier (optional)" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="__new__">➕ New supplier</SelectItem>
                  {suppliers.map((s) => (
                    <SelectItem key={s.id} value={s.id}>
                      <span className="inline-flex items-center gap-2">{s.name}{s.business !== undefined && <BusinessBadge biz={s.business} />}</span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <Input className="h-9" value={supplierInvoiceNo} onChange={(e) => setSupplierInvoiceNo(e.target.value)} placeholder="Supplier invoice no." aria-label="Supplier invoice number" />
            <Input className="h-9" type="date" value={invoiceDate} onChange={(e) => setInvoiceDate(e.target.value)} aria-label="Invoice date" />
          </div>
        </div>

        {/* Entry bar */}
        <div className="border-b bg-muted/40 px-4 py-3 sm:px-5">
          <div className="grid grid-cols-3 gap-2 md:grid-cols-[minmax(0,1fr)_96px_140px_140px_auto]">
            <PurchaseItemSearch
              ref={searchRef}
              className="col-span-3 md:col-span-1"
              products={products}
              onPick={pickProduct}
              onNoMatch={(q) => setQuickName(q)}
            />
            <EntryField label="Qty" suffix={entryProduct?.unit ?? undefined} onEmptyClick={entryProduct ? undefined : pickFirst}>
              <input ref={qtyRef} inputMode="decimal" disabled={!entryProduct} value={entry.quantity}
                onChange={(e) => { setEntryError(null); setEntry((l) => onQuantity(l, e.target.value)); }}
                onKeyDown={entryKeys("qty")} onFocus={(e) => e.currentTarget.select()} className={entryInput} aria-label="Quantity" />
            </EntryField>
            <EntryField label="Unit price ৳" active={entry.source === "unit" && !!entryProduct} onEmptyClick={entryProduct ? undefined : pickFirst}>
              <input ref={unitRef} inputMode="decimal" disabled={!entryProduct} value={entry.unit_price}
                onChange={(e) => { setEntryError(null); setEntry((l) => onUnitPrice(l, e.target.value)); }}
                onKeyDown={entryKeys("unit")} onFocus={(e) => e.currentTarget.select()} className={entryInput} aria-label="Per unit purchase price" />
            </EntryField>
            <EntryField label="Total ৳" active={entry.source === "total" && !!entryProduct} onEmptyClick={entryProduct ? undefined : pickFirst}>
              <input ref={totalRef} inputMode="decimal" disabled={!entryProduct} value={entry.total}
                onChange={(e) => { setEntryError(null); setEntry((l) => onTotal(l, e.target.value)); }}
                onKeyDown={entryKeys("total")} onFocus={(e) => e.currentTarget.select()} className={entryInput} aria-label="Total purchase amount" />
            </EntryField>
            <Button type="button" className="col-span-3 h-11 md:col-span-1" disabled={!entryProduct} onClick={addEntry}>
              <Plus className="h-4 w-4" /> Add
            </Button>
          </div>
          <div className="mt-2 flex min-h-5 flex-wrap items-center justify-between gap-x-4 gap-y-1 text-xs">
            {entryProduct ? (
              <p className="min-w-0 truncate">
                <span className="font-medium">{entryProduct.name}</span>
                <span className="ml-3 text-muted-foreground">{entryProductLabel}</span>
                {entryError && <span className="ml-3 font-medium text-destructive">{entryError}</span>}
              </p>
            ) : (
              <p className="hidden items-center gap-1.5 text-muted-foreground md:flex">
                <Keyboard className="h-3.5 w-3.5" />
                <Kbd>↑</Kbd><Kbd>↓</Kbd> choose, <Kbd>Enter</Kbd> next field, <Kbd>Enter</Kbd> on a price adds the line, <Kbd>Esc</Kbd> cancel, <Kbd>Ctrl</Kbd>+<Kbd>Enter</Kbd> save
              </p>
            )}
            <div className="flex items-center gap-4">
              <button type="button" onClick={() => setQuickName("")} className="inline-flex items-center gap-1 font-medium text-primary underline-offset-2 hover:underline">
                <Plus className="h-3.5 w-3.5" /> New product
              </button>
              <button type="button" onClick={() => setUploadOpen(true)} className="inline-flex items-center gap-1 text-muted-foreground underline-offset-2 hover:text-foreground hover:underline">
                <Upload className="h-3.5 w-3.5" /> Upload Excel / CSV
              </button>
            </div>
          </div>
        </div>

        {/* Lines */}
        <div className="shrink-0 overflow-x-auto md:min-h-0 md:flex-1 md:shrink md:overflow-auto">
          {rows.length === 0 ? (
            <div className="flex min-h-32 items-center md:h-full justify-center px-6 py-10 text-center text-sm text-muted-foreground">
              No products yet. Search above, or upload the supplier&apos;s Excel list.
            </div>
          ) : (
            <table className="w-full min-w-[860px] text-sm">
              <thead className="sticky top-0 z-10 bg-background text-xs text-muted-foreground shadow-[0_1px_0_var(--border)]">
                <tr>
                  <th className="w-8 py-2 pl-4 text-left font-medium">#</th>
                  <th className="py-2 text-left font-medium">Product</th>
                  <th className="w-16 py-2 text-left font-medium">Unit</th>
                  <th className="w-24 py-2 text-right font-medium">Qty</th>
                  <th className="w-28 py-2 text-right font-medium">Unit price</th>
                  <th className="w-28 py-2 text-right font-medium">Total</th>
                  <th className="w-36 py-2 text-right font-medium">Item discount</th>
                  <th className="w-24 py-2 text-right font-medium" title="Courier for this product. Empty = its share of the courier total by amount.">Courier</th>
                  <th className="w-28 py-2 text-right font-medium">Final</th>
                  <th className="w-20 py-2 pr-4" />
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => {
                  const p = productById.get(r.product_id);
                  const a = lineAmounts(r);
                  const err = lineError(r);
                  return (
                    <RowView key={r.key} r={r} i={i} p={p} a={a} err={err} cost={costInfo.get(r.key)}
                      onChange={(fn) => updateRowSafe(r.key, fn)} onRemove={() => removeRow(r.key)} />
                  );
                })}
              </tbody>
            </table>
          )}
        </div>

        {/* Totals + payment */}
        <div className="grid gap-4 border-t bg-muted/30 px-4 py-3 sm:px-5 md:grid-cols-[minmax(0,1fr)_minmax(0,420px)]">
          <div className="flex min-w-0 flex-col gap-2">
            <div className="text-xs text-muted-foreground">
              {rows.length} line{rows.length === 1 ? "" : "s"}, {qtyFmt(rows.reduce((s, r) => s + (num(r.quantity) ?? 0), 0))} items
            </div>
            <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} placeholder="Notes (optional)" className="min-h-0 resize-none text-sm" />
          </div>
          <div className="space-y-1.5 text-sm">
            <TotalLine label="Gross subtotal" value={money(totals.gross)} />
            <TotalLine label="Item discount" value={totals.itemDiscount ? `− ${money(totals.itemDiscount)}` : money(0)} muted />
            <AmountLine label="Overall discount" value={discValue} kind={discKind} onValue={setDiscValue} onKind={setDiscKind} result={totals.overallDiscount ? `− ${money(totals.overallDiscount)}` : money(0)} />
            <AmountLine label="VAT / tax" value={vatValue} kind={vatKind} onValue={setVatValue} onKind={setVatKind} result={money(totals.vat)} />
            <AmountLine label="Courier / other charges" value={charges} onValue={setCharges} result={money(totals.charges)} placeholder={charges.trim() === "" && fixedSum > 0 ? fmtField(fixedSum, 2) : undefined} />
            {courierError
              ? <p className="text-right text-[11px] font-medium text-destructive">{courierError}</p>
              : totals.charges > 0 && <p className="text-right text-[11px] text-muted-foreground">
                  {fixedSum > 0 ? `${money(fixedSum)} set on lines · rest split by amount %` : "Split over the products by amount % and added to their cost"} — see each line.
                </p>}
            <div className="flex items-baseline justify-between border-t pt-2">
              <span className="font-semibold">Purchase total</span>
              <span className="text-2xl font-bold tabular-nums">{money(totals.net)}</span>
            </div>
            {!editing && (
              <label className="flex items-start gap-2 rounded-md border px-2.5 py-2 text-sm cursor-pointer">
                <input type="checkbox" className="mt-0.5 h-4 w-4" checked={notYet} onChange={(e) => setNotYet(e.target.checked)} />
                <span>
                  <span className="font-medium">Goods not received yet</span>
                  <span className="block text-xs text-muted-foreground">No stock now. Press "Stock received" on the purchase list when the goods arrive.</span>
                </span>
              </label>
            )}
            <p className="rounded-md bg-muted/60 px-2.5 py-1.5 text-xs text-muted-foreground">
              {editing
                ? <>Saving changes stock by the difference only (same invoice number).{!editing.stock_only && Number(editing.paid) > 0 ? ` Paid ${money(Number(editing.paid))} stays; the supplier due is recalculated.` : ""}</>
                : notYet
                  ? "Pending: the purchase is recorded now, but products go into stock only when it is marked received."
                  : "Stock only: products go into stock (\"No stock\" lines record the amount only). Cost = weighted average. No payment, cash or supplier due is recorded."}
            </p>
            <div className="flex gap-2 pt-1">
              <Button type="button" variant="outline" className="flex-1" onClick={() => requestClose(false)} disabled={create.isPending}>Cancel</Button>
              <Button type="button" className="flex-[2]" onClick={save} disabled={create.isPending || rows.length === 0}>
                {create.isPending ? "Saving…" : <>{editing ? "Save changes" : "Save purchase"} <span className="ml-1 hidden text-xs opacity-75 sm:inline">Ctrl+Enter</span></>}
              </Button>
            </div>
          </div>
        </div>

        <AlertDialog open={reviewOpen} onOpenChange={(v) => { if (!v) setReviewOpen(false); }}>
          <AlertDialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
            <AlertDialogHeader>
              <AlertDialogTitle>{editing ? `Save changes to ${editing.invoice_no}?` : "Save this purchase?"}</AlertDialogTitle>
              <AlertDialogDescription>Check everything once — supplier, products, quantities and prices.</AlertDialogDescription>
            </AlertDialogHeader>
            {review && (
              <div className="space-y-3 text-sm">
                <div className="grid grid-cols-2 gap-x-4 gap-y-1 rounded-md border bg-muted/40 p-2.5 sm:grid-cols-3">
                  <div><span className="block text-xs text-muted-foreground">Supplier</span><b>{suppliers.find((s) => s.id === supplierId)?.name ?? "— none —"}</b></div>
                  <div><span className="block text-xs text-muted-foreground">Supplier invoice no.</span><b>{supplierInvoiceNo.trim() || "—"}</b></div>
                  <div><span className="block text-xs text-muted-foreground">Date</span><b>{invoiceDate}</b></div>
                </div>
                <div className="overflow-x-auto rounded-md border">
                  <table className="w-full text-xs">
                    <thead className="bg-muted/60 text-muted-foreground">
                      <tr><th className="px-2 py-1.5 text-left font-medium">#</th><th className="px-2 py-1.5 text-left font-medium">Product</th>
                        <th className="px-2 py-1.5 text-right font-medium">Qty</th><th className="px-2 py-1.5 text-right font-medium">Unit</th><th className="px-2 py-1.5 text-right font-medium">Amount</th></tr>
                    </thead>
                    <tbody>
                      {review.lines.map((l, i) => (
                        <tr key={l.key} className={cn("border-t", l.warn.length > 0 && "bg-amber-50 dark:bg-amber-950/20")}>
                          <td className="px-2 py-1.5 tabular-nums text-muted-foreground">{i + 1}</td>
                          <td className="px-2 py-1.5">
                            <span className="font-medium">{l.name}</span>
                            {l.noStock && <span className="ml-1 text-[10px] text-amber-700">(no stock)</span>}
                            {l.locked && <span className="ml-1 text-[10px] text-muted-foreground">🔒 sold — unchanged</span>}
                            {l.warn.length > 0 && <span className="block text-[11px] font-medium text-amber-700">⚠ {l.warn.join(" · ")}</span>}
                          </td>
                          <td className="px-2 py-1.5 text-right tabular-nums">{qtyFmt(l.q)} {l.unit}</td>
                          <td className="px-2 py-1.5 text-right tabular-nums">{money(l.unitPrice)}</td>
                          <td className="px-2 py-1.5 text-right font-semibold tabular-nums">{money(l.final)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {editing && !editing.pending_receipt && (
                  <div className="rounded-md border p-2.5">
                    <p className="mb-1 text-xs font-medium text-muted-foreground">Stock change</p>
                    {review.changes.length === 0
                      ? <p className="text-xs text-muted-foreground">No stock changes — only prices / details.</p>
                      : <ul className="space-y-0.5 text-xs">{review.changes.map((c) => (
                          <li key={c.name} className="flex justify-between gap-2"><span>{c.name}</span>
                            <b className={c.d < 0 ? "text-destructive" : "text-emerald-700"}>{c.d > 0 ? "+" : ""}{qtyFmt(c.d)}</b></li>))}</ul>}
                  </div>
                )}
                <div className="space-y-1 rounded-md border p-2.5">
                  <TotalLine label={`${review.lines.length} lines · ${qtyFmt(review.lines.reduce((t, l) => t + l.q, 0))} items`} value={money(totals.gross)} />
                  {totals.itemDiscount + totals.overallDiscount > 0 && <TotalLine label="Discount" value={`− ${money(totals.itemDiscount + totals.overallDiscount)}`} muted />}
                  {totals.vat > 0 && <TotalLine label="VAT / tax" value={money(totals.vat)} muted />}
                  {totals.charges > 0 && <TotalLine label="Courier / charges" value={money(totals.charges)} muted />}
                  <div className="flex items-baseline justify-between border-t pt-1.5"><span className="font-semibold">Purchase total</span><span className="text-xl font-bold tabular-nums">{money(totals.net)}</span></div>
                  {editing && !editing.stock_only && (
                    <>
                      <TotalLine label="Paid" value={money(Number(editing.paid))} muted />
                      <TotalLine label="Due to supplier" value={money(Math.max(totals.net - Number(editing.paid), 0))} danger={totals.net - Number(editing.paid) > 0} />
                    </>
                  )}
                  {!editing && notYet && <p className="text-xs text-amber-700">Goods not received yet — no stock is added now.</p>}
                </div>
                {review.warnings > 0 && (
                  <p className="flex items-start gap-1.5 rounded-md bg-amber-50 p-2 text-xs text-amber-800 dark:bg-amber-950/20">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {review.warnings} line{review.warnings === 1 ? "" : "s"} need a second look (marked ⚠ above).
                  </p>
                )}
              </div>
            )}
            <AlertDialogFooter>
              <AlertDialogCancel>Go back and check</AlertDialogCancel>
              <AlertDialogAction onClick={(e) => { e.preventDefault(); confirmSave(); }}>Confirm &amp; save</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>

        {quickSupplier && (
          <QuickSupplierDialog
            onClose={() => setQuickSupplier(false)}
            onCreated={async (row) => {
              await refreshSuppliers?.();
              setQuickSupplier(false);
              setSupplierId(row.id);
            }}
          />
        )}
        {quickName !== null && (
          <QuickProductDialog
            initialName={quickName}
            onClose={() => setQuickName(null)}
            onCreated={async (row) => {
              await refreshProducts();
              setQuickName(null);
              setPendingPick(row.id);
            }}
          />
        )}
        <PurchaseImportDialog open={uploadOpen} onOpenChange={setUploadOpen} products={products} onApply={applyUpload} />
    </>
  );
  if (page) {
    return (
      <div className="flex min-h-[70vh] flex-col rounded-lg border bg-background" onKeyDown={shortcuts}>
        {bodyEl}
      </div>
    );
  }
  return (
    <Dialog open={open} onOpenChange={requestClose}>
      <DialogContent
        className="flex h-[96vh] max-h-[96vh] max-w-6xl flex-col gap-0 overflow-y-auto p-0 sm:p-0 md:overflow-hidden"
        onEscapeKeyDown={(e) => { if (dirty) e.preventDefault(); }}
        onInteractOutside={(e) => { if (dirty) e.preventDefault(); }}
        onOpenAutoFocus={(e) => { e.preventDefault(); if (!startWithUpload) requestAnimationFrame(() => focusSelect(searchRef.current)); }}
        onKeyDown={shortcuts}
      >
        {bodyEl}
      </DialogContent>
    </Dialog>
  );
}

const entryInput =
  "h-11 w-full rounded-lg border border-input bg-background px-3 pt-3 text-right text-[15px] font-medium tabular-nums outline-none transition-shadow focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-primary/25 disabled:pointer-events-none disabled:opacity-50";

function EntryField({ label, suffix, active, onEmptyClick, children }: { label: string; suffix?: string; active?: boolean; onEmptyClick?: () => void; children: ReactNode }) {
  return (
    <label className="relative block min-w-0" onClick={onEmptyClick}>
      <span className={cn("pointer-events-none absolute left-2.5 top-1 text-[11px] font-medium", active ? "text-primary" : "text-muted-foreground")}>
        {label}{suffix ? ` (${suffix})` : ""}
      </span>
      {children}
    </label>
  );
}

function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="rounded border bg-background px-1 font-sans text-[10px] font-medium text-foreground">{children}</kbd>;
}

const cellInput =
  "h-8 w-full rounded-md border border-transparent bg-transparent px-2 text-right tabular-nums outline-none hover:border-input focus:border-primary focus:bg-background focus:ring-2 focus:ring-primary/20";

/** "Buy ৳45 + courier ৳4 = ৳49 per unit · Cost ৳50 → ৳49.40" */
function CostLine({ cost, p, noStock }: { cost: CostInfo; p?: EntryProduct; noStock: boolean }) {
  const old = Number(p?.purchase_price) || 0;
  const next = noStock ? null : cost.avg ?? cost.landed;
  const averaged = !noStock && Number(p?.stock_quantity) > 0 && old > 0;
  const diff = next != null && old > 0 ? next - old : 0;
  return (
    <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] tabular-nums text-muted-foreground">
      <span>
        {cost.courierEach > 0.004
          ? <>Buy ৳{qtyFmt(cost.buy)} + courier ৳{qtyFmt(cost.courierEach)} = <b className="text-foreground">৳{qtyFmt(cost.landed)}</b> /unit</>
          : <>Cost <b className="text-foreground">৳{qtyFmt(cost.landed)}</b> /unit</>}
      </span>
      {noStock ? (
        <span className="text-amber-700">· amount only, product cost not changed</span>
      ) : old > 0 && next != null ? (
        <span className={cn("rounded px-1.5 py-px font-medium", Math.abs(diff) < 0.005 ? "bg-muted" : diff > 0 ? "bg-red-50 text-red-700" : "bg-emerald-50 text-emerald-700")}
          title={averaged ? "Weighted average of the stock on hand and this purchase" : "No stock on hand — the new cost is this purchase's cost"}>
          Cost ৳{qtyFmt(old)} → ৳{qtyFmt(next)}{averaged ? " avg" : ""}
        </span>
      ) : (
        <span>· first cost</span>
      )}
      {cost.jump != null && Math.abs(cost.jump) > 20 && (
        <span className="font-medium text-amber-700">{cost.jump > 0 ? "▲" : "▼"} {Math.abs(cost.jump).toFixed(0)}% vs last cost</span>
      )}
    </div>
  );
}

function RowView({ r, i, p, a, err, cost, onChange, onRemove }: {
  r: Row; i: number; p?: EntryProduct; a: { gross: number; discount: number; final: number }; err: string | null; cost?: CostInfo;
  onChange: (fn: (r: Row) => Row) => void; onRemove: () => void;
}) {
  // Enter inside a table cell just leaves the cell; it never saves the invoice.
  const blurOnEnter = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter" && !(e.ctrlKey || e.metaKey)) { e.preventDefault(); (e.target as HTMLInputElement).blur(); }
  };
  const lk = !!r.locked;
  return (
    <>
      <tr className={cn("border-b align-middle", err && "bg-destructive/5", lk && "bg-muted/50")}>
        <td className="py-1.5 pl-4 text-xs text-muted-foreground tabular-nums">{i + 1}</td>
        <td className="min-w-0 py-1.5 pr-2">
          <div className="flex min-w-0 items-center gap-2">
            <span className="truncate font-medium">{p?.name ?? "Unknown product"}</span>
            {lk && <span className="inline-flex shrink-0 items-center gap-1 rounded-full border bg-background px-1.5 py-0.5 text-[10px] font-semibold text-muted-foreground" title="Some of it was sold after this purchase, so this line stays as it is. Use Return to send stock back.">
              <Lock className="h-3 w-3" /> Sold since purchase</span>}
            <button type="button" disabled={lk} onClick={() => onChange((x) => ({ ...x, no_stock: !x.no_stock }))}
              aria-pressed={r.no_stock}
              title={r.no_stock ? "Amount only — stock is not added. Click to add stock." : "Adds stock. Click for amount only (Bulk / Mixed)."}
              className={cn("shrink-0 rounded-full border px-1.5 py-0.5 text-[10px] font-semibold",
                r.no_stock ? "border-amber-300 bg-amber-50 text-amber-800" : "border-transparent text-muted-foreground hover:border-input")}>
              {r.no_stock ? "No stock" : "+ Stock"}
            </button>
          </div>
          <div className="truncate text-xs text-muted-foreground">
            {[p?.sku && `SKU ${p.sku}`, r.batch_no && `Batch ${r.batch_no}`, r.expiry_date && `Exp ${r.expiry_date}`].filter(Boolean).join("   ")}
            {err && <span className="ml-2 font-medium text-destructive">{err}</span>}
          </div>
          {cost && cost.landed > 0 && <CostLine cost={cost} p={p} noStock={r.no_stock} />}
        </td>
        <td className="py-1.5 text-xs text-muted-foreground">{p?.unit || "—"}</td>
        <td className="py-1.5"><input className={cellInput} inputMode="decimal" value={r.quantity} aria-label="Quantity" disabled={lk} onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => onChange((x) => ({ ...x, ...onQuantity(x, e.target.value) }))} onKeyDown={blurOnEnter} /></td>
        <td className="py-1.5"><input className={cn(cellInput, r.source === "unit" && "font-semibold")} inputMode="decimal" value={r.unit_price} aria-label="Unit price" disabled={lk} onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => onChange((x) => ({ ...x, ...onUnitPrice(x, e.target.value) }))} onKeyDown={blurOnEnter} /></td>
        <td className="py-1.5"><input className={cn(cellInput, r.source === "total" && "font-semibold")} inputMode="decimal" value={r.total} aria-label="Total amount" disabled={lk} onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => onChange((x) => ({ ...x, ...onTotal(x, e.target.value) }))} onKeyDown={blurOnEnter} /></td>
        <td className="py-1.5">
          <div className="flex items-center justify-end gap-1">
            <input className={cn(cellInput, "w-20")} inputMode="decimal" value={r.disc_value} placeholder="0" aria-label="Item discount" disabled={lk}
              onChange={(e) => onChange((x) => ({ ...x, disc_value: e.target.value }))} onKeyDown={blurOnEnter} />
            <KindToggle kind={r.disc_kind} onKind={(k) => onChange((x) => ({ ...x, disc_kind: k }))} />
          </div>
          {r.disc_kind === "pct" && a.discount > 0 && <div className="pr-1 text-right text-[11px] text-muted-foreground tabular-nums">− {money(a.discount)}</div>}
        </td>
        <td className="py-1.5">
          <input className={cn(cellInput, "w-20", r.freight.trim() !== "" ? "font-semibold" : "placeholder:text-muted-foreground/70")} inputMode="decimal"
            value={r.freight} aria-label="Courier for this product" disabled={lk} onFocus={(e) => e.currentTarget.select()}
            placeholder={cost && cost.share > 0 ? qtyFmt(cost.share) : "0"}
            title={r.freight.trim() !== "" ? "Fixed courier for this product. Clear it to split by amount again." : "Auto share of the courier total. Type to set it for this product."}
            onChange={(e) => onChange((x) => ({ ...x, freight: e.target.value }))} onKeyDown={blurOnEnter} />
        </td>
        <td className="py-1.5 pr-1 text-right font-semibold tabular-nums">{money(a.final)}</td>
        <td className="py-1.5 pr-3">
          <div className="flex justify-end">
            <button type="button" onClick={() => onChange((x) => ({ ...x, open: !x.open }))} title="Batch, expiry and selling price"
              aria-expanded={!!r.open} className="rounded p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground">
              {r.open ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
            </button>
            <button type="button" onClick={onRemove} disabled={lk} title={lk ? "Sold since purchase — cannot remove" : "Remove line"} className="rounded p-1.5 text-muted-foreground hover:bg-destructive/10 hover:text-destructive disabled:pointer-events-none disabled:opacity-30">
              <Trash2 className="h-4 w-4" />
            </button>
          </div>
        </td>
      </tr>
      {r.open && (
        <tr className="border-b bg-muted/30">
          <td />
          <td colSpan={9} className="py-2 pr-4">
            <div className="grid max-w-2xl grid-cols-3 gap-3">
              <label className="text-xs text-muted-foreground">Batch no.
                <Input className="mt-1 h-8" value={r.batch_no} onChange={(e) => onChange((x) => ({ ...x, batch_no: e.target.value }))} onKeyDown={blurOnEnter} />
              </label>
              <label className="text-xs text-muted-foreground">Expiry date
                <Input className="mt-1 h-8" type="date" value={r.expiry_date} onChange={(e) => onChange((x) => ({ ...x, expiry_date: e.target.value }))} />
              </label>
              <label className="text-xs text-muted-foreground">New selling price ৳{p ? ` (now ${qtyFmt(p.selling_price)})` : ""}
                <Input className="mt-1 h-8 text-right" inputMode="decimal" value={r.new_selling_price} onChange={(e) => onChange((x) => ({ ...x, new_selling_price: e.target.value }))} onKeyDown={blurOnEnter} />
              </label>
            </div>
          </td>
        </tr>
      )}
    </>
  );
}

function KindToggle({ kind, onKind }: { kind: AmountKind; onKind: (k: AmountKind) => void }) {
  return (
    <div className="inline-flex shrink-0 overflow-hidden rounded-md border text-xs font-semibold" role="group" aria-label="Amount or percent">
      {(["amt", "pct"] as const).map((k) => (
        <button key={k} type="button" aria-pressed={kind === k} onClick={() => onKind(k)}
          className={cn("min-w-6 px-1.5 py-1", kind === k ? "bg-foreground text-background" : "bg-background text-muted-foreground hover:text-foreground")}>
          {k === "amt" ? "৳" : "%"}
        </button>
      ))}
    </div>
  );
}

function TotalLine({ label, value, muted, danger }: { label: string; value: string; muted?: boolean; danger?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="text-muted-foreground">{label}</span>
      <span className={cn("tabular-nums", muted && "text-muted-foreground", danger && "font-semibold text-destructive")}>{value}</span>
    </div>
  );
}

function AmountLine({ label, value, kind, onValue, onKind, result, placeholder }: {
  label: string; value: string; kind?: AmountKind; onValue: (v: string) => void; onKind?: (k: AmountKind) => void; result: string; placeholder?: string;
}) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,130px)_minmax(0,110px)] items-center gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,130px)_minmax(0,140px)]">
      <span className="leading-tight text-muted-foreground">{label}</span>
      <div className="flex items-center gap-1">
        <Input className="h-8 min-w-0 text-right tabular-nums" inputMode="decimal" value={value} placeholder={placeholder ?? "0"} aria-label={label}
          onChange={(e) => onValue(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !(e.ctrlKey || e.metaKey)) e.preventDefault(); }} />
        {kind && onKind && <KindToggle kind={kind} onKind={onKind} />}
      </div>
      <span className="text-right tabular-nums">{result}</span>
    </div>
  );
}

/** Small form to add a product that is not in the list yet. Opening stock is 0; the purchase adds the stock. */
function QuickProductDialog({ initialName, onClose, onCreated }: {
  initialName: string;
  onClose: () => void;
  onCreated: (row: { id: string }) => Promise<void>;
}) {
  const [name, setName] = useState(initialName);
  const [project, setProject] = useState<"pcv" | "ss">("pcv");
  const [unit, setUnit] = useState("pcs");
  const [cost, setCost] = useState("");
  const [sell, setSell] = useState("");
  const [sku, setSku] = useState("");
  const [barcode, setBarcode] = useState("");
  const save = useMutation({
    mutationFn: async () => {
      const n = name.trim();
      if (!n) throw new Error("Enter the product name");
      const c = Number(cost) || 0;
      const { data, error } = await (supabase as any).from("products").insert({
        name: n, sku: sku.trim() || null, barcode: barcode.trim() || null,
        project, unit: unit.trim() || "pcs",
        purchase_price: c, selling_price: sell.trim() ? Number(sell) : c,
        stock_quantity: 0, is_active: true,
      }).select("id").single();
      if (error) throw new Error(error.message);
      return data as { id: string };
    },
    onSuccess: async (row) => {
      toast.success(`${name.trim()} added`);
      await onCreated(row);
    },
    onError: (e: any) => toast.error(e?.message ?? "Could not create the product"),
  });
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !save.isPending) onClose(); }}>
      <DialogContent className="max-w-md">
        <DialogTitle>New product</DialogTitle>
        <DialogDescription>Stock is 0 now. The purchase line adds the stock.</DialogDescription>
        <div className="grid grid-cols-2 gap-3">
          <div className="col-span-2 space-y-1"><Label>Name</Label><Input value={name} onChange={(e) => setName(e.target.value)} autoFocus /></div>
          <div className="space-y-1">
            <Label>Business</Label>
            <Select value={project} onValueChange={(v) => setProject(v as "pcv" | "ss")}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="pcv">Pet Care Vet</SelectItem>
                <SelectItem value="ss">Sasthya Seba</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1"><Label>Unit</Label><Input value={unit} onChange={(e) => setUnit(e.target.value)} /></div>
          <div className="space-y-1"><Label>Cost ৳</Label><Input inputMode="decimal" value={cost} onChange={(e) => setCost(e.target.value)} /></div>
          <div className="space-y-1"><Label>Selling price ৳</Label><Input inputMode="decimal" value={sell} onChange={(e) => setSell(e.target.value)} placeholder="= cost" /></div>
          <div className="space-y-1"><Label>SKU</Label><Input value={sku} onChange={(e) => setSku(e.target.value)} placeholder="optional" /></div>
          <div className="space-y-1"><Label>Barcode</Label><Input value={barcode} onChange={(e) => setBarcode(e.target.value)} placeholder="optional" /></div>
        </div>
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="outline" onClick={onClose} disabled={save.isPending}>Cancel</Button>
          <Button onClick={() => save.mutate()} disabled={save.isPending || !name.trim()}>
            {save.isPending ? "Saving..." : "Save product"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Add a supplier without leaving the purchase. */
function QuickSupplierDialog({ onClose, onCreated }: {
  onClose: () => void;
  onCreated: (row: { id: string }) => Promise<void>;
}) {
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [business, setBusiness] = useState<"pcv" | "ss" | "both">("pcv");
  const save = useMutation({
    mutationFn: async () => {
      const n = name.trim();
      if (!n) throw new Error("Enter the supplier name");
      const { data, error } = await (supabase as any).from("suppliers")
        .insert({ name: n, phone: phone.trim() || null, business })
        .select("id").single();
      if (error) throw new Error(error.message);
      return data as { id: string };
    },
    onSuccess: async (row) => {
      toast.success(`${name.trim()} added`);
      await onCreated(row);
    },
    onError: (e: any) => toast.error(e?.message ?? "Could not add the supplier"),
  });
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !save.isPending) onClose(); }}>
      <DialogContent className="max-w-md">
        <DialogTitle>New supplier</DialogTitle>
        <DialogDescription>Added to the supplier list and selected for this purchase.</DialogDescription>
        <div className="grid grid-cols-2 gap-3">
          <div className="col-span-2 space-y-1"><Label>Name</Label><Input value={name} onChange={(e) => setName(e.target.value)} autoFocus /></div>
          <div className="space-y-1"><Label>Phone</Label><Input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="optional" /></div>
          <div className="space-y-1">
            <Label>Business</Label>
            <Select value={business} onValueChange={(v) => setBusiness(v as "pcv" | "ss" | "both")}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="pcv">Pet Care Vet</SelectItem>
                <SelectItem value="ss">Sasthya Seba</SelectItem>
                <SelectItem value="both">Both</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="outline" onClick={onClose} disabled={save.isPending}>Cancel</Button>
          <Button onClick={() => save.mutate()} disabled={save.isPending || !name.trim()}>
            {save.isPending ? "Saving..." : "Save supplier"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
