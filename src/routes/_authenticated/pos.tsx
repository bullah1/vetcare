import { getClinic, syncClinicFromServer } from "@/lib/clinic-settings";
import { createFileRoute } from "@tanstack/react-router";
import { memo, useCallback, useDeferredValue, useMemo, useRef, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { ShoppingCart, Search, Plus, Minus, Trash2, Receipt as ReceiptIcon, CheckCircle2, AlertTriangle, Clock, UserPlus, Check, ChevronsUpDown, PauseCircle, ClipboardList, X, Bike, Printer, LayoutGrid, List } from "lucide-react";
import { Switch } from "@/components/ui/switch";

import { supabase } from "@/integrations/supabase/client";
import { fuzzyMatch, codeMatch, type MatchRange } from "@/lib/fuzzy-search";
import { customerKey } from "@/lib/customer-insights";
import { fetchAll } from "@/lib/fetch-all";
import { dhakaDayKey } from "@/lib/sales-summary";
import { HighlightText } from "@/components/HighlightText";
import { PageHeader } from "@/components/PageHeader";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { defaultFilter } from "cmdk";
import { isDigitSearch, phoneMatch } from "@/lib/phone-search";

import { ReturnFlow } from "@/components/ReturnFlow";
import { SalesHistory } from "@/components/SalesHistory";
import { toast } from "sonner";
import { DELIVERY_LINE_NAME, printInvoice, printThermal, receiptExtras, type Receipt } from "@/lib/invoice-print";
import { fetchOpenBills, payPreviousDues, splitPayments, usePreviousDue } from "@/lib/previous-due";
import { useAuth } from "@/lib/auth-context";
import { HeldBillPrintMenu, openPrintWindow, printHeldBill } from "@/components/HeldBillPrintMenu";
import { schemaMissing, withSchemaFallback } from "@/lib/schema-fallback";
import { useEffect } from "react";
import { PROJECTS, asProject, projectLabel, type Project } from "@/lib/projects";
import { BusinessPicker } from "@/components/BusinessPicker";
import { bizLabel, bizMatches, type Biz } from "@/components/BusinessBadge";
import { resolveProductImageUrl } from "@/components/ProductImageUpload";
import ThermalPrinterSettings from "@/components/ThermalPrinterSettings";
import { Link } from "@tanstack/react-router";
import { useWhatsAppInvoice } from "@/lib/use-whatsapp-invoice";
import { DeliveryDialog } from "@/components/DeliveryDialog";
import { DeliveryRiskBadge } from "@/lib/customer-risk";
import { createDelivery, deliveryForReceipt, fetchActiveDelivery, fetchDeliveryMen, saveDeliveryMan } from "@/lib/deliveries";
import {
  HELD_CHANNEL_LABELS,
  cancelHeldBill,
  fetchHeldBills,
  markHeldBillConverted,
  saveHeldBill,
  takeQueuedResume,
  updateHeldBill,
  type HeldBill,
} from "@/lib/held-bills";

function CustomerCombobox({
  owners,
  value,
  onChange,
  openSignal = 0,
  onPicked,
  onQuickAdd,
}: {
  owners: { id: string; full_name: string; phone?: string | null; visitCount?: number }[];
  value: string;
  onChange: (id: string) => void;
  /** Bump to open the search from the keyboard (desktop flow). */
  openSignal?: number;
  /** Called after a customer is chosen, so the next step can take focus. */
  onPicked?: () => void;
  /** Saves the typed name / phone as a new customer; resolves to its id. */
  onQuickAdd?: (name: string, phone: string | null) => Promise<string | null>;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [adding, setAdding] = useState(false);
  useEffect(() => {
    if (openSignal > 0) setOpen(true);
  }, [openSignal]);
  useEffect(() => { if (!open) setSearch(""); }, [open]);
  const parsed = parseCustomerText(search);
  const digits = (v?: string | null) => (v ?? "").replace(/\D/g, "").replace(/^88/, "");
  // Offer "Add" unless this exact name or phone is already a customer.
  const exists = !!parsed && owners.some((o) =>
    (parsed.phone && digits(o.phone) === digits(parsed.phone)) ||
    (!parsed.phone && o.full_name.trim().toLowerCase() === parsed.name.toLowerCase()));
  const quickAdd = async () => {
    if (!parsed || !onQuickAdd || adding) return;
    setAdding(true);
    try {
      const id = await onQuickAdd(parsed.name, parsed.phone);
      if (id) pick(id);
    } finally {
      setAdding(false);
    }
  };
  const picked = useRef(false);
  const pick = (id: string) => {
    onChange(id);
    picked.current = true;
    setOpen(false);
  };
  const selected = owners.find((o) => o.id === value);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="outline" role="combobox" className="flex-1 min-w-0 justify-between font-normal">
          <span className="truncate">
            {selected ? `${selected.full_name}${selected.phone ? ` · ${selected.phone}` : ""}` : "Walk-in"}
          </span>
          <ChevronsUpDown className="h-4 w-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        className="w-[min(22rem,calc(100vw-2rem))] p-0"
        align="start"
        onCloseAutoFocus={(e) => {
          // After a pick, focus goes to the next step (Paid) instead of
          // jumping back to this button.
          if (picked.current && onPicked) {
            e.preventDefault();
            picked.current = false;
            onPicked();
          }
          picked.current = false;
        }}
      >
        <Command
          // Digits only (e.g. the last 4 of a phone): phones ending with them first.
          filter={(val, q, keywords) => {
            if (val.startsWith("__add__")) return 1;
            if (!isDigitSearch(q)) return defaultFilter ? defaultFilter(val, q, keywords) : (val.toLowerCase().includes(q.toLowerCase()) ? 1 : 0);
            const phone = keywords?.[0] ?? "";
            const m = phoneMatch(phone, q);
            return m === 2 ? 1 : m === 1 ? 0.3 : 0;
          }}
        >
          <CommandInput placeholder="Name, phone or last 4 digits, then Enter…" value={search} onValueChange={setSearch} />
          <CommandList>
            {!(parsed && onQuickAdd && !exists) && <CommandEmpty>No customer found.</CommandEmpty>}
            <CommandGroup>
              <CommandItem value="walk-in" onSelect={() => pick("")}>
                <Check className={`h-4 w-4 ${value ? "opacity-0" : "opacity-100"}`} />
                Walk-in
              </CommandItem>
              {owners.map((o) => (
                <CommandItem
                  key={o.id}
                  value={`${o.full_name} ${o.phone ?? ""}`}
                  keywords={[o.phone ?? ""]}
                  onSelect={() => pick(o.id)}
                >
                  <Check className={`h-4 w-4 ${value === o.id ? "opacity-100" : "opacity-0"}`} />
                  <span className="truncate flex-1">{o.full_name}</span>
                  <div className="ml-auto flex items-center gap-2">
                    {typeof o.visitCount === "number" && o.visitCount > 0 && (
                      <span className={`text-[10px] rounded-full px-1.5 py-0.5 tabular-nums ${o.visitCount > 1 ? "bg-primary/15 text-primary" : "bg-muted text-muted-foreground"}`}>
                        {o.visitCount} visit{o.visitCount === 1 ? "" : "s"}
                      </span>
                    )}
                    {o.phone && <PhoneText phone={o.phone} q={search} />}
                  </div>
                </CommandItem>
              ))}
            </CommandGroup>
            {parsed && onQuickAdd && !exists && (
              <CommandGroup forceMount>
                <CommandItem forceMount value={`__add__ ${search}`} onSelect={quickAdd} disabled={adding} className="text-primary data-[selected=true]:text-primary">
                  <UserPlus className="h-4 w-4" />
                  <span className="min-w-0 flex-1 truncate">
                    {adding ? "Adding…" : <>Add <b>{parsed.name}</b>{parsed.phone && parsed.phone !== parsed.name ? <span className="text-muted-foreground"> · {parsed.phone}</span> : null}</>}
                  </span>
                  <span className="rounded bg-primary px-1.5 py-0.5 text-[10px] font-semibold text-primary-foreground">New</span>
                </CommandItem>
              </CommandGroup>
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

/** "Karim 01712345678" → name Karim, phone 01712345678. Only a phone → the phone is used as the name too. */
function parseCustomerText(text: string): { name: string; phone: string | null } | null {
  const t = text.trim();
  if (!t) return null;
  const m = t.replace(/[\s-]/g, "").match(/(?:\+?88)?01\d{9}/);
  // Only digits but not a full mobile number: still searching, don't offer Add.
  if (!m) return /^[\d\s+-]+$/.test(t) ? null : { name: t, phone: null };
  const phone = m[0].replace(/^\+?88/, "");
  // Remove the phone digits (with any spaces / dashes inside) from the text to get the name.
  const name = t.replace(/(?:\+?8\s*8\s*)?0[\s-]*1(?:[\s-]*\d){9}/, "").replace(/\s+/g, " ").trim();
  return { name: name || phone, phone };
}

const PosThumb = memo(function PosThumb({ path, name }: { path: string | null; name: string }) {

  const [url, setUrl] = useState<string | null>(null);
  const [visible, setVisible] = useState(false);
  const [open, setOpen] = useState(false);
  const boxRef = useRef<HTMLDivElement | null>(null);

  // Only resolve the signed URL once the thumb scrolls near the viewport.
  useEffect(() => {
    if (!path || !boxRef.current) return;
    if (typeof IntersectionObserver === "undefined") { setVisible(true); return; }
    const io = new IntersectionObserver(
      (entries) => { if (entries.some((e) => e.isIntersecting)) { setVisible(true); io.disconnect(); } },
      { rootMargin: "200px" },
    );
    io.observe(boxRef.current);
    return () => io.disconnect();
  }, [path]);

  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    resolveProductImageUrl(path).then((u) => { if (!cancelled) setUrl(u); });
    return () => { cancelled = true; };
  }, [visible, path]);

  const stop = (e: React.MouseEvent) => { e.preventDefault(); e.stopPropagation(); };
  const preload = () => { if (url) { const i = new Image(); i.src = url; } };

  const trigger = url ? (
    <img
      src={url}
      alt={name}
      loading="lazy"
      decoding="async"
      onClick={(e) => { stop(e); setOpen(true); }}
      onMouseEnter={preload}
      className="h-11 w-11 shrink-0 cursor-zoom-in rounded-md border object-cover hover:ring-2 hover:ring-primary"
    />
  ) : path ? (
    // Placeholder while the image loads — products without an image show none.
    <div ref={boxRef} className="h-11 w-11 shrink-0 rounded-md bg-muted" />
  ) : null;

  return (
    <>
      {trigger}
      {url && (
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogContent
            className="max-w-3xl p-2 bg-background/95"
            onClick={stop}
          >
            <DialogHeader className="px-2 pt-1">
              <DialogTitle className="text-sm">{name}</DialogTitle>
            </DialogHeader>
            <div className="flex items-center justify-center max-h-[80vh] overflow-auto">
              <img
                src={url}
                alt={name}
                loading="eager"
                decoding="async"
                className="max-h-[78vh] w-auto object-contain rounded"
              />
            </div>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
});

const ProductCard = memo(function ProductCard({ p, ranges, onAdd, active = false }: { p: Product; ranges?: MatchRange[]; onAdd: (p: Product) => void; active?: boolean }) {
  const qty = Number(p.stock_quantity);
  const svc = !!p.is_service;
  const out = !svc && qty <= 0;
  const threshold = Number(p.low_stock_threshold ?? 0);
  const low = !svc && !out && threshold > 0 && qty <= threshold;
  const stockTone = svc ? "text-sky-700 dark:text-sky-400" : out ? "text-destructive" : low ? "text-amber-600 dark:text-amber-400" : "text-emerald-600 dark:text-emerald-400";
  const dot = svc ? "bg-sky-500" : out ? "bg-destructive" : low ? "bg-amber-500" : "bg-emerald-500";
  return (
    <button
      type="button"
      onClick={() => onAdd(p)}
      data-active={active || undefined}
      className={`group flex h-full min-w-0 touch-manipulation flex-col rounded-xl border bg-card p-3 text-left transition-colors hover:border-primary/50 hover:bg-primary/[0.03] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 active:scale-[0.98] data-[active]:border-primary data-[active]:bg-primary/5 data-[active]:ring-2 data-[active]:ring-primary/30 ${out ? "opacity-70" : ""}`}
    >
      <div className="flex min-w-0 items-start gap-2.5">
        <PosThumb path={p.image_url} name={p.name} />
        <div className="min-w-0 flex-1">
          <HighlightText className="line-clamp-2 text-[13px] font-medium leading-snug text-foreground" text={p.name} ranges={ranges} />
          {(p.cat_name || p.category) && <p className="mt-0.5 truncate text-[11px] text-muted-foreground">{p.cat_name ?? niceCategory(p.category)}</p>}
        </div>
      </div>
      <div className="mt-auto flex items-end justify-between gap-2 pt-2.5">
        <span className="text-[15px] font-semibold tabular-nums">৳{Number(p.selling_price).toLocaleString("en-BD", { maximumFractionDigits: 2 })}</span>
        <span className={`flex min-w-0 items-center gap-1 truncate text-[11px] font-medium tabular-nums ${stockTone}`}>
          <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${dot}`} />
          {svc ? "Service" : out ? "Out of stock" : `${qty}${p.unit ? ` ${p.unit}` : ""}`}
        </span>
      </div>
    </button>
  );
});

/** Same product as a compact list row (list view). */
const ProductRow = memo(function ProductRow({ p, ranges, onAdd, active = false }: { p: Product; ranges?: MatchRange[]; onAdd: (p: Product) => void; active?: boolean }) {
  const qty = Number(p.stock_quantity);
  const svc = !!p.is_service;
  const out = !svc && qty <= 0;
  const threshold = Number(p.low_stock_threshold ?? 0);
  const low = !svc && !out && threshold > 0 && qty <= threshold;
  const stockTone = svc ? "text-sky-700 dark:text-sky-400" : out ? "text-destructive" : low ? "text-amber-600 dark:text-amber-400" : "text-emerald-600 dark:text-emerald-400";
  const dot = svc ? "bg-sky-500" : out ? "bg-destructive" : low ? "bg-amber-500" : "bg-emerald-500";
  return (
    <button
      type="button"
      onClick={() => onAdd(p)}
      data-active={active || undefined}
      className={`flex w-full min-w-0 touch-manipulation items-center gap-3 px-3 py-2 text-left transition-colors hover:bg-primary/[0.04] focus-visible:bg-primary/5 focus-visible:outline-none data-[active]:bg-primary/[0.07] data-[active]:shadow-[inset_3px_0_0_var(--primary)] ${out ? "opacity-70" : ""}`}
    >
      <PosThumb path={p.image_url} name={p.name} />
      <span className="min-w-0 flex-1">
        <HighlightText className="block truncate text-[13px] font-medium text-foreground" text={p.name} ranges={ranges} />
        <span className="block truncate text-[11px] text-muted-foreground">{[p.cat_name ?? (p.category && niceCategory(p.category)), p.sku && `SKU ${p.sku}`].filter(Boolean).join("   ")}</span>
      </span>
      <span className={`hidden w-28 shrink-0 items-center justify-end gap-1 text-[11px] font-medium tabular-nums sm:flex ${stockTone}`}>
        <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${dot}`} />
        {svc ? "Service" : out ? "Out of stock" : `${qty}${p.unit ? ` ${p.unit}` : ""}`}
      </span>
      <span className="w-20 shrink-0 text-right">
        <span className="block text-[14px] font-semibold tabular-nums">৳{Number(p.selling_price).toLocaleString("en-BD", { maximumFractionDigits: 2 })}</span>
        <span className={`block text-[11px] tabular-nums sm:hidden ${stockTone}`}>{svc ? "Service" : out ? "Out" : `${qty}${p.unit ? ` ${p.unit}` : ""}`}</span>
      </span>
    </button>
  );
});

export const Route = createFileRoute("/_authenticated/pos")({
  head: () => ({ meta: [
    { title: "Mobile POS Counter | Pet Care Vet" },
    { name: "description", content: "Fast mobile veterinary POS with live product stock, barcode sales, customer selection, and checkout." },
    { property: "og:title", content: "Mobile POS Counter | Pet Care Vet" },
    { property: "og:description", content: "Fast mobile veterinary POS with live stock and barcode checkout." },
    { property: "og:type", content: "website" },
    { name: "twitter:card", content: "summary" },
  ] }),
  component: POSPage,
});

type Product = {
  id: string; name: string; sku: string | null; barcode: string | null;
  category: string; selling_price: number; tax_percent: number; stock_quantity: number; unit: string | null;
  low_stock_threshold: number | null; image_url: string | null;
  /** B2B price list (null = same as selling price) and the lowest price allowed without an admin. */
  wholesale_price?: number | null; min_selling_price?: number | null;
  /** pcv = Pet Care Vet, ss = Sasthya Seba (missing on an older database = pcv). */
  project?: string | null;
  no_stock?: boolean | null;
  /** Can be sold in parts (0.5, 1.5 …) — set per product in Inventory. */
  loose_sale?: boolean | null;
  /** Product category (Dry Food, Wet Food …) and its name, for the POS category filter. */
  category_id?: string | null; cat_name?: string | null;
  /** Service (doctor fee, x-ray …): billed without stock. */
  is_service?: boolean | null;
};
type CartLine = {
  /** Part quantities allowed (loose sale product). */
  loose?: boolean;
  /** Service line: no stock limit. */
  service?: boolean;
  product_id: string; name: string; unit_price: number; quantity: number; discount: number; tax_percent: number;
  stock_quantity: number; low_stock_threshold: number | null; nearest_expiry: string | null;
  /** Default price for this customer when added (retail or wholesale). */
  list_price?: number;
  min_price?: number | null;
  /** Price typed by hand — kept when the customer changes. */
  price_edited?: boolean;
};

type Owner = { id: string; full_name: string; phone: string | null; address?: string | null; visitCount?: number; customer_type?: string | null; business?: string | null; due_allowed?: boolean | null };


/** "pet_food" → "Pet food" */
const niceCategory = (c: string) => { const t = c.replace(/_/g, " ").trim(); return t ? t[0].toUpperCase() + t.slice(1) : t; };

const METHODS = ["cash", "bkash", "nagad", "rocket", "card", "bank", "due"] as const;
type PayMethod = Exclude<(typeof METHODS)[number], "due">;
const PAY_METHODS = METHODS.filter((m): m is PayMethod => m !== "due");
/** Paid this way, the bill gets the payment charge (Settings → Invoice). */
const CHARGED_METHODS = new Set<string>(["bkash", "nagad", "rocket", "card", "bank"]);

/** What the customer hands over, per method. Empty "Received" = the rest of the bill. */
function tenderList(
  method: (typeof METHODS)[number], paidAmount: number | "", extras: { method: PayMethod; amount: number | "" }[], billTotal: number,
): { method: string; amount: number }[] {
  if (method === "due") return [];
  const others = extras.map((e) => ({ method: e.method, amount: Number(e.amount) || 0 })).filter((e) => e.amount > 0);
  const otherSum = others.reduce((t, e) => t + e.amount, 0);
  const main = paidAmount === "" ? Math.max(Math.round((billTotal - otherSum) * 100) / 100, 0) : Number(paidAmount);
  // Same method twice → one payment line.
  const merged = new Map<string, number>();
  for (const p of [{ method, amount: main }, ...others]) if (p.amount > 0) merged.set(p.method, (merged.get(p.method) ?? 0) + p.amount);
  // Cash last, so change is given from cash.
  return [...merged.entries()].map(([m, a]) => ({ method: m, amount: a })).sort((a, b) => Number(a.method === "cash") - Number(b.method === "cash"));
}

/** Labels shown in the payment method picker. `due` = COD / online delivery bill kept unpaid. */
const METHOD_LABELS: Record<(typeof METHODS)[number], string> = {
  cash: "Cash",
  bkash: "bKash",
  nagad: "Nagad",
  rocket: "Rocket",
  card: "Card",
  bank: "Bank",
  due: "Pending / Unpaid (COD)",
};

const CART_STORAGE_KEY = "pos-cart-draft-v1";




// POS product list (also re-read right before a bill is saved, so prices are never stale).
async function loadPosProducts(): Promise<Product[]> {
  // The project column comes with the Projects SQL; before it everything is Pet Care Vet.
  // Bulk / Mixed products (no_stock) are made into mini packs, never sold here.
  const all = await withSchemaFallback(
    "products.is_service",
    () => loadPosProductsWith(",project,no_stock,loose_sale,category_id,is_service"),
    () => withSchemaFallback(
    "products.loose_sale",
    () => withSchemaFallback(
      "products.category_id",
      () => loadPosProductsWith(",project,no_stock,loose_sale,category_id"),
      () => loadPosProductsWith(",project,no_stock,loose_sale"),
    ),
    () => withSchemaFallback(
      "products.no_stock",
      () => loadPosProductsWith(",project,no_stock"),
      () => withSchemaFallback(
        "products.project",
        () => loadPosProductsWith(",project"),
        () => loadPosProductsWith(""),
      ),
    ),
  ));
  return all.filter((p) => !p.no_stock);
}
async function loadPosProductsWith(extra: string, ids?: string[]): Promise<Product[]> {
  const base = `id,name,sku,barcode,category,selling_price,tax_percent,stock_quantity,unit,low_stock_threshold,image_url${extra}`;
  const scope = (q: any) => (ids ? q.in("id", ids) : q.eq("is_active", true));
  // Wholesale / minimum price columns may not exist yet on an older database.
  return withSchemaFallback(
    `products.b2b${extra}`,
    () => fetchAll<Product>(() => scope((supabase as any).from("products")
      .select(`${base},wholesale_price,min_selling_price`)).order("name").order("id")),
    () => fetchAll<Product>(() => scope(supabase.from("products")
      .select(base)).order("name").order("id")),
  );
}

/** Just these products, fresh (prices / project check before a bill is saved). */
async function loadPosProductsByIds(ids: string[]): Promise<Product[]> {
  if (ids.length === 0) return [];
  return withSchemaFallback(
    "products.project",
    () => withSchemaFallback(
      "products.is_service",
      () => loadPosProductsWith(",project,is_service", ids),
      () => loadPosProductsWith(",project", ids),
    ),
    () => loadPosProductsWith("", ids),
  );
}

/** Quantity rounded to 3 decimals (0.1 + 0.2 = 0.3, not 0.30000000000000004). */
const round3 = (n: number) => Math.round((Number(n) || 0) * 1000) / 1000;

function POSPage() {
  const qc = useQueryClient();
  const { hasRole, can } = useAuth();
  const [q, setQ] = useState("");
  const [cart, setCart] = useState<CartLine[]>([]);
  const cartRef = useRef(cart);
  cartRef.current = cart;
  const [qtyFocused, setQtyFocused] = useState<Record<string, boolean>>({});
  const [ownerId, setOwnerId] = useState<string>("");
  const [discount, setDiscount] = useState(0);
  const [method, setMethod] = useState<(typeof METHODS)[number]>("cash");
  const [paidAmount, setPaidAmount] = useState<number | "">("");
  // Split payment: more methods on the same bill (e.g. part bKash, part cash).
  // The first method uses "Received"; these are the others.
  const [extraPays, setExtraPays] = useState<{ method: PayMethod; amount: number | "" }[]>([]);
  // Admin can take the payment charge off one bill.
  const [chargeWaived, setChargeWaived] = useState(false);
  // Store credit on the customer's account (from a product exchange or a return) pays first.
  const [useCredit, setUseCredit] = useState(false);
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [cartOpen, setCartOpen] = useState(false);
  const [sheetQ, setSheetQ] = useState("");
  // Which project this bill is for. One bill = one project (separate invoices).
  const [project, setProjectState] = useState<Project>(() => {
    try { return asProject(localStorage.getItem("pos.project")); } catch { return "pcv"; }
  });
  const addToCartRef = useRef<((p: Product) => void) | null>(null);
  const rememberProject = (p: Project) => {
    setProjectState(p);
    try { localStorage.setItem("pos.project", p); } catch { /* ignore */ }
  };

  // Pending Bill = bill not finalised yet (hold / online order). Resumed bills
  // become a real sale once checked out here.
  const [resumedBill, setResumedBill] = useState<HeldBill | null>(null);
  const [heldOpen, setHeldOpen] = useState(false);
  const [deliveryFor, setDeliveryFor] = useState<string | null>(null);
  // Delivery inside the cart: saved together with the bill. Tracking only —
  // the charge is shown on the bill but never added to the sale.
  const [delOn, setDelOn] = useState(false);
  const [delManId, setDelManId] = useState("");
  const [delCharge, setDelCharge] = useState("");
  const [delAddress, setDelAddress] = useState("");
  const [delNote, setDelNote] = useState("");
  const [delAdding, setDelAdding] = useState(false);
  const [delNewName, setDelNewName] = useState("");
  const [delNewPhone, setDelNewPhone] = useState("");

  const [newCustOpen, setNewCustOpen] = useState(false);
  const [newCustName, setNewCustName] = useState("");
  const [newCustPhone, setNewCustPhone] = useState("");
  const [newCustGender, setNewCustGender] = useState<"male" | "female" | "">("");
  const [newCustBiz, setNewCustBiz] = useState<Biz>("pcv");
  const searchRef = useRef<HTMLInputElement>(null);
  const cartCardRef = useRef<HTMLDivElement>(null);
  const cartHydrated = useRef(false);

  // Keep the cart alive when navigating to other pages and back.
  useEffect(() => {
    try {
      const raw = localStorage.getItem(CART_STORAGE_KEY);
      if (raw) {
        const saved = JSON.parse(raw) as {
          cart?: CartLine[]; discount?: number; ownerId?: string; method?: string; resumedBill?: HeldBill | null; project?: string;
        };
        if (Array.isArray(saved.cart) && saved.cart.length > 0) {
          setCart(saved.cart);
          if (saved.project) setProjectState(asProject(saved.project));
        }
        if (typeof saved.discount === "number") setDiscount(saved.discount);
        if (typeof saved.ownerId === "string") setOwnerId(saved.ownerId);
        // Remember which held bill is in the cart, so holding it again after a
        // page refresh updates that bill instead of creating a duplicate.
        if (saved.resumedBill && Array.isArray(saved.cart) && saved.cart.length > 0) setResumedBill(saved.resumedBill);
        if (saved.method && (METHODS as readonly string[]).includes(saved.method)) {
          setMethod(saved.method as (typeof METHODS)[number]);
        }
      }
    } catch { /* ignore corrupt cache */ }
    cartHydrated.current = true;
  }, []);

  // The first run happens before the restored cart reaches state (cart is still
  // []), and used to delete the saved cart for a moment — a reload or hot
  // update at that instant lost it. Skip that first empty write.
  const persistReady = useRef(false);
  useEffect(() => {
    if (!cartHydrated.current) return;
    if (!persistReady.current) {
      persistReady.current = true;
      if (cart.length === 0) return;
    }
    try {
      if (cart.length === 0) localStorage.removeItem(CART_STORAGE_KEY);
      else localStorage.setItem(CART_STORAGE_KEY, JSON.stringify({ cart, discount, ownerId, method, resumedBill, project }));
    } catch { /* storage full or unavailable */ }
  }, [cart, discount, ownerId, method, resumedBill, project]);

  // Emptying the cart by hand ends the link to a held bill — new items added
  // afterwards are a new bill, not an edit of the old one.
  useEffect(() => {
    if (cartHydrated.current && cart.length === 0 && resumedBill) setResumedBill(null);
  }, [cart.length, resumedBill]);



  // After the receipt dialog closes (esp. after opening a print popup), Radix
  // may leave `pointer-events: none` on <body>, making the POS un-clickable.
  // Restore it and refocus the search input for the next scan.
  const closeReceipt = () => {
    setReceipt(null);
    setTimeout(() => {
      document.body.style.pointerEvents = "";
      searchRef.current?.focus();
    }, 50);
  };

  const { data: allProducts = [] } = useQuery({
    queryKey: ["pos-products"],
    meta: { manualRefresh: true },
    // Other counters' sales / purchases show up within 10 minutes; this counter's own sales update at once.
    refetchInterval: 10 * 60_000,
    // Paged: the API returns at most 1000 rows per request.
    queryFn: loadPosProducts,
    staleTime: 5 * 60_000,
    gcTime: 30 * 60_000,
    refetchOnWindowFocus: false,
  });
  // Only this project's products are shown, searched and scanned.
  // Categories of this business (Dry Food, Wet Food …) in their set order.
  const { data: posCats = [] } = useQuery({
    queryKey: ["pos-categories"],
    staleTime: 10 * 60_000,
    queryFn: async () => {
      const { data, error } = await (supabase as any).from("product_categories")
        .select("id,name,project,sort,is_active").eq("is_active", true).order("sort").order("name");
      if (error) return [] as { id: string; name: string; project: string; sort: number }[];
      return data as { id: string; name: string; project: string; sort: number }[];
    },
  });
  const catNameById = useMemo(() => new Map(posCats.map((c) => [c.id, c.name])), [posCats]);
  const products = useMemo(
    () => allProducts
      .filter((p) => asProject(p.project) === project)
      .map((p) => (p.category_id && catNameById.has(p.category_id) ? { ...p, cat_name: catNameById.get(p.category_id)! } : p)),
    [allProducts, project, catNameById],
  );
  const switchProject = (p: Project) => {
    if (p === project) return;
    if (cart.length > 0) {
      toast.error(`Finish or hold this ${projectLabel(project)} bill first — one bill is for one project.`);
      return;
    }
    rememberProject(p);
    setQ("");
    searchRef.current?.focus();
  };
  /** A code that belongs to the other project: switch when the cart is empty, otherwise explain. */
  const otherProjectHit = (code: string): Product | null => {
    const c = code.replace(/\s+/g, "").toLowerCase();
    if (!c) return null;
    return allProducts.find((p) => asProject(p.project) !== project
      && ((p.barcode ?? "").replace(/\s+/g, "").toLowerCase() === c || (p.sku ?? "").replace(/\s+/g, "").toLowerCase() === c)) ?? null;
  };
  const handleOtherProject = (p: Product): boolean => {
    const other = asProject(p.project);
    if (cart.length === 0) {
      rememberProject(other);
      addToCartRef.current?.(p);
      toast.info(`Switched to ${projectLabel(other)} — ${p.name.trim()} added`);
      return true;
    }
    toast.error(`${p.name.trim()} is a ${projectLabel(other)} product. Finish this bill, then make a separate ${projectLabel(other)} bill.`);
    return true;
  };

  const { data: openShift } = useQuery({
    queryKey: ["pos-open-shift"],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("cash_shifts")
        .select("id,status,opened_at")
        .eq("status", "open")
        .order("opened_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error) throw error;
      return data as { id: string; status: string; opened_at: string } | null;
    },
    // Always re-check on entering POS: a shift opened/closed on the Cash Drawer
    // page (or another device) must not leave POS blocked on a cached status.
    staleTime: 0,
    refetchOnMount: "always",
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
  });
  const shiftOpen = !!openShift;

  const { data: pendingCount = 0 } = useQuery({
    queryKey: ["held-bills-count"],
    queryFn: async () => {
      const { count, error } = await supabase
        .from("held_bills")
        .select("id", { count: "exact", head: true })
        .eq("status", "pending");
      if (error) throw error;
      return count ?? 0;
    },
    staleTime: 30_000,
  });

  // Put a held bill into the cart (from the Held popup or the Pending Bills page).
  const loadHeldBill = useCallback((bill: HeldBill) => {
    // Online orders: items that could not be matched to a POS product are NOT
    // put in the cart (selling them would bypass stock) — staff add the
    // correct product manually. The delivery-charge line rides as a service
    // line, exactly like the delivery line added at checkout.
    const unmapped = (bill.items ?? []).filter((it) => it.unmapped || (!it.product_id && it.name !== DELIVERY_LINE_NAME));
    const lines: CartLine[] = (bill.items ?? [])
      .filter((it) => !unmapped.includes(it))
      .map((it) => {
      const p = allProducts.find((pr) => pr.id === it.product_id);
      const isDeliveryLine = !it.product_id && it.name === DELIVERY_LINE_NAME;
      return {
        product_id: it.product_id ?? "",
        name: it.name,
        unit_price: Number(it.unit_price),
        quantity: Number(it.quantity),
        discount: Number(it.discount) || 0,
        tax_percent: Number(it.tax_percent) || 0,
        stock_quantity: Number(p?.stock_quantity ?? 0),
        low_stock_threshold: p?.low_stock_threshold ?? null,
        nearest_expiry: null,
        min_price: p?.min_selling_price ?? null,
        loose: !!p?.loose_sale,
        service: !!p?.is_service || isDeliveryLine,
        // A held price that is not today's price is kept only for users allowed to change prices;
        // for others it is updated to today's price before saving.
        price_edited: p ? can("price_override") && Math.abs(Number(it.unit_price) - Number(p.selling_price)) > 0.004 : false,
      };
      });
    if (lines.length === 0 && unmapped.length === 0) return false;
    if (unmapped.length > 0) {
      toast.warning(
        `⚠ Not matched to a POS product: ${unmapped.map((it) => it.name.replace(/^⚠\s*/, "")).join(", ")} — add the correct product manually before charging.`,
      );
    }
    setCart(lines);
    setDiscount(Number(bill.discount) || 0);
    setOwnerId(bill.owner_id ?? "");
    setPaidAmount("");
    setResumedBill(bill);
    setMethod("cash");
    rememberProject(asProject(bill.project));
    return true;
  }, [allProducts, can]);

  // Load a pending bill queued from the Pending Bills screen into the cart.
  const resumeTried = useRef(false);
  useEffect(() => {
    if (resumeTried.current || allProducts.length === 0) return;
    resumeTried.current = true;
    const bill = takeQueuedResume();
    if (!bill) return;
    if (loadHeldBill(bill)) toast.success(`Held bill ${bill.bill_no} loaded — complete the payment to finalise it.`);
  }, [allProducts, loadHeldBill]);

  // Held bills list for the in-POS popup.
  const { data: heldBills = [], isFetching: heldLoading } = useQuery({
    queryKey: ["held-bills", "pending"],
    enabled: heldOpen,
    staleTime: 0,
    queryFn: () => fetchHeldBills("pending"),
  });

  const { data: expiryMap = {} } = useQuery({
    queryKey: ["pos-product-expiries"],
    meta: { manualRefresh: true },
    queryFn: async () => {
      const today = dhakaDayKey(new Date());
      const data = await fetchAll(() => supabase.from("stock_batches")
        .select("product_id,expiry_date,quantity")
        .gt("quantity", 0)
        .not("expiry_date", "is", null)
        .gte("expiry_date", today)
        .order("expiry_date", { ascending: true })
        .order("id"));
      const map: Record<string, string> = {};
      for (const b of (data ?? []) as { product_id: string; expiry_date: string }[]) {
        if (!map[b.product_id]) map[b.product_id] = b.expiry_date;
      }
      return map;
    },
    staleTime: 10 * 60_000,
    gcTime: 30 * 60_000,
    refetchOnWindowFocus: false,
  });

  const { data: owners = [] } = useQuery({
    queryKey: ["owners"],
    meta: { manualRefresh: true },
    queryFn: () =>
      withSchemaFallback(
        "pet_owners.business",
        () => withSchemaFallback(
          "pet_owners.due_allowed",
          () => fetchAll<Owner>(() => (supabase as any).from("pet_owners").select("id,full_name,phone,address,customer_type,business,due_allowed").order("full_name").order("id")),
          () => fetchAll<Owner>(() => (supabase as any).from("pet_owners").select("id,full_name,phone,address,customer_type,business").order("full_name").order("id")),
        ),
        () => withSchemaFallback(
          "pet_owners.customer_type",
          () => fetchAll<Owner>(() => (supabase as any).from("pet_owners").select("id,full_name,phone,address,customer_type").order("full_name").order("id")),
          () => fetchAll<Owner>(() => supabase.from("pet_owners").select("id,full_name,phone,address").order("full_name").order("id")),
        ),
      ),
    staleTime: 10 * 60_000,
    gcTime: 30 * 60_000,
    refetchOnWindowFocus: false,
  });

  const { data: visitCountMap } = useQuery({
    queryKey: ["owner-visit-counts"],
    meta: { manualRefresh: true },
    queryFn: async () => {
      const data = await fetchAll<{ owner_id: string; status: string }>(() => supabase
        .from("sales")
        .select("owner_id,status")
        .not("owner_id", "is", null)
        .not("status", "in", '("void","refunded")')
        .order("id"), 200000);
      const ownerById = new Map(owners.map((o) => [o.id, o]));
      const map = new Map<string, number>();
      (data ?? []).forEach((s) => {
        const owner = ownerById.get(s.owner_id);
        const key = customerKey(owner);
        if (!key) return;
        map.set(key, (map.get(key) || 0) + 1);
      });
      return map;
    },
    enabled: owners.length > 0,
    staleTime: 2 * 60_000,
    gcTime: 10 * 60_000,
    refetchOnWindowFocus: false,
  });

  // B2B / wholesale customer: wholesale prices, and allowed users may change prices.
  const isAdmin = hasRole("admin");
  const isB2b = owners.find((o) => o.id === ownerId)?.customer_type === "b2b";
  const canEditPrice = isB2b && can("price_override");
  const isB2bRef = useRef(isB2b);
  // Out-of-stock selling is always off: only items in stock can be billed. Services have no stock limit.
  const oosAllowed = false;
  const oosRef = useRef(oosAllowed);
  isB2bRef.current = isB2b;
  const priceFor = (p: Product, b2b: boolean) =>
    b2b && p.wholesale_price != null ? Number(p.wholesale_price) : Number(p.selling_price);
  // Customer changed → lines not typed by hand take that customer's price.
  useEffect(() => {
    if (!products.length) return;
    setCart((c) => {
      let changed = false;
      const next = c.map((l) => {
        if (l.price_edited) return l;
        const p = products.find((x) => x.id === l.product_id);
        if (!p) return l;
        const price = priceFor(p, isB2b);
        if (Math.abs(price - l.unit_price) < 0.004 && l.list_price === price) return l;
        changed = true;
        return { ...l, unit_price: price, list_price: price, min_price: p.min_selling_price ?? null };
      });
      return changed ? next : c;
    });
  }, [isB2b, products]);
  const setLinePrice = (id: string, raw: string) =>
    setCart((c) => c.map((l) => (l.product_id === id ? { ...l, unit_price: Math.max(0, Number(raw) || 0), price_edited: true } : l)));
  const setLineDiscount = (id: string, raw: string) =>
    setCart((c) => c.map((l) => (l.product_id === id ? { ...l, discount: Math.min(Math.max(0, Number(raw) || 0), l.unit_price * l.quantity) } : l)));
  const belowMin = (l: CartLine) => l.min_price != null && l.unit_price < Number(l.min_price) - 0.004;

  const hasOwnerBiz = owners.length > 0 && "business" in owners[0];
  const ownersWithCount = useMemo(() => {
    // Only this business's customers (and those of both) are offered on this bill.
    const mine = hasOwnerBiz ? owners.filter((o) => bizMatches(o.business, project) || o.id === ownerId) : owners;
    if (!visitCountMap) return mine;
    return mine.map((o) => ({ ...o, visitCount: visitCountMap.get(customerKey(o)) || 0 }));
  }, [owners, visitCountMap, hasOwnerBiz, project, ownerId]);

  /** Same phone already a customer of the other business: offer to make them "Both" instead of a duplicate. */
  const adoptExistingCustomer = async (dup: Owner): Promise<string | null> => {
    if (!hasOwnerBiz || bizMatches(dup.business, project)) return dup.id;
    if (!confirm(`${dup.full_name} (${dup.phone ?? ""}) is a ${bizLabel(dup.business)} customer. Add them to ${projectLabel(project)} too?`)) return null;
    const { error } = await (supabase as any).from("pet_owners").update({ business: "both" }).eq("id", dup.id);
    if (error) { toast.error(error.message); return null; }
    qc.setQueryData<Owner[]>(["owners"], (old) => old?.map((o) => (o.id === dup.id ? { ...o, business: "both" } : o)));
    toast.success(`${dup.full_name} is now a customer of both businesses`);
    return dup.id;
  };


  // Pre-normalized search index so keystrokes don't re-lowercase the whole catalog.
  const index = useMemo(
    () => products.map((p) => ({
      p,
      name: p.name.toLowerCase(),
      sku: (p.sku ?? "").replace(/\s+/g, "").toLowerCase(),
      bc: (p.barcode ?? "").replace(/\s+/g, "").toLowerCase(),
    })),
    [products],
  );

  // O(1) scan lookup: barcode/SKU maps built once per catalog load instead of
  // scanning the whole product array on every Enter from the scanner.
  // Every product per code is kept: two products can share one barcode, and then
  // the cashier picks which one (instead of the first one being added silently).
  const scanMaps = useMemo(() => {
    const byBarcode = new Map<string, Product[]>();
    const bySku = new Map<string, Product[]>();
    const push = (m: Map<string, Product[]>, k: string, p: Product) => {
      const a = m.get(k);
      if (a) a.push(p); else m.set(k, [p]);
    };
    for (const it of index) {
      if (it.bc) push(byBarcode, it.bc, it.p);
      if (it.sku) push(bySku, it.sku, it.p);
    }
    return { byBarcode, bySku };
  }, [index]);
  /** Every product whose barcode or SKU is exactly this code (one product counted once). */
  const codeHits = useCallback((code: string): Product[] => {
    const all = [...(scanMaps.byBarcode.get(code) ?? []), ...(scanMaps.bySku.get(code) ?? [])];
    return all.filter((p, i) => all.findIndex((q) => q.id === p.id) === i);
  }, [scanMaps]);
  // Same-barcode chooser: picking a product adds it to the cart straight away.
  const [dupPick, setDupPick] = useState<{ code: string; list: Product[] } | null>(null);
  const [dupHi, setDupHi] = useState(0);
  const openDupPick = (code: string, list: Product[]) => {
    // In-stock products first, so the usual choice is on top.
    const sorted = [...list].sort((a, b) => Number(!!b.is_service || b.stock_quantity > 0) - Number(!!a.is_service || a.stock_quantity > 0));
    setDupHi(0);
    setDupPick({ code, list: sorted });
  };

  // Deferred query keeps typing/scanning responsive while the grid catches up.
  const deferredQ = useDeferredValue(q);

  // Category filter: works together with the search.
  const [catId, setCatId] = useState<string>("all");
  useEffect(() => { setCatId("all"); }, [project]);
  const catChips = useMemo(() => {
    const used = new Set(products.map((p) => p.category_id).filter(Boolean));
    return posCats.filter((c) => asProject(c.project) === project && used.has(c.id));
  }, [posCats, products, project]);

  // Units sold per product over the last 90 days — best sellers are shown
  // first, and among equally good matches the best seller wins.
  const { data: soldMap } = useQuery({
    queryKey: ["pos-best-sellers"],
    meta: { manualRefresh: true },
    staleTime: 30 * 60_000,
    gcTime: 60 * 60_000,
    refetchOnWindowFocus: false,
    queryFn: async () => {
      const since = new Date(Date.now() - 90 * 86400000).toISOString();
      const rows = await fetchAll<{ product_id: string | null; quantity: number }>(() =>
        supabase
          .from("sale_items")
          .select("product_id,quantity,sales!inner(created_at,status)")
          .gte("sales.created_at", since)
          .neq("sales.status", "void")
          .not("product_id", "is", null)
          .order("id") as any,
      200000);
      const m = new Map<string, number>();
      for (const r of rows) if (r.product_id) m.set(r.product_id, (m.get(r.product_id) ?? 0) + Number(r.quantity || 0));
      return m;
    },
  });

  // Typo-tolerant search ranked for a cashier: a match at the start of a word
  // beats one in the middle, which beats a near-miss spelling; inside each of
  // those, the best-selling product comes first.
  const searchProducts = useCallback(
    (text: string, limit: number) => {
      const s = text.replace(/\s+/g, " ").trim();
      const sold = (id: string) => soldMap?.get(id) ?? 0;
      const inCat = (p: Product) => catId === "all" || p.category_id === catId;
      if (!s) {
        return products.filter(inCat)
          .sort((a, b) => sold(b.id) - sold(a.id))
          .slice(0, limit)
          .map((p) => ({ p, ranges: [] as MatchRange[] }));
      }
      const scored: { p: Product; ranges: MatchRange[]; tier: number; score: number }[] = [];
      for (const it of index) {
        if (!inCat(it.p)) continue;
        const m = fuzzyMatch(it.p.name, s);
        if (m) {
          const tier = m.score >= 1100 ? 3 : m.score >= 900 ? 2 : 1;
          scored.push({ p: it.p, ranges: m.ranges, tier, score: m.score });
        } else if (codeMatch(it.p.sku, s) || codeMatch(it.p.barcode, s)) {
          scored.push({ p: it.p, ranges: [], tier: 4, score: 900 });
        }
      }
      scored.sort((a, b) => b.tier - a.tier || sold(b.p.id) - sold(a.p.id) || b.score - a.score);
      return scored.slice(0, limit);
    },
    [index, products, soldMap, catId],
  );

  // A picked category shows all of its products; otherwise the top matches / best sellers.
  const filtered = useMemo(() => searchProducts(deferredQ, catId === "all" ? 40 : 500), [searchProducts, deferredQ, catId]);

  // Search inside the mobile cart sheet so more products can be added without
  // closing the cart.
  const sheetResults = useMemo(
    () => (sheetQ.trim() ? searchProducts(sheetQ, 12) : ([] as { p: Product; ranges: MatchRange[] }[])),
    [searchProducts, sheetQ],
  );

  // ---- Keyboard-first desktop flow -------------------------------------------
  // Search → Enter → Qty → Enter → (repeat) → empty Enter → Customer → Enter →
  // Paid → Enter (bill saved) → Enter (print) → Enter (new sale).
  // While typing, only the single closest match is marked (the one Enter takes);
  // the arrow keys move the mark. Nothing is marked when the box is empty.
  const [hi, setHi] = useState(-1);
  useEffect(() => setHi(deferredQ.trim() ? 0 : -1), [deferredQ]);
  const [qtyFor, setQtyFor] = useState<Product | null>(null);
  const [qtyText, setQtyText] = useState("1");
  const qtyRef = useRef<HTMLInputElement>(null);
  const paidRef = useRef<HTMLInputElement>(null);
  const [customerSignal, setCustomerSignal] = useState(0);
  const isDesktop = () => typeof window !== "undefined" && window.matchMedia("(min-width: 1024px)").matches;
  const focusSearch = useCallback(() => {
    setTimeout(() => searchRef.current?.focus(), 0);
  }, []);






  // Ref keeps addToCart identity stable so memoized product cards never re-render.
  const expiryRef = useRef(expiryMap);
  expiryRef.current = expiryMap;

  const warnStock = useCallback((p: Product) => {
    const threshold = Number(p.low_stock_threshold ?? 0);
    if (threshold > 0 && Number(p.stock_quantity) <= threshold) {
      toast.warning(`${p.name}: only ${p.stock_quantity} ${p.unit ?? ""} left (reorder at ${threshold})`);
    }
    const exp = expiryRef.current[p.id];
    if (exp) {
      const days = Math.ceil((new Date(exp).getTime() - Date.now()) / 86400000);
      if (days <= 30) toast.warning(`${p.name}: nearest batch expires in ${days} day${days === 1 ? "" : "s"} (${exp})`);
    }
  }, []);

  // Same product again → its existing cart line grows (no duplicate lines).
  const addToCart = useCallback((p: Product, qty = 1) => {
    const stock = Number(p.stock_quantity);
    if (!p.is_service && !(priceFor(p, isB2bRef.current) > 0)) {
      toast.error(`${p.name.trim()}: selling price is ৳0 — set the price in Inventory first`);
      return;
    }
    if (!oosRef.current && !p.is_service) {
      const inCart = cartRef.current.find((l) => l.product_id === p.id)?.quantity ?? 0;
      if (inCart + qty > stock) {
        toast.error(stock - inCart > 0
          ? `${p.name}: only ${Math.max(0, stock - inCart)} more in stock`
          : `${p.name}: out of stock — add stock first (Purchase / Stock Count)`);
        return;
      }
    }
    if (!p.is_service) warnStock(p);
    setCart((c) => {
      const found = c.find((l) => l.product_id === p.id);
      if (found) {
        return c.map((l) => l.product_id === p.id ? { ...l, quantity: l.quantity + qty } : l);
      }
      const price = isB2bRef.current && p.wholesale_price != null ? Number(p.wholesale_price) : Number(p.selling_price);
      return [...c, {
        product_id: p.id, name: p.name, unit_price: price, list_price: price, min_price: p.min_selling_price ?? null,
        quantity: qty, discount: 0, tax_percent: Number(p.tax_percent),
        stock_quantity: stock, loose: !!p.loose_sale, service: !!p.is_service,
        low_stock_threshold: p.low_stock_threshold,
        nearest_expiry: expiryRef.current[p.id] ?? null,
      }];
    });
  }, [warnStock]);
  addToCartRef.current = addToCart;

  // Scanner debounce: hardware scanners often fire the same code twice (double
  // trigger / repeated Enter). Ignore an identical code within 600ms; a repeat
  // of the same product on purpose still works after that window or via +.
  const lastScanRef = useRef<{ code: string; at: number }>({ code: "", at: 0 });
  const filteredRef = useRef(filtered);
  filteredRef.current = filtered;
  const hiRef = useRef(hi);
  hiRef.current = hi;

  const [desktop, setDesktop] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(min-width: 1024px)");
    const on = () => setDesktop(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);

  // Keep the highlighted card on screen while moving with the arrow keys.
  useEffect(() => {
    if (!desktop) return;
    document.querySelector<HTMLElement>('[data-pos-grid] [data-active]')?.scrollIntoView({ block: "nearest" });
  }, [hi, desktop]);

  const openQty = (p: Product) => {
    setQtyFor(p);
    setQtyText("1");
  };
  const closeQty = () => {
    setQtyFor(null);
    // Old text is selected, so the next letters typed replace it.
    setTimeout(() => { searchRef.current?.focus(); searchRef.current?.select(); }, 0);
  };

  const confirmQty = () => {
    if (!qtyFor) return;
    const n = Math.min(99999, qtyFor.loose_sale ? round3(Number(qtyText)) : Math.floor(Number(qtyText)));
    if (!(n > 0)) { toast.error(qtyFor.loose_sale ? "Enter a quantity above 0 (e.g. 0.5)" : "Enter a quantity of 1 or more"); return; }
    addToCart(qtyFor, n);
    setQtyFor(null);
    setQ("");
    focusSearch();
    if (!isDesktop()) setCartOpen(true);
  };

  const handleScanKey = useCallback((e: React.KeyboardEvent<HTMLInputElement>) => {
    const list = filteredRef.current;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (!list.length) return;
      e.preventDefault();
      setHi((h) => (e.key === "ArrowDown" ? Math.min(list.length - 1, h + 1) : Math.max(0, h - 1)));
      return;
    }
    if (e.key === "Escape") {
      if (e.currentTarget.value) { e.preventDefault(); setQ(""); }
      return;
    }
    if (e.key !== "Enter") return;
    // Read straight from the input element, NOT from React state: a hardware
    // scanner types the whole code + Enter faster than state can flush, so `q`
    // can still hold the *previous* code (which added the wrong product).
    const typed = e.currentTarget.value;
    const raw = typed.replace(/\s+/g, "");
    if (!raw) {
      // Empty search + Enter = products done → go to the customer step.
      if (isDesktop() && cart.length > 0) {
        e.preventDefault();
        setCustomerSignal((n) => n + 1);
      }
      return;
    }
    e.preventDefault();
    const norm = raw.toLowerCase();

    const now = Date.now();
    const last = lastScanRef.current;
    if (last.code === norm && now - last.at < 250) {
      setQ("");
      return; // duplicate scan burst — swallow it
    }
    lastScanRef.current = { code: norm, at: now };

    // 1) Exact barcode, 2) exact SKU — both O(1) map hits. Scanned codes are
    // added straight away (qty 1): a scanner cannot type a quantity.
    const hits = codeHits(norm);
    if (hits.length > 1) {
      setQ("");
      openDupPick(raw, hits);
      return;
    }
    let target: Product | null = hits[0] ?? null;
    // 3) Unique SKU prefix (short internal codes typed by staff).
    if (!target) {
      let hit: Product | null = null;
      let count = 0;
      for (const [sku, ps] of scanMaps.bySku) {
        if (sku.startsWith(norm)) { hit = ps[0]; count += ps.length; if (count > 1) break; }
      }
      if (count === 1) target = hit;
    }
    if (target) {
      addToCart(target);
      setQ("");
      if (window.matchMedia("(max-width: 1023px)").matches) setCartOpen(true);
      return;
    }

    // 4) Typed name: take the highlighted result (results are computed from
    // exactly what is in the box, so a lagging grid can't pick a wrong item).
    const visibleForThis = deferredQ === typed;
    const results = visibleForThis ? list : searchProducts(typed, 40);
    const pick = results[visibleForThis && hiRef.current >= 0 ? Math.min(hiRef.current, results.length - 1) : 0]?.p ?? null;
    if (!pick) {
      lastScanRef.current = { code: "", at: 0 };
      const other = otherProjectHit(raw);
      if (other) { setQ(""); handleOtherProject(other); return; }
      toast.error(`No product for "${typed.trim()}"`);
      return;
    }
    openQty(pick); // Product → Enter → Quantity pop-up → Enter
  }, [scanMaps, codeHits, addToCart, deferredQ, cart.length, searchProducts, project, allProducts]);




  function updateQty(id: string, delta: number) {
    setCart((c) => c.map((l) => {
      if (l.product_id !== id) return l;
      // Loose products step by half (1 → 1.5 → 2).
      let next = round3(l.quantity + (l.loose ? delta / 2 : delta));
      if (!oosRef.current && !l.service && delta > 0 && next > l.stock_quantity) {
        toast.error(`${l.name}: only ${Math.max(0, l.stock_quantity)} in stock`);
        next = l.quantity;
      }
      return { ...l, quantity: Math.max(0, next) };
    }).filter((l) => l.quantity > 0));
  }

  // Text being typed in a loose line's box ("0." while typing 0.5).
  const [qtyDraft, setQtyDraft] = useState<Record<string, string>>({});
  function setQty(id: string, raw: string, loose = false) {
    if (loose) {
      const t = raw.replace(",", ".").replace(/[^0-9.]/g, "").replace(/(\..*)\./g, "$1");
      setQtyDraft((d) => ({ ...d, [id]: t }));
      const v = t === "" || t === "." ? 0 : Math.min(99999, round3(Number(t)));
      setCart((c) => c.map((l) => (l.product_id === id ? { ...l, quantity: v } : l)));
      return;
    }
    const digits = raw.replace(/[^0-9]/g, "");
    const value = digits === "" ? 0 : Math.min(99999, parseInt(digits, 10));
    // Keep the line while the box is being edited: clearing the field to type a
    // new number used to delete the item from the cart instantly.
    setCart((c) => c.map((l) => (l.product_id === id ? { ...l, quantity: value } : l)));
  }

  function dropEmptyLine(id: string) {
    setCart((c) => c.filter((l) => l.product_id !== id || l.quantity > 0));
  }

  function remove(id: string) { setCart((c) => c.filter((l) => l.product_id !== id)); }

  const totals = useMemo(() => {
    let sub = 0, tax = 0;
    for (const l of cart) {
      const lineSub = l.unit_price * l.quantity - l.discount;
      const lineTax = lineSub * (l.tax_percent / 100);
      sub += lineSub; tax += lineTax;
    }
    // Invoice discount can never be negative or larger than the bill; the
    // server stores exactly what we send, so an over-discount used to fail
    // (negative total) or a negative one silently increased the bill.
    const appliedDiscount = Math.min(Math.max(0, discount), Math.max(0, sub + tax));
    const total = Math.max(0, sub + tax - appliedDiscount);
    return { sub, tax, total, discount: appliedDiscount };
  }, [cart, discount]);

  const itemCount = cart.reduce((n, l) => n + l.quantity, 0);
  const hasZeroQty = cart.some((l) => !(l.quantity > 0));

  const { data: deliveryMen = [], refetch: refetchDeliveryMen, error: deliveryMenError, isLoading: deliveryMenLoading } = useQuery({
    queryKey: ["delivery-men", "active"],
    enabled: delOn,
    queryFn: () => fetchDeliveryMen(false),
  });
  // Address comes from the chosen customer; the cashier can still edit it.
  useEffect(() => {
    if (!delOn) return;
    const o = ownerId ? owners.find((x) => x.id === ownerId) : null;
    setDelAddress(o?.address ?? "");
  }, [delOn, ownerId, owners]);
  useEffect(() => {
    if (delOn && !delManId && deliveryMen.length === 1) setDelManId(deliveryMen[0].id);
  }, [delOn, delManId, deliveryMen]);
  const delChargeNum = delOn ? Math.max(0, Number(delCharge) || 0) : 0;
  // The delivery charge is part of the bill: it is paid with it, goes to the
  // cash drawer, counts in sales and is pure profit (no cost).
  const grandTotal = Math.round((totals.total + delChargeNum) * 100) / 100;
  // Only this business's older due is shown and cleared here; the other one is shown for info.
  const prev = usePreviousDue(ownerId || null, project);
  const otherPrev = usePreviousDue(ownerId || null, project === "ss" ? "pcv" : "ss");
  const prevDue = prev.total;
  const { data: creditBalance = 0 } = useQuery({
    queryKey: ["credit-balance", ownerId || null],
    enabled: !!ownerId,
    queryFn: async () => {
      const { data, error } = await (supabase.rpc as any)("customer_credit_balance", { _owner_id: ownerId });
      if (error) return 0; // older database without store credit
      return Number(data) || 0;
    },
  });
  useEffect(() => { setUseCredit(false); }, [ownerId]);
  const creditUse = useCredit && ownerId ? Math.round(Math.min(creditBalance, grandTotal) * 100) / 100 : 0;
  // Left to pay after store credit, before the payment charge.
  const basePayable = Math.round((grandTotal - creditUse) * 100) / 100;
  // Payment charge: a percent of the part paid by bKash / Nagad / Rocket / card / bank, rounded up to whole taka.
  const { data: chargePercent = 1.1 } = useQuery({
    queryKey: ["payment-charge-percent"],
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const c = await syncClinicFromServer().catch(() => getClinic());
      const v = Number(c.paymentChargePercent);
      return Number.isFinite(v) && v >= 0 ? v : 1.1;
    },
  });
  const payCharge = useMemo(() => {
    if (method === "due" || chargeWaived || !(chargePercent > 0) || basePayable <= 0) return { fee: 0, label: "", base: 0 };
    const extrasAll = extraPays.reduce((t, e) => t + (Number(e.amount) || 0), 0);
    const used = new Set<string>();
    let base = 0;
    for (const e of extraPays) if (CHARGED_METHODS.has(e.method) && Number(e.amount) > 0) { base += Number(e.amount); used.add(e.method); }
    if (CHARGED_METHODS.has(method)) {
      const left = Math.max(basePayable - extrasAll, 0);
      const mainPart = paidAmount === "" ? left : Math.min(Number(paidAmount) || 0, left);
      if (mainPart > 0) { base += mainPart; used.add(method); }
    }
    base = Math.min(base, basePayable);
    if (base <= 0) return { fee: 0, label: "", base: 0 };
    const fee = Math.ceil(base * chargePercent / 100 - 1e-9);
    const names = [...used].map((m) => METHOD_LABELS[m as PayMethod] ?? m).join(" + ");
    return { fee, label: `${names} charge ${chargePercent}%`, base };
  }, [method, chargeWaived, chargePercent, basePayable, extraPays, paidAmount]);
  // What is left to pay: after store credit, with the payment charge.
  const payable = Math.round((basePayable + payCharge.fee) * 100) / 100;
  // The whole bill including the payment charge.
  const billGrand = Math.round((grandTotal + payCharge.fee) * 100) / 100;
  const resetDelivery = () => {
    setDelOn(false); setDelManId(""); setDelCharge(""); setDelAddress(""); setDelNote("");
    setDelAdding(false); setDelNewName(""); setDelNewPhone("");
  };
  const addDeliveryMan = useMutation({
    mutationFn: () => saveDeliveryMan({ name: delNewName, phone: delNewPhone || null }),
    onSuccess: async (m) => {
      await refetchDeliveryMen();
      setDelManId(m.id); setDelAdding(false); setDelNewName(""); setDelNewPhone("");
      toast.success(`Delivery man ${m.name} added`);
    },
    onError: (e: any) => toast.error(e.message ?? "Could not add delivery man"),
  });

  const sendWhatsApp = useWhatsAppInvoice();
  const checkout = useMutation({
    mutationFn: async () => {
      if (!shiftOpen) throw new Error("Cash drawer is not open. Please open a shift from Cash Drawer before making sales.");
      if (cart.length === 0) throw new Error("Cart is empty");
      const zeroLine = cart.find((l) => !(l.quantity > 0));
      if (zeroLine) throw new Error(`Set a quantity for ${zeroLine.name} or remove it`);
      // Prices may have changed since POS was opened (Inventory, Purchases, another counter).
      // Re-read them; lines whose price was not typed by hand take today's price.
      // The customer may have been made B2B / retail on another screen or device.
      if (ownerId && !schemaMissing("pet_owners.customer_type")) {
        const { data: o, error: oErr } = await (supabase as any).from("pet_owners").select("customer_type").eq("id", ownerId).maybeSingle();
        if (!oErr && o && (o.customer_type === "b2b") !== isB2b) {
          await qc.invalidateQueries({ queryKey: ["owners"] });
          throw new Error(`This customer is now ${o.customer_type === "b2b" ? "B2B / wholesale" : "retail"} — prices were updated. Check the bill and press Charge again.`);
        }
      }
      // Re-read only the products in the cart (not the whole list).
      const fresh = await loadPosProductsByIds([...new Set(cart.map((l) => l.product_id).filter(Boolean))] as string[]);
      const byId = new Map(fresh.map((p) => [p.id, p]));
      const changes: string[] = [];
      const repriced = cart.map((l) => {
        const p = byId.get(l.product_id);
        if (!p) return l;
        const list = priceFor(p, isB2b);
        // Today's stock and service flag, read just now (another counter may have sold some).
        const next = {
          ...l, list_price: list, min_price: p.min_selling_price ?? null,
          stock_quantity: Number(p.stock_quantity), service: !!p.is_service,
        };
        if (!l.price_edited && Math.abs(list - l.unit_price) > 0.004) {
          changes.push(`${l.name.trim()}: ৳${l.unit_price.toFixed(2)} → ৳${list.toFixed(2)}`);
          next.unit_price = list;
        }
        return next;
      });
      setCart(repriced);
      if (!oosAllowed) {
        // Same product on two lines counts together.
        const need = new Map<string, number>();
        for (const l of repriced) if (!l.service) need.set(l.product_id, (need.get(l.product_id) ?? 0) + l.quantity);
        const over = repriced.find((l) => !l.service && (need.get(l.product_id) ?? 0) > l.stock_quantity + 1e-9);
        if (over) throw new Error(`${over.name.trim()}: only ${Math.max(0, over.stock_quantity)} in stock — lower the quantity, or add the stock first (Purchase / Stock Count).`);
        const free = repriced.find((l) => !l.service && !(Number(l.list_price) > 0));
        if (free) throw new Error(`${free.name.trim()}: price is ৳0 — set the selling price in Inventory first.`);
      }
      if (changes.length) {
        throw new Error(`Price updated — ${changes.join(", ")}. Check the bill and press Charge again.`);
      }
      const lowLine = repriced.find(belowMin);
      if (lowLine && !isAdmin) throw new Error(`${lowLine.name.trim()} is below its minimum price ৳${Number(lowLine.min_price).toFixed(2)} — only an admin can sell it lower`);
      if (delOn) {
        if (!delManId) throw new Error("Choose a delivery man (or turn Delivery off)");
        if (!(Number(delCharge || 0) >= 0)) throw new Error("Delivery charge must be 0 or more");
      }
      // This bill is paid first; anything more clears the customer's older dues
      // (oldest first). Only what is left after that is change.
      const tender = tenderList(method, paidAmount, extraPays, payable);
      const split = splitPayments(tender, payable, ownerId ? prevDue : 0);
      const paid = split.billPaid;
      if (payable - paid > 0.009 && !ownerId) {
        throw new Error("Select a customer for a due sale — the due must be assigned to someone.");
      }
      // Due is closed: only COD (courier / local delivery) or a verified customer may keep a due.
      const verified = !!owners.find((o) => o.id === ownerId)?.due_allowed;
      if (payable - paid > 0.009 && method !== "due" && !verified) {
        throw new Error("Due is closed — take the full payment, or tick COD for a courier / local delivery bill.");
      }
      const items = cart.map((l) => {
        const lineSub = l.unit_price * l.quantity - l.discount;
        const lineTax = lineSub * (l.tax_percent / 100);
        return { product_id: l.product_id || null, name: l.name, quantity: l.quantity, unit_price: l.unit_price, discount: l.discount, tax: lineTax };
      });
      if (delOn && delChargeNum > 0) {
        items.push({ product_id: null, name: DELIVERY_LINE_NAME, quantity: 1, unit_price: delChargeNum, discount: 0, tax: 0 });
      }
      if (payCharge.fee > 0) {
        items.push({ product_id: null, name: payCharge.label, quantity: 1, unit_price: payCharge.fee, discount: 0, tax: 0 });
      }
      // One payment per method (split payment = several).
      const payments = [
        ...(creditUse > 0.004 ? [{ method: "credit", amount: creditUse, reference: null }] : []),
        ...split.bill.map((p) => ({ method: p.method, amount: p.amount, reference: null })),
      ];

      const args = { _owner_id: ownerId || null, _items: items, _payments: payments, _discount: totals.discount, _notes: null };
      const cod = method === "due";
      const wrong = cart.find((l) => { const p = byId.get(l.product_id); return p && asProject(p.project) !== project; });
      if (wrong) throw new Error(`${wrong.name.trim()} is not a ${projectLabel(project)} product — remove it and sell it on a separate bill.`);
      // create_project_sale = the normal POS sale (create_pos_sale) + project and its own invoice number.
      let { data, error } = await (supabase.rpc as any)("create_project_sale", { _project: project, ...args, _cod: cod });
      const noProjectFn = !!error && (error.code === "PGRST202" || /create_project_sale/.test(error.message ?? ""));
      if (noProjectFn && project === "ss") {
        throw new Error("Sasthya Seba bills need the Projects database update. Ask the admin to run the SQL first.");
      }
      if (noProjectFn) ({ data, error } = await (supabase.rpc as any)("create_pos_sale", args));
      // create_pos_sale checks who may change prices and the minimum price, and logs every change.
      if (noProjectFn && error && (error.code === "PGRST202" || /create_pos_sale/.test(error.message ?? ""))) {
        // Older database without the B2B update: only plain prices can be sold.
        const changedPrice = cart.some((l) => l.list_price != null && Math.abs(l.unit_price - l.list_price) > 0.004);
        if (changedPrice) throw new Error("Price changes need the latest database update (B2B SQL). Ask the admin to run it.");
        ({ data, error } = await (supabase.rpc as any)("create_sale", args));
      }
      if (error) throw error;
      const rpc = data as { sale_id: string; invoice_no: string; total: number; paid: number; due: number };
      const ownerObj = ownerId ? owners.find((o) => o.id === ownerId) ?? null : null;
      const snapshot: Receipt = {
        sale_id: rpc.sale_id,
        invoice_no: rpc.invoice_no,
        project,
        total: Number(rpc.total),
        paid: Number(rpc.paid),
        due: Number(rpc.due),
        subtotal: totals.sub + (delOn ? delChargeNum : 0) + payCharge.fee,
        tax: totals.tax,
        discount: totals.discount,
        method: payments.length > 1 ? payments.map((p) => p.method).join(" + ") : payments[0]?.method ?? method,
        payments: payments.map((p) => ({ method: p.method, amount: p.amount, reference: null })),
        issued_at: new Date().toISOString(),
        owner: ownerObj ? { full_name: ownerObj.full_name, phone: ownerObj.phone } : null,
        items: items.map((it) => ({
          name: it.name,
          quantity: it.quantity,
          unit_price: it.unit_price,
          discount: it.discount,
          tax: it.tax,
          line_total: it.unit_price * it.quantity - it.discount + it.tax,
        })),
      };
      if (resumedBill) {
        const { data: saleRow } = await supabase
          .from("sales")
          .select("id")
          .eq("invoice_no", rpc.invoice_no)
          .maybeSingle();
        await markHeldBillConverted(resumedBill.id, saleRow?.id ?? null);
      }
      if (delOn) {
        // Rider / address record. The charge is already a line on the bill.
        try {
          await createDelivery({ saleId: rpc.sale_id, deliveryManId: delManId, charge: delChargeNum, address: delAddress, note: delNote });
          const man = deliveryMen.find((m) => m.id === delManId);
          snapshot.delivery =
            deliveryForReceipt(await fetchActiveDelivery(rpc.sale_id)) ??
            { kind: "local", charge: delChargeNum, man: man?.name ?? null, manPhone: man?.phone ?? null, address: delAddress || null, status: "Pending" };
          if (snapshot.delivery && delChargeNum > 0) snapshot.delivery.inBill = true;
        } catch (e: any) {
          toast.error(`Bill saved, but the delivery was not created: ${e?.message ?? e}. Use "Send for delivery".`);
        }
      }
      if (ownerId) {
        // Older dues: show them on the bill and clear them with any extra paid.
        try {
          snapshot.prevDue = split.old.length
            ? await payPreviousDues(ownerId, split.old, rpc.sale_id, rpc.invoice_no, project)
            : await fetchOpenBills(ownerId, rpc.sale_id, project).then((b) => {
                const before = Math.round(b.reduce((a, x) => a + x.due, 0) * 100) / 100;
                return { before, paid: 0, after: before };
              });
        } catch (e: any) {
          toast.error(`Bill saved, but the previous due was not collected: ${e?.message ?? e}. Collect it from Due Bills.`);
        }
      }
      return snapshot;
    },
    onSuccess: (r) => {
      const soldLines = cart; // still the sold cart here (cleared below)
      toast.success(
        Number(r.due) > 0.009
          ? `Bill ${r.invoice_no} saved as pending — ৳ ${Number(r.due).toFixed(2)} unpaid`
          : `Sale ${r.invoice_no} recorded`,
      );

      setReceipt(r);
      // Send the invoice to the customer's WhatsApp automatically (Cloud API).
      void sendWhatsApp(r, r.sale_id, { auto: true });
      setCart([]); setDiscount(0); setPaidAmount(""); setExtraPays([]); setOwnerId(""); setResumedBill(null); setChargeWaived(false); setCartOpen(false); setUseCredit(false);
      qc.invalidateQueries({ queryKey: ["credit-balance"] });
      resetDelivery();
      // Stock of what was just sold is lowered here — no need to reload the whole product list.
      const sold = new Map<string, number>();
      for (const l of soldLines) sold.set(l.product_id, (sold.get(l.product_id) ?? 0) + l.quantity);
      qc.setQueryData<Product[]>(["pos-products"], (list) =>
        list?.map((p) => (sold.has(p.id) ? { ...p, stock_quantity: Number(p.stock_quantity) - (sold.get(p.id) ?? 0) } : p)));
    },
    onError: (e: Error) => toast.error(e.message),
  });

  // One click: the current cart goes on hold and the counter is free for the
  // next customer. A bill that was taken back from hold keeps its number.
  const holdCurrentCart = async () => {
    if (cart.length === 0) throw new Error("Cart is empty");
    const ownerObj = ownerId ? owners.find((o) => o.id === ownerId) ?? null : null;
    const input = {
        owner_id: ownerId || null,
        customer_name: ownerObj?.full_name ?? null,
        customer_phone: ownerObj?.phone ?? null,
        items: cart.map((l) => ({
          product_id: l.product_id || null,
          name: l.name,
          unit_price: l.unit_price,
          quantity: l.quantity,
          discount: l.discount,
          tax_percent: l.tax_percent,
        })),
        discount,
        note: resumedBill?.note ?? null,
        channel: resumedBill?.channel ?? "counter",
        project,
    };
    return resumedBill ? updateHeldBill(resumedBill.id, input) : saveHeldBill(input);
  };

  const clearCart = () => {
    setCart([]); setDiscount(0); setPaidAmount(""); setExtraPays([]); setOwnerId(""); setResumedBill(null); setChargeWaived(false);
  };

  const holdBill = useMutation({
    mutationFn: async (opts?: { printWindow?: Window | null; kind?: "thermal" | "a4" }) => ({ bill: await holdCurrentCart(), opts }),
    onSuccess: ({ bill: b, opts }) => {
      toast.success(`Bill ${b.bill_no} on hold — tap Held to bring it back.`);
      if (opts?.kind) void printHeldBill(b, opts.kind, opts.printWindow);
      clearCart();
      setCartOpen(false);
      setTimeout(() => searchRef.current?.focus(), 50);
    },
    onError: (e: Error, opts) => { opts?.printWindow?.close(); toast.error(e.message); },
  });

  // Bring a held bill back. Whatever is in the cart now is put on hold first,
  // so nothing is lost when switching between customers.
  const resumeHeld = useMutation({
    mutationFn: async (bill: HeldBill) => {
      let parked: HeldBill | null = null;
      if (cart.length > 0 && resumedBill?.id !== bill.id) parked = await holdCurrentCart();
      return { bill, parked };
    },
    onSuccess: ({ bill, parked }) => {
      if (resumedBill?.id === bill.id) {
        setHeldOpen(false);
        return;
      }
      if (!loadHeldBill(bill)) {
        toast.error(`Bill ${bill.bill_no} has no items`);
        return;
      }
      setHeldOpen(false);
      toast.success(
        parked
          ? `Bill ${parked.bill_no} put on hold · ${bill.bill_no} is back in the cart`
          : `Bill ${bill.bill_no} is back in the cart`,
      );
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const discardHeld = useMutation({
    mutationFn: (bill: HeldBill) => cancelHeldBill(bill.id),
    onSuccess: (_d, bill) => {
      if (resumedBill?.id === bill.id) setResumedBill(null);
      toast.success(`Held bill ${bill.bill_no} removed`);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const createCustomer = useMutation({
    mutationFn: async () => {
      const name = newCustName.trim();
      const phone = newCustPhone.trim();
      if (!name) throw new Error("Customer name is required");
      if (phone) {
        const dup = owners.find((o) => (o.phone ?? "").replace(/\s+/g, "") === phone.replace(/\s+/g, ""));
        if (dup) {
          const id = await adoptExistingCustomer(dup);
          if (!id) throw new Error("Not saved — this phone number already belongs to a customer");
          return dup;
        }
      }
      const row = { full_name: name, phone: phone || null, gender: newCustGender || null };
      const { data, error } = await (supabase as any).from("pet_owners")
        .insert(hasOwnerBiz ? { ...row, business: newCustBiz } : row)
        .select("id,full_name,phone").single();
      if (error) throw error;
      return { ...(data as Owner), business: hasOwnerBiz ? newCustBiz : undefined };
    },
    onSuccess: (o) => {
      toast.success(`Customer "${o.full_name}" saved`);
      qc.invalidateQueries({ queryKey: ["owners"] });
      qc.invalidateQueries({ queryKey: ["pet_owners"] });
      setOwnerId(o.id);
      setNewCustOpen(false);
      setNewCustName(""); setNewCustPhone(""); setNewCustGender(""); setNewCustBiz(project);
    },
    onError: (e: Error) => toast.error(e.message),
  });




  // Customer typed in the search but not on the list → "Add" saves it in one click.
  const quickAddCustomer = async (name: string, phone: string | null): Promise<string | null> => {
    try {
      if (phone) {
        const dup = owners.find((o) => (o.phone ?? "").replace(/\D/g, "").replace(/^88/, "") === phone);
        if (dup) return await adoptExistingCustomer(dup);
      }
      // New customer belongs to the business of this bill.
      const { data, error } = await (supabase as any).from("pet_owners")
        .insert(hasOwnerBiz ? { full_name: name, phone, business: project } : { full_name: name, phone })
        .select("id,full_name,phone").single();
      if (error) throw error;
      const o = { ...(data as Owner), business: hasOwnerBiz ? project : undefined };
      // Show the new customer at once, before the list reloads.
      qc.setQueryData<Owner[]>(["owners"], (old) => (old ? [...old, o] : [o]));
      qc.invalidateQueries({ queryKey: ["owners"] });
      qc.invalidateQueries({ queryKey: ["pet_owners"] });
      toast.success(`Customer "${o.full_name}" added`);
      return o.id;
    } catch (e: any) {
      toast.error(e?.message ?? "Could not add the customer");
      return null;
    }
  };

  // Product grid or list — remembered on this device.
  const [view, setViewState] = useState<"grid" | "list">(() => {
    try { return localStorage.getItem("pos.view") === "list" ? "list" : "grid"; } catch { return "grid"; }
  });
  const setView = (v: "grid" | "list") => {
    setViewState(v);
    try { localStorage.setItem("pos.view", v); } catch { /* ignore */ }
  };

  // Which print the Enter key triggers on the "Sale complete" screen.
  const [enterPrint, setEnterPrintState] = useState<"thermal" | "a4">(() => {
    try { return localStorage.getItem("pos.enterPrint") === "a4" ? "a4" : "thermal"; } catch { return "thermal"; }
  });
  const setEnterPrint = (v: "thermal" | "a4") => {
    setEnterPrintState(v);
    try { localStorage.setItem("pos.enterPrint", v); } catch { /* ignore */ }
  };
  const newSaleRef = useRef<HTMLButtonElement>(null);
  const thermalRef = useRef<HTMLButtonElement>(null);
  const a4Ref = useRef<HTMLButtonElement>(null);
  const afterPrint = () => setTimeout(() => newSaleRef.current?.focus(), 300);

  // Desktop shortcuts: F2 search, F4 customer, F9 pay.
  useEffect(() => {
    if (!desktop) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "F2") { e.preventDefault(); setQtyFor(null); searchRef.current?.focus(); }
      else if (e.key === "F4") { e.preventDefault(); setCustomerSignal((n) => n + 1); }
      else if (e.key === "F9") { e.preventDefault(); paidRef.current?.focus(); paidRef.current?.select(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [desktop]);

  const renderCartBody = (isDesk: boolean) => {
    const owed = ownerId ? prevDue : 0;
    const sp = splitPayments(tenderList(method, paidAmount, extraPays, payable), payable, owed);
    const splitOn = method !== "due" && extraPays.length > 0;
    const extraSum = extraPays.reduce((t, e) => t + (Number(e.amount) || 0), 0);
    const paidNow = sp.billPaid;
    const dueNow = Math.max(0, payable - paidNow);
    const change = method !== "due" && (paidAmount !== "" || splitOn) ? sp.change : 0;
    const billTotal = billGrand;
    const delId = `del-on-${isDesk ? "d" : "m"}`;
    return (
    <div className="min-w-0 space-y-4">
      {/* Customer */}
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] gap-2">
        <CustomerCombobox
          owners={ownersWithCount}
          value={ownerId}
          onChange={setOwnerId}
          openSignal={isDesk ? customerSignal : 0}
          onPicked={isDesk ? () => { paidRef.current?.focus(); paidRef.current?.select(); } : undefined}
          onQuickAdd={quickAddCustomer}
        />
        <Button type="button" variant="outline" size="icon" onClick={() => { setNewCustBiz(project); setNewCustOpen(true); }} title="Add new customer">
          <UserPlus className="h-4 w-4" />
        </Button>
      </div>

      {ownerId && <DeliveryRiskBadge phone={owners.find((o) => o.id === ownerId)?.phone} />}
      {isB2b && (
        <p className="rounded-md border border-violet-200 bg-violet-50 px-3 py-1.5 text-xs text-violet-900 dark:bg-violet-950/30 dark:text-violet-200">
          <b>B2B / Wholesale</b> — wholesale prices{canEditPrice ? "; you can change price and discount on each line." : "."}
        </p>
      )}

      {resumedBill && (
        <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800">
          Held bill <span className="font-semibold">{resumedBill.bill_no}</span> — payment makes it a final invoice.
        </p>
      )}

      {/* Items */}
      <div className="-mx-1 max-h-[38dvh] overflow-y-auto overscroll-contain px-1 lg:max-h-[32vh]">
        {cart.length === 0 && (
          <div className="flex flex-col items-center gap-1.5 rounded-xl bg-muted/40 py-8 text-center">
            <ShoppingCart className="h-6 w-6 text-muted-foreground/60" />
            <p className="text-sm font-medium">Cart is empty</p>
            <p className="text-xs text-muted-foreground">Scan a barcode or tap a product to add it</p>
          </div>
        )}
        <ul className="divide-y">
          {cart.map((l) => {
            const threshold = Number(l.low_stock_threshold ?? 0);
            const remaining = l.stock_quantity - l.quantity;
            const over = !l.service && remaining < 0;
            const low = !l.service && !over && threshold > 0 && remaining <= threshold;
            const expDays = l.nearest_expiry ? Math.ceil((new Date(l.nearest_expiry).getTime() - Date.now()) / 86400000) : null;
            const nearExpiry = expDays !== null && expDays <= 30;
            return (
              <li key={l.product_id} className="py-2.5">
                <div className="flex items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <p className="line-clamp-2 text-sm font-medium leading-snug">{l.name.trim()}</p>
                    {canEditPrice ? (
                      <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs">
                        <label className="flex items-center gap-1">
                          <span className="text-muted-foreground">Price</span>
                          <Input
                            aria-label={`Price for ${l.name.trim()}`}
                            inputMode="decimal"
                            className={`h-7 w-20 px-1.5 text-right text-xs tabular-nums ${belowMin(l) ? "border-destructive text-destructive" : ""}`}
                            defaultValue={String(l.unit_price)}
                            key={`p-${l.product_id}-${l.list_price}`}
                            onFocus={(e) => e.currentTarget.select()}
                            onChange={(e) => setLinePrice(l.product_id, e.target.value.replace(/[^0-9.]/g, ""))}
                          />
                        </label>
                        <label className="flex items-center gap-1">
                          <span className="text-muted-foreground">Disc</span>
                          <Input
                            aria-label={`Discount for ${l.name.trim()}`}
                            inputMode="decimal"
                            className="h-7 w-16 px-1.5 text-right text-xs tabular-nums"
                            value={l.discount ? String(l.discount) : ""}
                            placeholder="0"
                            onFocus={(e) => e.currentTarget.select()}
                            onChange={(e) => setLineDiscount(l.product_id, e.target.value.replace(/[^0-9.]/g, ""))}
                          />
                        </label>
                      </div>
                    ) : (
                      <p className="mt-0.5 text-xs tabular-nums text-muted-foreground">
                        ৳ {l.unit_price.toFixed(2)} each{l.discount > 0 ? ` · disc ৳ ${l.discount.toFixed(2)}` : ""}
                        {isB2b && l.list_price != null && !l.price_edited ? " · wholesale" : ""}
                      </p>
                    )}
                    {l.list_price != null && Math.abs(l.unit_price - l.list_price) > 0.004 && (
                      <p className="mt-0.5 text-[11px] text-amber-700">Changed from ৳ {l.list_price.toFixed(2)}</p>
                    )}
                    {belowMin(l) && (
                      <p className="mt-0.5 text-[11px] font-medium text-destructive">
                        Below minimum ৳ {Number(l.min_price).toFixed(2)}{isAdmin ? " — admin override" : " — only an admin can sell lower"}
                      </p>
                    )}
                  </div>
                  <span className="pt-0.5 text-sm font-semibold tabular-nums">৳ {(l.unit_price * l.quantity - l.discount).toFixed(2)}</span>
                </div>
                <div className="mt-1.5 flex items-center gap-2">
                  <div className="flex items-center rounded-md border">
                    <Button size="icon" variant="ghost" className="h-7 w-7 rounded-r-none" onClick={() => updateQty(l.product_id, -1)} aria-label="Less">
                      <Minus className="h-3 w-3" />
                    </Button>
                    <Input
                      type="text"
                      inputMode={l.loose ? "decimal" : "numeric"}
                      aria-label={`Quantity of ${l.name.trim()}`}
                      title={l.loose ? "Loose sale — part quantity allowed (e.g. 0.5)" : undefined}
                      value={l.loose && (qtyFocused[l.product_id] ?? false) && qtyDraft[l.product_id] !== undefined
                        ? qtyDraft[l.product_id]
                        : l.quantity === 0 && (qtyFocused[l.product_id] ?? false) ? "" : String(l.quantity)}
                      onFocus={(e) => { setQtyFocused((f) => ({ ...f, [l.product_id]: true })); setQtyDraft((d) => ({ ...d, [l.product_id]: String(l.quantity) })); e.currentTarget.select(); }}
                      onBlur={() => { setQtyFocused((f) => ({ ...f, [l.product_id]: false })); setQtyDraft((d) => { const { [l.product_id]: _, ...rest } = d; return rest; }); dropEmptyLine(l.product_id); }}
                      onChange={(e) => setQty(l.product_id, e.target.value, !!l.loose)}
                      className="h-7 w-12 rounded-none border-0 bg-transparent p-0 text-center text-sm font-semibold tabular-nums shadow-none focus-visible:ring-0"
                    />
                    <Button size="icon" variant="ghost" className="h-7 w-7 rounded-l-none" onClick={() => updateQty(l.product_id, 1)} aria-label="More">
                      <Plus className="h-3 w-3" />
                    </Button>
                  </div>
                  <span
                    className={`min-w-0 flex-1 truncate text-[11px] ${over ? "font-medium text-destructive" : low ? "text-amber-700" : nearExpiry ? "text-orange-700" : "text-muted-foreground"}`}
                  >
                    {l.service
                      ? "Service"
                      : over
                      ? `Only ${Math.max(0, l.stock_quantity)} in stock`
                      : low
                        ? `${remaining} left after this`
                        : nearExpiry
                          ? (expDays! <= 0 ? "Expires today" : `Expires in ${expDays} days`)
                          : `${remaining} left`}
                  </span>
                  <Button size="icon" variant="ghost" className="h-7 w-7 text-muted-foreground hover:text-destructive" onClick={() => remove(l.product_id)} aria-label={`Remove ${l.name.trim()}`}>
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      </div>

      {/* Totals */}
      <div className="space-y-1.5 border-t pt-3 text-sm">
        <div className="flex justify-between text-muted-foreground"><span>Subtotal</span><span className="tabular-nums">৳ {totals.sub.toFixed(2)}</span></div>
        {totals.tax > 0 && (
          <div className="flex justify-between text-muted-foreground"><span>Tax</span><span className="tabular-nums">৳ {totals.tax.toFixed(2)}</span></div>
        )}
        <div className="flex items-center justify-between gap-2 text-muted-foreground">
          <span>Discount</span>
          <Input
            type="number"
            min={0}
            className="h-7 w-24 text-right text-sm tabular-nums"
            value={discount || ""}
            placeholder="0"
            onChange={(e) => setDiscount(Math.max(0, Number(e.target.value) || 0))}
          />
        </div>
        {(delOn || payCharge.fee > 0) && (
          <div className="flex justify-between text-muted-foreground"><span>Products</span><span className="tabular-nums">৳ {totals.total.toFixed(2)}</span></div>
        )}
        {delOn && (
          <div className="flex justify-between text-sky-700"><span>Delivery</span><span className="tabular-nums">৳ {delChargeNum.toFixed(2)}</span></div>
        )}
        {payCharge.fee > 0 && (
          <div className="flex items-center justify-between gap-2 text-violet-700 dark:text-violet-300">
            <span className="min-w-0 truncate" title={`${chargePercent}% of ৳${payCharge.base.toFixed(2)}, rounded up`}>{payCharge.label}</span>
            <span className="flex shrink-0 items-center gap-1.5">
              {isAdmin && (
                <button type="button" onClick={() => setChargeWaived(true)} className="rounded border px-1.5 py-0.5 text-[10px] text-muted-foreground hover:bg-muted">No charge</button>
              )}
              <span className="tabular-nums">৳ {payCharge.fee.toFixed(2)}</span>
            </span>
          </div>
        )}
        {chargeWaived && CHARGED_METHODS.has(method) && (
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>Payment charge taken off</span>
            <button type="button" onClick={() => setChargeWaived(false)} className="underline">Add back</button>
          </div>
        )}
        <div className="flex items-baseline justify-between pt-1">
          <span className="font-medium">{delOn || payCharge.fee > 0 ? "Total bill" : "Total"}</span>
          <span className="text-2xl font-bold tabular-nums tracking-tight">৳ {billTotal.toFixed(2)}</span>
        </div>
      </div>

      {/* Payment */}
      <div className="space-y-2">
        <div className="grid grid-cols-4 gap-1.5" role="radiogroup" aria-label="Payment method">
          {(["cash", "bkash", "nagad"] as const).map((m) => (
            <button
              key={m}
              type="button"
              role="radio"
              aria-checked={method === m}
              onClick={() => setMethod(m)}
              className={`h-10 rounded-lg border text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                method === m ? "border-primary bg-primary text-primary-foreground shadow-sm" : "bg-background hover:bg-muted"
              }`}
            >
              {METHOD_LABELS[m]}
            </button>
          ))}
          {/* Less used methods in one menu */}
          <select
            aria-label="Other payment method"
            value={(["card", "bank", "rocket"] as string[]).includes(method) ? method : ""}
            onChange={(e) => e.target.value && setMethod(e.target.value as (typeof METHODS)[number])}
            className={`h-10 rounded-lg border px-1.5 text-center text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
              (["card", "bank", "rocket"] as string[]).includes(method) ? "border-primary bg-primary text-primary-foreground" : "bg-background"
            }`}
          >
            <option value="">More ▾</option>
            <option value="card">Card</option>
            <option value="bank">Bank</option>
            <option value="rocket">Rocket</option>
          </select>
        </div>
        <div className="relative">
          <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">{splitOn ? METHOD_LABELS[method] : "Received"}</span>
          <Input
            ref={isDesk ? paidRef : undefined}
            className="h-11 pl-20 text-right text-base font-semibold tabular-nums"
            type="number"
            step="0.01"
            value={paidAmount}
            onChange={(e) => setPaidAmount(e.target.value === "" ? "" : Number(e.target.value))}
            onKeyDown={(e) => {
              // Bill step: Enter saves the bill (empty = paid in full).
              if (e.key === "Enter" && !checkout.isPending && cart.length > 0 && shiftOpen) {
                e.preventDefault();
                checkout.mutate();
              }
              if (e.key === "Escape") { e.preventDefault(); focusSearch(); }
            }}
            placeholder={method === "due" ? "Not paid now" : Math.max(payable - extraSum, 0).toFixed(2)}
            disabled={method === "due"}
          />
        </div>
        {extraPays.map((e, i) => (
          <div key={i} className="grid grid-cols-[minmax(0,7rem)_minmax(0,1fr)_auto] gap-1.5">
            <select
              aria-label={`Split payment ${i + 2} method`}
              className="h-10 rounded-md border bg-background px-2 text-sm"
              value={e.method}
              onChange={(ev) => setExtraPays((list) => list.map((x, j) => (j === i ? { ...x, method: ev.target.value as PayMethod } : x)))}
            >
              {PAY_METHODS.map((m) => <option key={m} value={m}>{METHOD_LABELS[m]}</option>)}
            </select>
            <Input
              aria-label={`Split payment ${i + 2} amount`}
              className="h-10 text-right font-semibold tabular-nums"
              type="number"
              step="0.01"
              value={e.amount}
              onFocus={(ev) => ev.currentTarget.select()}
              onChange={(ev) => setExtraPays((list) => list.map((x, j) => (j === i ? { ...x, amount: ev.target.value === "" ? "" : Number(ev.target.value) } : x)))}
              onKeyDown={(ev) => {
                if (ev.key === "Enter" && !checkout.isPending && cart.length > 0 && shiftOpen) { ev.preventDefault(); checkout.mutate(); }
              }}
            />
            <Button type="button" size="icon" variant="ghost" className="h-10 w-9" aria-label="Remove this payment"
              onClick={() => setExtraPays((list) => list.filter((_, j) => j !== i))}>
              <X className="h-4 w-4" />
            </Button>
          </div>
        ))}
        {method !== "due" && extraPays.length < 3 && (
          <button
            type="button"
            className="text-xs font-medium text-primary hover:underline"
            onClick={() => {
              // Second method gets what is left after the first.
              const first = paidAmount === "" ? 0 : Number(paidAmount);
              const left = Math.max(Math.round((payable - first - extraSum) * 100) / 100, 0);
              const used = new Set([method, ...extraPays.map((x) => x.method)]);
              const next = PAY_METHODS.find((m) => !used.has(m)) ?? "cash";
              setExtraPays((list) => [...list, { method: next, amount: paidAmount === "" && list.length === 0 ? "" : left || "" }]);
            }}
          >
            + Split payment (e.g. part bKash, part cash)
          </button>
        )}
        {ownerId && creditBalance > 0.004 && (
          <label className="flex cursor-pointer items-center justify-between gap-2 rounded-lg border border-emerald-300 bg-emerald-50/70 px-2 py-1.5 text-sm dark:bg-emerald-950/20">
            <span className="text-emerald-900 dark:text-emerald-200">
              Use store credit <span className="text-xs">(৳ {creditBalance.toFixed(2)} available)</span>
              {creditUse > 0 && <span className="block text-xs font-semibold">− ৳ {creditUse.toFixed(2)} · left to pay ৳ {payable.toFixed(2)}</span>}
            </span>
            <input type="checkbox" className="h-4 w-4" checked={useCredit} onChange={(e) => { setUseCredit(e.target.checked); setPaidAmount(""); setExtraPays([]); }} />
          </label>
        )}
        <label className="flex cursor-pointer items-center justify-between gap-2 rounded-lg px-1 text-sm">
          <span className={method === "due" ? "font-medium text-destructive" : "text-muted-foreground"}>COD — Courier / Local delivery (not paid now)</span>
          <input
            type="checkbox"
            className="h-4 w-4 accent-[var(--destructive)]"
            checked={method === "due"}
            onChange={(e) => { setMethod(e.target.checked ? "due" : "cash"); if (e.target.checked) setExtraPays([]); }}
          />
        </label>
        {splitOn && (
          <p className="flex justify-between text-xs text-muted-foreground">
            <span>{tenderList(method, paidAmount, extraPays, payable).map((p) => `${METHOD_LABELS[p.method as PayMethod] ?? p.method} ৳${p.amount.toFixed(0)}`).join(" + ")}</span>
            <span className="tabular-nums">= ৳ {tenderList(method, paidAmount, extraPays, payable).reduce((t, p) => t + p.amount, 0).toFixed(2)}</span>
          </p>
        )}
        {owed > 0.009 && (
          <div className="space-y-1 rounded-md border border-amber-300 bg-amber-50/70 p-2 text-sm dark:bg-amber-950/20">
            <div className="flex justify-between text-amber-900 dark:text-amber-200">
              <span>Previous due — {projectLabel(project)} ({prev.bills.length} bill{prev.bills.length > 1 ? "s" : ""})</span>
              <span className="font-semibold tabular-nums">৳ {owed.toFixed(2)}</span>
            </div>
            <div className="flex justify-between font-semibold"><span>Total amount</span><span className="tabular-nums">৳ {(payable + owed).toFixed(2)}</span></div>
            {sp.oldPaid > 0.009 && (
              <div className="flex justify-between text-emerald-700"><span>Goes to previous due</span><span className="tabular-nums">৳ {sp.oldPaid.toFixed(2)}</span></div>
            )}
            <div className="flex justify-between text-destructive"><span>Total due after this</span><span className="tabular-nums">৳ {(dueNow + owed - sp.oldPaid).toFixed(2)}</span></div>
            {method !== "due" && (
              <Button type="button" size="sm" variant="outline" className="h-7 w-full bg-background" onClick={() => setPaidAmount(Math.round((payable + owed) * 100) / 100)}>
                Pay all ৳ {(payable + owed).toFixed(2)}
              </Button>
            )}
          </div>
        )}
        {ownerId && otherPrev.total > 0.009 && (
          <p className="text-xs text-muted-foreground">
            Also owes ৳ {otherPrev.total.toFixed(2)} at {projectLabel(project === "ss" ? "pcv" : "ss")} — collect it on a {projectLabel(project === "ss" ? "pcv" : "ss")} bill or from Due Bills.
          </p>
        )}
        {change > 0 && (
          <p className="flex justify-between text-sm"><span className="text-muted-foreground">Change to return</span><span className="font-semibold tabular-nums">৳ {change.toFixed(2)}</span></p>
        )}
        {dueNow > 0.009 && (
          <p className="flex justify-between text-sm text-destructive">
            <span>{
              method !== "due" && !owners.find((o) => o.id === ownerId)?.due_allowed
                ? "Due is closed — take the full payment"
                : ownerId ? (paidNow <= 0.009 ? "COD — unpaid on this bill" : "Due on this bill") : "Choose a customer to keep a due"
            }</span>
            <span className="font-semibold tabular-nums">৳ {dueNow.toFixed(2)}</span>
          </p>
        )}
      </div>

      {!shiftOpen && (
        <div className="flex items-center justify-between gap-2 rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">
          <span className="flex items-center gap-2"><AlertTriangle className="h-4 w-4 shrink-0" /> Cash drawer is closed</span>
          <Link to="/cash-drawer" className="rounded-md bg-destructive px-2.5 py-1 text-xs font-semibold text-white hover:opacity-90">Open shift</Link>
        </div>
      )}

      <div className="grid grid-cols-[minmax(0,1fr)_auto_auto] gap-2">
        <Button className="h-12 text-base" disabled={cart.length === 0 || hasZeroQty || checkout.isPending || !shiftOpen} onClick={() => checkout.mutate()}>
          <ReceiptIcon className="h-4 w-4" />
          {!shiftOpen
            ? "Open a shift to sell"
            : checkout.isPending
              ? "Saving…"
              : method === "due"
                ? `Save COD bill ৳ ${billGrand.toFixed(2)}`
                : `Charge ৳ ${billGrand.toFixed(2)}`}
        </Button>
        <Button
          className="h-12"
          variant="outline"
          disabled={cart.length === 0 || holdBill.isPending}
          onClick={() => holdBill.mutate(undefined)}
          title={resumedBill ? `Hold again (${resumedBill.bill_no})` : "Put this bill on hold"}
        >
          <PauseCircle className="h-4 w-4" /> {holdBill.isPending ? "…" : "Hold"}
        </Button>
        <Button
          className="h-12 w-12 px-0"
          variant="outline"
          disabled={cart.length === 0 || holdBill.isPending}
          onClick={() => {
            const kind = enterPrint === "a4" ? "a4" : "thermal";
            holdBill.mutate({ kind, printWindow: openPrintWindow(kind) });
          }}
          title="Hold and print as a pending (unpaid) bill"
          aria-label="Hold and print pending bill"
        >
          <Printer className="h-4 w-4" />
        </Button>
      </div>
      {isDesk && cart.length > 0 && (
        <p className="text-center text-[11px] text-muted-foreground">Enter in Received saves the bill</p>
      )}
    </div>
    );
  };

  return (
    <div className="-m-3 min-w-0 overflow-x-clip pb-20 sm:m-0 lg:pb-0">
      <div className="border-b bg-card px-3 pb-3 pt-3 sm:border-0 sm:bg-transparent sm:p-0">
        <PageHeader
          title="POS Counter"
          description="Ring up sales, take payment, print invoice."
          icon={ShoppingCart}
          actions={
            <div className="grid w-full grid-cols-3 gap-2 sm:flex sm:w-auto [&_button]:h-9 [&_button]:px-2 [&_button]:text-xs sm:[&_button]:h-10 sm:[&_button]:px-4 sm:[&_button]:text-sm">
              <Button asChild variant="outline">
                <button type="button" onClick={() => setHeldOpen(true)}>
                  <ClipboardList className="h-4 w-4" /> Held
                  {pendingCount > 0 && <Badge variant="secondary" className="ml-1">{pendingCount}</Badge>}
                </button>
              </Button>
              <SalesHistory />
              <ReturnFlow />
            </div>
          }
        />
      </div>

      <div className="grid min-w-0 gap-4 px-3 pt-3 sm:px-0 sm:pt-0 lg:grid-cols-[minmax(0,1fr)_400px]">
        {/* Product grid */}
        <div className="min-w-0 space-y-3">
          <div className="sticky top-14 z-20 -mx-3 border-b bg-background/95 px-3 py-2 backdrop-blur sm:static sm:mx-0 sm:border-0 sm:bg-transparent sm:p-0">
            <div className="mb-2 inline-grid w-full grid-cols-2 gap-1 rounded-xl bg-muted/60 p-1 sm:w-auto" role="tablist" aria-label="Business">
              {PROJECTS.map((pr) => {
                const on = project === pr.key;
                return (
                  <button
                    key={pr.key}
                    type="button"
                    role="tab"
                    aria-selected={on}
                    onClick={() => switchProject(pr.key)}
                    title={on ? `${pr.label} bill` : cart.length > 0 ? "Finish or hold this bill first" : `Switch to ${pr.label}`}
                    className={`flex items-center justify-center gap-2 rounded-lg px-4 py-1.5 text-sm font-medium transition-colors ${on ? "text-white shadow-sm" : "text-muted-foreground hover:bg-background hover:text-foreground"}`}
                    style={on ? { background: pr.tone } : undefined}
                  >
                    <span className={`h-2 w-2 rounded-full ${on ? "bg-white" : ""}`} style={on ? undefined : { background: pr.tone }} />
                    {pr.label}
                  </button>
                );
              })}
            </div>
            <div className="relative min-w-0">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              ref={searchRef}
              autoFocus
              placeholder="Scan barcode or search product…"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onFocus={(e) => e.currentTarget.select()}
              onKeyDown={handleScanKey}
              className="h-12 w-full min-w-0 rounded-xl bg-card pl-10 pr-16 text-base shadow-sm sm:h-11 sm:text-sm"
            />
            {desktop && !q && (
              <kbd className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 rounded border bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">F2</kbd>
            )}
            {q && (
              <button
                type="button"
                onClick={() => { setQ(""); focusSearch(); }}
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                Clear
              </button>
            )}
            </div>
            {desktop && (
              <p className="mt-1.5 px-1 text-[11px] text-muted-foreground/80">
                <b className="font-medium">Enter</b> add · <b className="font-medium">↑ ↓</b> choose · <b className="font-medium">F4</b> customer · <b className="font-medium">F9</b> pay
              </p>
            )}
          </div>
          {catChips.length > 0 && (
            <div className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-1 [scrollbar-width:none]" role="tablist" aria-label="Category">
              {[{ id: "all", name: "All" }, ...catChips].map((c) => {
                const on = catId === c.id;
                return (
                  <button key={c.id} type="button" role="tab" aria-selected={on} onClick={() => { setCatId(c.id); setHi(-1); }}
                    className={`shrink-0 whitespace-nowrap rounded-full border px-3 py-1.5 text-xs font-medium transition-colors ${on ? "border-foreground bg-foreground text-background" : "bg-card text-muted-foreground hover:text-foreground"}`}>
                    {c.name}
                  </button>
                );
              })}
            </div>
          )}
          <div className="flex items-center justify-between gap-2 px-1">
            <p className="text-xs font-medium text-muted-foreground">
              {q.trim() ? `${filtered.length} match${filtered.length === 1 ? "" : "es"}` : catId !== "all" ? `${filtered.length} product${filtered.length === 1 ? "" : "s"}` : filtered.length > 0 ? "Best sellers" : ""}
            </p>
            <div className="flex items-center gap-2">
            <div className="inline-flex rounded-lg border bg-card p-0.5" role="group" aria-label="Product view">
              {(["grid", "list"] as const).map((v) => (
                <button
                  key={v}
                  type="button"
                  aria-pressed={view === v}
                  title={v === "grid" ? "Grid view" : "List view"}
                  onClick={() => setView(v)}
                  className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition-colors ${view === v ? "bg-foreground text-background" : "text-muted-foreground hover:text-foreground"}`}
                >
                  {v === "grid" ? <LayoutGrid className="h-3.5 w-3.5" /> : <List className="h-3.5 w-3.5" />}
                  {v === "grid" ? "Grid" : "List"}
                </button>
              ))}
            </div>
            </div>
          </div>
          {filtered.length === 0 ? (
            <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed bg-card/50 py-12 text-center">
              {products.length === 0 ? (
                <>
                  <p className="font-medium">No {projectLabel(project)} products yet</p>
                  <p className="max-w-sm text-sm text-muted-foreground">Add products in Inventory and choose “{projectLabel(project)}” as their business.</p>
                  <Button asChild size="sm" className="mt-1"><Link to="/inventory">Add products</Link></Button>
                </>
              ) : q.trim() ? (
                <>
                  <p className="font-medium">No match for “{q.trim()}”</p>
                  <p className="text-sm text-muted-foreground">Check the spelling or scan the barcode.</p>
                </>
              ) : (
                <p className="text-sm text-muted-foreground">Type a name or scan a barcode to find products.</p>
              )}
            </div>
          ) : view === "list" ? (
            <div data-pos-grid className="min-w-0 divide-y overflow-hidden rounded-xl border bg-card">
              {filtered.map(({ p, ranges }, i) => (
                <ProductRow key={p.id} p={p} ranges={ranges} onAdd={addToCart} active={i === hi} />
              ))}
            </div>
          ) : (
            <div data-pos-grid className="grid min-w-0 auto-rows-fr grid-cols-2 gap-2.5 md:grid-cols-3 2xl:grid-cols-4">
              {filtered.map(({ p, ranges }, i) => (
                <ProductCard key={p.id} p={p} ranges={ranges} onAdd={addToCart} active={i === hi} />
              ))}
            </div>
          )}

        </div>

        {/* Desktop cart */}
        <Card ref={cartCardRef} className="hidden lg:block lg:sticky lg:top-20 h-fit">
          <CardContent className="p-4">{renderCartBody(true)}</CardContent>
        </Card>
      </div>

      {/* Mobile floating cart bar */}
      {cart.length > 0 && (
        // On phones the bottom menu (56px) is also fixed at the bottom, so the
        // cart bar sits right above it instead of being hidden behind it.
        <div className="fixed inset-x-0 bottom-[calc(56px+env(safe-area-inset-bottom))] z-40 border-t bg-background/95 p-2 shadow-[var(--shadow-soft)] backdrop-blur md:bottom-0 md:pb-[max(0.625rem,env(safe-area-inset-bottom))] lg:hidden">
          <Button className="h-12 w-full rounded-lg" size="lg" onClick={() => setCartOpen(true)}>
            <ShoppingCart className="h-4 w-4" />
            <span className="flex-1 text-left">{itemCount} item{itemCount !== 1 ? "s" : ""}</span>
            <span className="tabular-nums font-semibold">৳ {billGrand.toFixed(2)}</span>
          </Button>
        </div>
      )}

      {/* Mobile cart sheet */}
      <Sheet open={cartOpen} onOpenChange={setCartOpen}>
        <SheetContent side="bottom" className="h-[100dvh] w-screen max-w-none overflow-x-hidden overflow-y-auto overscroll-contain rounded-none p-4 pb-[max(1rem,env(safe-area-inset-bottom))] sm:h-auto sm:max-h-[92vh] sm:rounded-t-xl">
          {/* The sheet's own X sat under this sticky header and scrolled away,
              so there was no way to close the cart on a phone. */}
          <SheetHeader className="sticky top-0 z-20 -mx-4 -mt-4 mb-3 flex-row items-center justify-between space-y-0 border-b bg-background px-4 py-3 text-left">
            <SheetTitle>Cart · {itemCount} item{itemCount !== 1 ? "s" : ""}</SheetTitle>
            <Button type="button" variant="outline" size="sm" className="h-9" onClick={() => setCartOpen(false)}>
              <X className="h-4 w-4" /> Close
            </Button>
          </SheetHeader>

          {/* Add more products without leaving the cart */}
          <div className="mb-4 space-y-2">
            <div className="relative min-w-0">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={sheetQ}
                onChange={(e) => setSheetQ(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== "Enter") return;
                  e.preventDefault();
                  const raw = e.currentTarget.value.replace(/\s+/g, "").toLowerCase();
                  const hits = codeHits(raw);
                  if (hits.length > 1) { openDupPick(e.currentTarget.value.trim(), hits); setSheetQ(""); return; }
                  const target = hits[0] ?? sheetResults[0]?.p ?? null;
                  const other = target ? null : otherProjectHit(raw);
                  if (target) { addToCart(target); setSheetQ(""); }
                  else if (other) { setSheetQ(""); handleOtherProject(other); }
                  else toast.error(`No product for "${e.currentTarget.value.trim()}"`);
                }}
                placeholder="Add product — scan barcode or search…"
                className="h-11 w-full min-w-0 rounded-lg pl-10 pr-3 text-base"
              />
            </div>
            {sheetQ.trim() !== "" && (
              <div className="max-h-56 divide-y overflow-y-auto overscroll-contain rounded-md border">
                {sheetResults.length === 0 && (
                  <p className="p-3 text-sm text-muted-foreground">No matching products.</p>
                )}
                {sheetResults.map(({ p, ranges }) => (
                  <button
                    key={p.id}
                    type="button"
                    className="flex w-full items-center gap-2 p-3 text-left active:bg-muted"
                    onClick={() => { addToCart(p); setSheetQ(""); }}
                  >
                    <div className="min-w-0 flex-1">
                      <HighlightText className="block truncate text-sm font-medium" text={p.name} ranges={ranges} />
                      <span className="text-xs text-muted-foreground">
                        ৳ {Number(p.selling_price).toFixed(2)} · Stock {Number(p.stock_quantity)}
                      </span>
                    </div>
                    <Plus className="h-4 w-4 shrink-0 text-primary" />
                  </button>
                ))}
              </div>
            )}
          </div>

          {renderCartBody(false)}

        </SheetContent>
      </Sheet>

      <Dialog open={!!receipt} onOpenChange={(v) => { if (!v) closeReceipt(); }}>
        <DialogContent
          className="sm:max-w-lg max-h-[92vh] overflow-y-auto p-0"
          onOpenAutoFocus={(e) => {
            // Land on the print button the cashier chose, so Enter prints.
            e.preventDefault();
            setTimeout(() => (enterPrint === "a4" ? a4Ref : thermalRef).current?.focus(), 0);
          }}
        >
          <div className="bg-primary/5 border-b px-5 py-5 text-center">
            <div className="mx-auto mb-2 flex h-12 w-12 items-center justify-center rounded-full bg-success/15 text-success">
              <CheckCircle2 className="h-6 w-6" />
            </div>
            <DialogHeader className="space-y-1">
              <DialogTitle className="text-center text-lg">Sale complete</DialogTitle>
              {receipt && (
                <p className="text-center text-xs text-muted-foreground">
                  {receipt.invoice_no} · {new Date(receipt.issued_at).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })}
                </p>
              )}
            </DialogHeader>
          </div>

          {receipt && (
            <div className="space-y-4 px-5 py-4">
              <div className="grid grid-cols-2 gap-3">
                <div className="rounded-lg border bg-muted/30 p-3">
                  <p className="text-[11px] uppercase tracking-wide text-muted-foreground">{receipt.delivery ? "Total bill" : "Total"}</p>
                  <p className="text-lg font-bold tabular-nums">৳ {(receipt.delivery ? receiptExtras(receipt).total : Number(receipt.total)).toFixed(2)}</p>
                </div>
                <div className={`rounded-lg border p-3 ${Number(receipt.due) > 0 ? "border-destructive/30 bg-destructive/5" : "bg-muted/30"}`}>
                  <p className="text-[11px] uppercase tracking-wide text-muted-foreground">{Number(receipt.due) > 0 ? "Due" : "Paid"}</p>
                  <p className={`text-lg font-bold tabular-nums ${Number(receipt.due) > 0 ? "text-destructive" : ""}`}>
                    ৳ {Number(Number(receipt.due) > 0 ? receipt.due : receipt.paid).toFixed(2)}
                  </p>
                </div>
              </div>

              <div className="rounded-lg border">
                <div className="flex items-center justify-between gap-2 border-b px-3 py-2 text-xs text-muted-foreground">
                  <span className="truncate">{receipt.owner?.full_name || "Walk-in customer"}{receipt.owner?.phone ? ` · ${receipt.owner.phone}` : ""}</span>
                  <span className="shrink-0">{receipt.items.length} item{receipt.items.length === 1 ? "" : "s"}</span>
                </div>
                <div className="max-h-44 overflow-y-auto divide-y">
                  {receipt.items.map((it, i) => (
                    <div key={i} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                      <div className="min-w-0">
                        <p className="truncate font-medium">{it.name}</p>
                        <p className="text-xs text-muted-foreground tabular-nums">{it.quantity} × ৳ {Number(it.unit_price).toFixed(2)}</p>
                      </div>
                      <span className="shrink-0 tabular-nums">৳ {Number(it.line_total).toFixed(2)}</span>
                    </div>
                  ))}
                </div>
                <div className="space-y-1 border-t px-3 py-2 text-sm">
                  <div className="flex justify-between"><span className="text-muted-foreground">Subtotal</span><span className="tabular-nums">৳ {Number(receipt.subtotal).toFixed(2)}</span></div>
                  {Number(receipt.discount) > 0 && (
                    <div className="flex justify-between text-success"><span>Discount</span><span className="tabular-nums">− ৳ {Number(receipt.discount).toFixed(2)}</span></div>
                  )}
                  {Number(receipt.tax) > 0 && (
                    <div className="flex justify-between"><span className="text-muted-foreground">Tax</span><span className="tabular-nums">৳ {Number(receipt.tax).toFixed(2)}</span></div>
                  )}
                  <div className="flex justify-between border-t pt-1 font-semibold"><span>Total</span><span className="tabular-nums">৳ {Number(receipt.total).toFixed(2)}</span></div>
                  <div className="flex justify-between"><span className="text-muted-foreground">Paid ({(receipt.payments?.length ? receipt.payments.map((p) => p.method).join(", ") : receipt.method) || "—"})</span><span className="tabular-nums">৳ {Number(receipt.paid).toFixed(2)}</span></div>
                  {Number(receipt.due) > 0 && (
                    <div className="flex justify-between font-medium text-destructive"><span>Remaining due</span><span className="tabular-nums">৳ {Number(receipt.due).toFixed(2)}</span></div>
                  )}
                  {receipt.prevDue && receipt.prevDue.before > 0.009 && (
                    <div className="mt-2 space-y-1 rounded-md border border-amber-300 bg-amber-50/70 p-2 dark:bg-amber-950/20">
                      <div className="flex justify-between"><span className="text-muted-foreground">Previous due</span><span className="tabular-nums">৳ {receipt.prevDue.before.toFixed(2)}</span></div>
                      <div className="flex justify-between font-semibold"><span>Total amount</span><span className="tabular-nums">৳ {(Number(receipt.total) + receipt.prevDue.before).toFixed(2)}</span></div>
                      {receipt.prevDue.paid > 0 && <div className="flex justify-between text-emerald-700"><span>Paid on previous due</span><span className="tabular-nums">৳ {receipt.prevDue.paid.toFixed(2)}</span></div>}
                      <div className="flex justify-between font-semibold text-destructive"><span>Total due</span><span className="tabular-nums">৳ {(Number(receipt.due) + receipt.prevDue.after).toFixed(2)}</span></div>
                    </div>
                  )}
                  {receipt.delivery && (() => {
                    const x = receiptExtras(receipt);
                    const d = receipt.delivery!;
                    return (
                      <div className="mt-2 space-y-1 rounded-md border border-sky-200 bg-sky-50/70 p-2">
                        <div className="flex items-center justify-between font-medium text-sky-900">
                          <span className="flex items-center gap-1.5"><Bike className="h-3.5 w-3.5" /> {d.kind === "courier" ? "Courier delivery" : "Local delivery"}</span>
                          {d.status && <span className="text-xs font-normal">{d.status}</span>}
                        </div>
                        {d.man && <div className="flex justify-between"><span className="text-muted-foreground">Rider</span><span>{d.man}{d.manPhone ? ` · ${d.manPhone}` : ""}</span></div>}
                        {d.trackingCode && <div className="flex justify-between"><span className="text-muted-foreground">Tracking</span><span>{d.trackingCode}</span></div>}
                        {x.delivery > 0 && <div className="flex justify-between"><span className="text-muted-foreground">Delivery charge</span><span className="tabular-nums">৳ {x.delivery.toFixed(2)}</span></div>}
                        {x.cod > 0 && <div className="flex justify-between"><span className="text-muted-foreground">COD charge</span><span className="tabular-nums">৳ {x.cod.toFixed(2)}</span></div>}
                        <div className="flex justify-between font-semibold"><span>Total bill</span><span className="tabular-nums">৳ {x.total.toFixed(2)}</span></div>
                        {x.collect > 0 && <div className="flex justify-between font-semibold text-destructive"><span>Rider collects</span><span className="tabular-nums">৳ {x.collect.toFixed(2)}</span></div>}
                      </div>
                    );
                  })()}
                </div>
              </div>
            </div>
          )}

          <div className="sticky bottom-0 space-y-2 border-t bg-background px-5 py-4">
            <div className="grid grid-cols-2 gap-2">
              <Button
                ref={thermalRef}
                variant={enterPrint === "thermal" ? "default" : "outline"}
                className="w-full"
                onClick={() => { if (receipt) { printThermal(receipt); afterPrint(); } }}
              >
                Thermal 80mm
              </Button>
              <Button
                ref={a4Ref}
                variant={enterPrint === "a4" ? "default" : "outline"}
                className="w-full"
                onClick={() => { if (receipt) { printInvoice(receipt); afterPrint(); } }}
              >
                A4 Print
              </Button>
              <Button variant="outline" className="w-full border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100" onClick={() => receipt && sendWhatsApp(receipt, receipt.sale_id)}>WhatsApp</Button>
              <ThermalPrinterSettings />
              {receipt?.sale_id && (
                <Button variant="outline" className="col-span-2 w-full" onClick={() => setDeliveryFor(receipt.sale_id!)}>
                  <Bike className="h-4 w-4" />
                  {receipt.delivery ? `Delivery: ${receipt.delivery.man ?? ""} · ৳ ${receipt.delivery.charge.toFixed(2)}` : "Send for delivery"}
                </Button>
              )}
            </div>
            <Button ref={newSaleRef} variant="secondary" className="w-full" onClick={closeReceipt}>New sale</Button>
            <div className="flex items-center justify-between text-[11px] text-muted-foreground">
              <span><b>Enter</b> = print, then <b>Enter</b> = new sale</span>
              <button
                type="button"
                className="underline"
                onClick={() => setEnterPrint(enterPrint === "thermal" ? "a4" : "thermal")}
              >
                Enter prints: {enterPrint === "thermal" ? "Thermal" : "A4"} (change)
              </button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Same barcode on more than one product: pick one → added to the cart */}
      <Dialog open={!!dupPick} onOpenChange={(o) => { if (!o) { setDupPick(null); focusSearch(); } }}>
        <DialogContent
          className="max-w-md"
          onCloseAutoFocus={(e) => e.preventDefault()}
          onKeyDown={(e) => {
            if (!dupPick) return;
            const n = dupPick.list.length;
            const add = (p: Product) => {
              e.preventDefault();
              addToCart(p);
              setDupPick(null);
              focusSearch();
              if (!isDesktop()) setCartOpen(true);
            };
            if (e.key === "ArrowDown") { e.preventDefault(); setDupHi((h) => Math.min(n - 1, h + 1)); }
            else if (e.key === "ArrowUp") { e.preventDefault(); setDupHi((h) => Math.max(0, h - 1)); }
            else if (e.key === "Enter") add(dupPick.list[Math.min(dupHi, n - 1)]);
            else if (/^[1-9]$/.test(e.key) && Number(e.key) <= n) add(dupPick.list[Number(e.key) - 1]);
          }}
        >
          <DialogHeader>
            <DialogTitle>Same barcode on {dupPick?.list.length} products</DialogTitle>
            <DialogDescription>
              Code <span className="font-mono text-foreground">{dupPick?.code}</span>. Pick the one to add — click, or press its number.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            {dupPick?.list.map((p, i) => {
              const inCart = cart.find((l) => l.product_id === p.id)?.quantity ?? 0;
              const out = !p.is_service && Number(p.stock_quantity) <= 0;
              return (
                <button
                  key={p.id}
                  type="button"
                  autoFocus={i === 0}
                  onMouseEnter={() => setDupHi(i)}
                  onFocus={() => setDupHi(i)}
                  onClick={() => {
                    addToCart(p);
                    setDupPick(null);
                    focusSearch();
                    if (!isDesktop()) setCartOpen(true);
                  }}
                  className={cn(
                    "flex w-full items-center gap-3 rounded-lg border p-3 text-left transition-colors focus-visible:outline-none",
                    i === dupHi ? "border-primary bg-accent" : "hover:bg-muted",
                  )}
                >
                  <span className={cn("flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-sm font-semibold", i === dupHi ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground")}>{i + 1}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{p.name.trim()}</span>
                    <span className={cn("block text-xs", out ? "text-destructive" : "text-muted-foreground")}>
                      {p.is_service ? "Service" : `Stock ${Number(p.stock_quantity)}${p.unit ? ` ${p.unit}` : ""}`}{p.sku ? `   SKU ${p.sku}` : ""}{inCart ? `   ${inCart} in cart` : ""}
                    </span>
                  </span>
                  <span className="shrink-0 font-semibold tabular-nums">৳{Number(p.selling_price).toFixed(2)}</span>
                </button>
              );
            })}
          </div>
          <p className="text-xs text-muted-foreground">Tip: give each product its own barcode in Inventory to skip this step.</p>
        </DialogContent>
      </Dialog>

      {/* Quantity pop-up: Enter on a product → type qty (1 is pre-selected) → Enter / Add */}
      <Dialog open={!!qtyFor} onOpenChange={(o) => { if (!o) closeQty(); }}>
        <DialogContent
          className="max-w-sm"
          onOpenAutoFocus={(e) => { e.preventDefault(); setTimeout(() => { qtyRef.current?.focus(); qtyRef.current?.select(); }, 0); }}
          onCloseAutoFocus={(e) => e.preventDefault()}
        >
          {qtyFor && (() => {
            const inCart = cart.find((l) => l.product_id === qtyFor.id)?.quantity ?? 0;
            const loose = !!qtyFor.loose_sale;
            const n = Math.max(0, loose ? round3(Number(qtyText) || 0) : Math.floor(Number(qtyText) || 0));
            const step = loose ? 0.5 : 1;
            return (
              <>
                <DialogHeader>
                  <DialogTitle className="pr-6 leading-snug">{qtyFor.name.trim()}</DialogTitle>
                </DialogHeader>
                <p className="-mt-2 text-sm text-muted-foreground">
                  ৳ {Number(qtyFor.selling_price).toFixed(2)} · {qtyFor.is_service ? "Service" : `Stock ${Number(qtyFor.stock_quantity)}${qtyFor.unit ? ` ${qtyFor.unit}` : ""}`}
                  {inCart > 0 ? ` · ${inCart} already in cart` : ""}
                </p>
                <div className="flex items-center justify-center gap-2 py-2">
                  <Button type="button" variant="outline" size="icon" className="h-12 w-12" aria-label="Less" onClick={() => setQtyText(String(Math.max(step, round3(n - step))))}>
                    <Minus className="h-4 w-4" />
                  </Button>
                  <Input
                    id="pos-qty"
                    ref={qtyRef}
                    aria-label="Quantity"
                    inputMode={loose ? "decimal" : "numeric"}
                    value={qtyText}
                    onFocus={(e) => e.currentTarget.select()}
                    onChange={(e) => setQtyText(loose
                      ? e.target.value.replace(",", ".").replace(/[^0-9.]/g, "").replace(/(\..*)\./g, "$1")
                      : e.target.value.replace(/[^0-9]/g, ""))}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") { e.preventDefault(); confirmQty(); }
                    }}
                    className="h-12 w-24 text-center text-2xl font-bold tabular-nums"
                  />
                  <Button type="button" variant="outline" size="icon" className="h-12 w-12" aria-label="More" onClick={() => setQtyText(String(round3(n + step)))}>
                    <Plus className="h-4 w-4" />
                  </Button>
                </div>
                {loose && (
                  <div className="-mt-1 flex flex-wrap justify-center gap-1.5" aria-label="Quick quantity">
                    {[["¼", 0.25], ["½", 0.5], ["1", 1], ["1½", 1.5], ["2", 2]].map(([label, v]) => (
                      <button key={String(v)} type="button" onClick={() => setQtyText(String(v))}
                        className={`rounded-full border px-3 py-1 text-sm tabular-nums ${n === v ? "border-primary bg-primary/10 text-primary" : "hover:bg-muted"}`}>
                        {label}
                      </button>
                    ))}
                    <span className="w-full text-center text-[11px] text-muted-foreground">Loose sale — type any part, e.g. 0.75{qtyFor.unit ? ` ${qtyFor.unit}` : ""}</span>
                  </div>
                )}
                {n > 0 && (
                  <p className="text-center text-sm text-muted-foreground">
                    Line total <span className="font-semibold text-foreground tabular-nums">৳ {(n * Number(qtyFor.selling_price)).toFixed(2)}</span>
                    {!qtyFor.is_service && Number(qtyFor.stock_quantity) < n + inCart ? <span className="text-destructive"> · more than stock</span> : null}
                  </p>
                )}
                <DialogFooter className="grid grid-cols-[auto_1fr] gap-2 sm:grid-cols-[auto_1fr]">
                  <Button type="button" variant="outline" onClick={closeQty}>Cancel</Button>
                  <Button type="button" className="h-11 text-base" onClick={confirmQty} disabled={!(n > 0)}>Add to bill</Button>
                </DialogFooter>
              </>
            );
          })()}
        </DialogContent>
      </Dialog>

      <DeliveryDialog
        saleId={deliveryFor}
        open={!!deliveryFor}
        onOpenChange={(o) => !o && setDeliveryFor(null)}
        onCreated={(d) => {
          // Show the delivery charge on this invoice's print (not added to the sale).
          setReceipt((r) => (r ? { ...r, delivery: deliveryForReceipt(d) } : r));
          setTimeout(() => (enterPrint === "a4" ? a4Ref : thermalRef).current?.focus(), 100);
        }}
      />

      <Dialog open={heldOpen} onOpenChange={setHeldOpen}>
        <DialogContent className="sm:max-w-lg max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2"><PauseCircle className="h-4 w-4" /> Held bills</DialogTitle>
          </DialogHeader>
          {cart.length > 0 && !resumedBill && (
            <p className="rounded-md bg-muted/50 p-2 text-xs text-muted-foreground">
              The bill in your cart now will be put on hold automatically when you bring one back.
            </p>
          )}
          <div className="divide-y rounded-md border">
            {heldLoading && heldBills.length === 0 && (
              <p className="p-4 text-center text-sm text-muted-foreground">Loading…</p>
            )}
            {!heldLoading && heldBills.length === 0 && (
              <p className="p-4 text-center text-sm text-muted-foreground">No bills on hold.</p>
            )}
            {heldBills.map((b) => {
              const items = b.items ?? [];
              const qty = items.reduce((n, it) => n + Number(it.quantity || 0), 0);
              const inCart = resumedBill?.id === b.id;
              return (
                <div key={b.id} className={`flex items-center gap-3 p-3 ${inCart ? "bg-primary/5" : ""}`}>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-sm font-medium">{b.bill_no}</span>
                      {inCart && <Badge variant="outline" className="text-[10px]">In cart</Badge>}
                      {asProject(b.project) === "ss" && (
                        <Badge className="border-transparent bg-emerald-600 text-[10px] text-white hover:bg-emerald-600">Sasthya Seba</Badge>
                      )}
                      {b.channel && b.channel !== "counter" && (
                        <Badge variant="secondary" className="text-[10px]">{HELD_CHANNEL_LABELS[b.channel] ?? b.channel}</Badge>
                      )}
                    </div>
                    <p className="truncate text-xs text-muted-foreground">
                      {b.customer_name || "Walk-in"}{b.customer_phone ? ` · ${b.customer_phone}` : ""}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {qty} item{qty === 1 ? "" : "s"} · {new Date(b.updated_at || b.created_at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}
                      {b.note ? ` · ${b.note}` : ""}
                    </p>
                  </div>
                  <div className="shrink-0 text-right">
                    <div className="text-sm font-semibold tabular-nums">৳ {Number(b.total).toFixed(2)}</div>
                    <div className="mt-1 flex gap-1">
                      <HeldBillPrintMenu bill={b} />
                      <Button
                        size="icon"
                        variant="ghost"
                        className="h-8 w-8 text-destructive"
                        title="Remove from hold"
                        disabled={discardHeld.isPending || inCart}
                        onClick={() => discardHeld.mutate(b)}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                      <Button size="sm" disabled={resumeHeld.isPending} onClick={() => resumeHeld.mutate(b)}>
                        {inCart ? "Open" : "Resume"}
                      </Button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
          <DialogFooter className="sm:justify-between">
            <Button variant="link" asChild className="px-0 text-xs">
              <Link to="/pending-bills">Full pending bills page</Link>
            </Button>
            <Button variant="outline" onClick={() => setHeldOpen(false)}>Close</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={newCustOpen} onOpenChange={setNewCustOpen}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>New customer</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label>Name *</Label>
              <Input autoFocus value={newCustName} onChange={(e) => setNewCustName(e.target.value)} placeholder="Customer full name" />
            </div>
            <div className="space-y-1.5">
              <Label>Phone</Label>
              <Input value={newCustPhone} onChange={(e) => setNewCustPhone(e.target.value)} placeholder="01XXXXXXXXX" inputMode="tel" />
            </div>
            {hasOwnerBiz && (
              <div className="space-y-1.5">
                <Label>Business</Label>
                <BusinessPicker<Biz> value={newCustBiz} onChange={setNewCustBiz} extra={{ value: "both", label: "Both" }} />
              </div>
            )}
            <div className="space-y-1.5">
              <Label>Gender</Label>
              <div className="grid grid-cols-2 gap-2">
                {(["male", "female"] as const).map((g) => (
                  <Button
                    key={g}
                    type="button"
                    variant={newCustGender === g ? "default" : "outline"}
                    onClick={() => setNewCustGender(newCustGender === g ? "" : g)}
                    className="capitalize"
                  >
                    {g}
                  </Button>
                ))}
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setNewCustOpen(false)}>Cancel</Button>
            <Button disabled={createCustomer.isPending || !newCustName.trim()} onClick={() => createCustomer.mutate()}>
              {createCustomer.isPending ? "Saving..." : "Save customer"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** Phone with the typed last digits in bold ("01712345<b>678</b>"). */
function PhoneText({ phone, q }: { phone: string; q: string }) {
  const d = q.replace(/\D/g, "");
  if (isDigitSearch(q) && phoneMatch(phone, q) === 2) {
    // Bold the matching tail, counting digits from the end of the written number.
    let left = d.length, i = phone.length;
    while (i > 0 && left > 0) { i--; if (/\d/.test(phone[i])) left--; }
    return <span className="text-xs tabular-nums text-muted-foreground">{phone.slice(0, i)}<b className="text-foreground">{phone.slice(i)}</b></span>;
  }
  return <span className="text-xs text-muted-foreground">{phone}</span>;
}
