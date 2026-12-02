import { asBiz, bizLabel, bizMatches, type Biz } from "@/components/BusinessBadge";
import { BusinessPicker } from "@/components/BusinessPicker";
import { SupplierLedgerDialog } from "@/components/SupplierLedgerDialog";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Package, Plus, Search, AlertTriangle, Truck, PackagePlus, Printer, Wand2, ClipboardEdit, FileDown, Trash2, Upload, ClipboardList, Tags } from "lucide-react";
import { useAuth } from "@/lib/auth-context";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { supabase } from "@/integrations/supabase/client";
import { fuzzyMatch, codeMatch, type MatchRange } from "@/lib/fuzzy-search";
import { HighlightText } from "@/components/HighlightText";
import { PageHeader } from "@/components/PageHeader";
import { exportToExcel } from "@/lib/export-excel";
import { DOSE_FORMS, inferDoseForm } from "@/lib/clinical-master";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent } from "@/components/ui/card";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { MobileFilterBar } from "@/components/MobileFilterBar";

import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogTrigger,
} from "@/components/ui/dialog";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "sonner";
import { Checkbox } from "@/components/ui/checkbox";
import { ProductImageUpload, resolveProductImageUrl } from "@/components/ProductImageUpload";
import { StockCountDialog } from "@/components/StockCountDialog";
import { ProductImportDialog } from "@/components/ProductImportDialog";
import { BarcodeLabelDialog, type LabelProduct } from "@/components/BarcodeLabelDialog";
import { printLabelsBatch } from "@/lib/barcode-labels";
import { refreshAppData } from "@/lib/refresh-data";
import { fetchAll } from "@/lib/fetch-all";
import { useProductCategories, LEGACY_CATEGORIES, LEGACY_LABEL, type ProductCategory } from "@/lib/product-categories";
import { PROJECTS, asProject, projectLabel, type Project } from "@/lib/projects";

export const Route = createFileRoute("/_authenticated/inventory")({
  head: () => ({ meta: [{ title: "Inventory — Pet Care Vet ERP" }] }),
  component: InventoryPage,
});

const CATEGORIES = LEGACY_CATEGORIES;

function generateBarcode() {
  // CODE128-friendly: prefix + last 10 digits of timestamp + 2 random digits
  const ts = Date.now().toString().slice(-10);
  const rand = Math.floor(Math.random() * 90 + 10);
  return `PC${ts}${rand}`;
}

function printLabels(product: { name: string; selling_price: number; barcode: string | null }, copies: number) {
  if (!product.barcode) { toast.error("Set a barcode first"); return; }
  printLabelsBatch([{ name: product.name, selling_price: product.selling_price, barcode: product.barcode, copies }]);
}



function InventoryPage() {
  return (
    <div>
      <PageHeader
        title="Inventory"
        description="Products, suppliers, and stock movements."
        icon={Package}
      />
      <Tabs defaultValue="products">
        <TabsList className="grid w-full grid-cols-3 sm:inline-flex sm:w-auto">
          <TabsTrigger value="products">Products</TabsTrigger>
          <TabsTrigger value="suppliers">Suppliers</TabsTrigger>
          <TabsTrigger value="purchases">Purchases</TabsTrigger>
        </TabsList>
        <TabsContent value="products" className="mt-4"><ProductsTab /></TabsContent>
        <TabsContent value="suppliers" className="mt-4"><SuppliersTab /></TabsContent>
        <TabsContent value="purchases" className="mt-4"><PurchasesTab /></TabsContent>
      </Tabs>
    </div>
  );
}

/* -------------------- Products -------------------- */

function ProductThumb({ path, name }: { path: string | null; name: string }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    resolveProductImageUrl(path).then((u) => {
      if (!cancelled) setUrl(u);
    });
    return () => {
      cancelled = true;
    };
  }, [path]);
  if (!url) {
    return (
      <div className="h-8 w-8 rounded bg-muted flex items-center justify-center text-[10px] text-muted-foreground shrink-0">
        {name.charAt(0).toUpperCase()}
      </div>
    );
  }
  return <img src={url} alt={name} loading="lazy" decoding="async" className="h-8 w-8 rounded object-cover border shrink-0" />;
}


export type Product = {
  id: string; name: string; sku: string | null; barcode: string | null;
  category: string; unit: string | null; purchase_price: number; selling_price: number;
  tax_percent: number; stock_quantity: number; low_stock_threshold: number;
  is_active: boolean; description: string | null; image_url: string | null;
  project?: string | null; category_id?: string | null;
  /** Bulk / Mixed: purchases record the amount only, never stock. */
  no_stock?: boolean | null;
  /** Sold in parts at POS (0.5, 1.5 …). */
  loose_sale?: boolean | null;
  /** Service (doctor fee, x-ray …): billed without stock, not part of stock lists. */
  is_service?: boolean | null;
};

function ProductsTab() {
  const [q, setQ] = useState("");
  const [categoryFilter, setCategoryFilter] = useState<string>("all");
  const [projectFilter, setProjectFilterState] = useState<"all" | Project>(() => {
    try { const v = localStorage.getItem("inventory.project"); return v === "pcv" || v === "ss" ? v : "all"; } catch { return "all"; }
  });
  const setProjectFilter = (v: "all" | Project) => {
    setProjectFilterState(v); setCategoryFilter("all");
    try { localStorage.setItem("inventory.project", v); } catch { /* ignore */ }
  };
  const [catsOpen, setCatsOpen] = useState(false);
  const { available: hasCats, byId: catById } = useProductCategories();
  const catName = (p: Product) => (p.category_id && catById.get(p.category_id)?.name) || LEGACY_LABEL[p.category] || p.category;
  const [stockFilter, setStockFilter] = useState<string>("all");
  const [editing, setEditing] = useState<Product | null>(null);
  const [open, setOpen] = useState(false);
  const [adjusting, setAdjusting] = useState<Product | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkOpen, setBulkOpen] = useState(false);
  const [countOpen, setCountOpen] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [recatOpen, setRecatOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [deleting, setDeleting] = useState<Product | null>(null);
  const { hasRole } = useAuth();
  const isAdmin = hasRole("admin");
  const queryClient = useQueryClient();

  const deleteMut = useMutation({
    mutationFn: async (p: Product) => {
      const { error } = await supabase.from("products").delete().eq("id", p.id);
      if (error) {
        // FK constraint: product has sales/purchases history — soft-deactivate instead
        if ((error as { code?: string }).code === "23503" || /foreign key/i.test(error.message)) {
          const { error: upErr } = await supabase.from("products").update({ is_active: false }).eq("id", p.id);
          if (upErr) throw upErr;
          return "deactivated" as const;
        }
        throw error;
      }
      return "deleted" as const;
    },
    onSuccess: (result, p) => {
      queryClient.invalidateQueries({ queryKey: ["products"] });
      if (result === "deleted") toast.success(`"${p.name}" deleted`);
      else toast.info(`"${p.name}" has sales/purchase history — marked Inactive instead of deleting`);
      setDeleting(null);
    },
    onError: (e: unknown) => toast.error(e instanceof Error ? e.message : "Delete failed"),
  });

  const { data: products = [], isLoading } = useQuery({
    queryKey: ["products"],
    queryFn: async () => {
      // Paged — products after the first 1000 were missing from Inventory.
      return fetchAll<Product>(() => supabase.from("products").select("*").order("name").order("id"));
    },
  });

  const inProject = (p: Product) => projectFilter === "all" || (p.project ?? "pcv") === projectFilter;
  // Category order (Dry Food, Wet Food … as set in Categories): Pet Care first, then Sasthya Seba.
  const catRank = (p: Product) => {
    const c = p.category_id ? catById.get(p.category_id) : undefined;
    return c ? (asProject(c.project) === "ss" ? 1000 : 0) + (Number(c.sort) || 0) : 5000;
  };
  const availableCategories = Array.from(
    products.filter(inProject).reduce((m, p) => (m.has(catName(p)) ? m : m.set(catName(p), catRank(p))), new Map<string, number>()),
  ).sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0])).map(([n]) => n);
  const projectCount = (k: Project) => products.filter((p) => (p.project ?? "pcv") === k).length;

  // Typo-tolerant name search; matched words are highlighted in the list.
  const searchRanges = useMemo(() => {
    const map = new Map<string, MatchRange[]>();
    const s = q.trim();
    if (!s) return map;
    for (const p of products) {
      const m = fuzzyMatch(p.name, s);
      if (m) map.set(p.id, m.ranges);
      else if (codeMatch(p.sku, s) || codeMatch(p.barcode, s)) map.set(p.id, []);
    }
    return map;
  }, [products, q]);

  const filtered = products.filter((p) => {
    const matchesSearch = !q.trim() || searchRanges.has(p.id);
    const matchesCategory = categoryFilter === "all" || catName(p) === categoryFilter;
    if (!inProject(p)) return false;
    const stock = Number(p.stock_quantity);
    const threshold = Number(p.low_stock_threshold);
    const matchesStock =
      stockFilter === "all" ||
      (!!p.is_service ? false :
      (stockFilter === "low" && stock > 0 && stock <= threshold) ||
      (stockFilter === "out" && stock <= 0) ||
      (stockFilter === "in" && stock > threshold) ||
      (stockFilter === "nocost" && !(Number(p.purchase_price) > 0)));
    return matchesSearch && matchesCategory && matchesStock;
  });

  const lowStockCount = products.filter((p) => inProject(p) && !p.is_service && Number(p.stock_quantity) > 0 && Number(p.stock_quantity) <= Number(p.low_stock_threshold)).length;
  const outCount = products.filter((p) => inProject(p) && !p.is_service && Number(p.stock_quantity) <= 0).length;

  // Stock value: what the shelf cost (purchase price) and what it sells for.
  const costValue = (p: Product) => p.is_service ? 0 : Math.max(0, Number(p.stock_quantity) || 0) * (Number(p.purchase_price) || 0);
  const saleValue = (p: Product) => p.is_service ? 0 : Math.max(0, Number(p.stock_quantity) || 0) * (Number(p.selling_price) || 0);
  const [sortBy, setSortBy] = useState<"name" | "stock" | "value">("name");
  const [view, setView] = useState<"products" | "categories">("products");
  // "Name" lists products category by category (in category order), A→Z inside each.
  const sorted = sortBy === "name"
    ? [...filtered].sort((a, b) => catRank(a) - catRank(b) || catName(a).localeCompare(catName(b)) || a.name.localeCompare(b.name))
    : [...filtered].sort((a, b) => sortBy === "stock"
      ? Number(b.stock_quantity) - Number(a.stock_quantity)
      : costValue(b) - costValue(a));
  const catKey = (p: Product) => `${p.project ?? "pcv"}|${catName(p)}`;
  const catCounts = filtered.reduce((m, p) => m.set(catKey(p), (m.get(catKey(p)) ?? 0) + 1), new Map<string, number>());
  const totals = filtered.reduce((t, p) => ({
    qty: t.qty + Math.max(0, Number(p.stock_quantity) || 0),
    cost: t.cost + costValue(p),
    sale: t.sale + saleValue(p),
  }), { qty: 0, cost: 0, sale: 0 });
  const money = (n: number) => `৳ ${Math.round(n).toLocaleString("en-IN")}`;
  /** One row per business + category, with totals — the "By category" view. */
  const byCategory = useMemo(() => {
    const map = new Map<string, { project: Project; name: string; count: number; qty: number; cost: number; sale: number; low: number; out: number }>();
    for (const p of products) {
      if (!inProject(p) || !p.is_active) continue;
      const project = asProject(p.project);
      const name = catName(p);
      const key = `${project}|${name}`;
      const r = map.get(key) ?? { project, name, count: 0, qty: 0, cost: 0, sale: 0, low: 0, out: 0 };
      const st = Number(p.stock_quantity) || 0;
      r.count++; r.qty += Math.max(0, st); r.cost += costValue(p); r.sale += saleValue(p);
      if (st <= 0) r.out++; else if (st <= Number(p.low_stock_threshold)) r.low++;
      map.set(key, r);
    }
    return [...map.values()].sort((a, b) => a.project.localeCompare(b.project) || b.cost - a.cost);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [products, projectFilter, catById]);

  const labelProducts: LabelProduct[] = useMemo(() => {
    const source = selected.size > 0
      ? products.filter((p) => selected.has(p.id) && p.barcode)
      : filtered.filter((p) => p.barcode);
    return source.map((p) => {
      const stock = Math.max(0, Math.floor(Number(p.stock_quantity) || 0));
      return {
        id: p.id,
        name: p.name,
        selling_price: Number(p.selling_price),
        barcode: p.barcode,
        sku: p.sku,
        badge: {
          label: `Stock ${stock}`,
          tone: stock <= 0 ? "destructive" : stock <= Number(p.low_stock_threshold || 0) ? "secondary" : "outline",
        } as LabelProduct["badge"],
      };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [products, selected, q, categoryFilter, stockFilter, projectFilter]);

  return (
    <div className="space-y-4">
      <MobileFilterBar
        search={{ value: q, onChange: setQ, placeholder: "Search products, SKU, barcode…" }}
        groups={[
          {
            key: "category",
            label: "Category",
            value: categoryFilter,
            onChange: setCategoryFilter,
            options: [
              { value: "all", label: "All categories" },
              ...availableCategories.map((c) => ({ value: c, label: c })),
            ],
          },
          {
            key: "stock",
            label: "Stock",
            value: stockFilter,
            onChange: setStockFilter,
            options: [
              { value: "all", label: "All stock" },
              { value: "low", label: `Low stock (${lowStockCount})` },
              { value: "out", label: `Out of stock (${outCount})` },
              { value: "in", label: "In stock" },
              { value: "nocost", label: `No purchase price (${products.filter((p) => inProject(p) && p.is_active && !(Number(p.purchase_price) > 0)).length})` },
            ],
          },
        ]}
        onClear={() => { setQ(""); setCategoryFilter("all"); setStockFilter("all"); }}
      />
      <div className="flex flex-wrap items-center gap-2">
        <div className="inline-flex rounded-md border p-0.5" role="tablist" aria-label="Project">
          {([{ key: "all", label: "All", count: products.length }, ...PROJECTS.map((p) => ({ key: p.key, label: p.label, count: projectCount(p.key) }))] as { key: "all" | Project; label: string; count: number }[]).map((t) => (
            <button
              key={t.key}
              type="button"
              role="tab"
              aria-selected={projectFilter === t.key}
              onClick={() => setProjectFilter(t.key)}
              className={`rounded px-3 py-1 text-sm transition-colors ${projectFilter === t.key ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"}`}
            >
              {t.label} <span className="opacity-70">({t.count})</span>
            </button>
          ))}
        </div>
        {hasCats && (
          <Button variant="outline" size="sm" onClick={() => setCatsOpen(true)}>Categories</Button>
        )}
        {hasCats && <ManageCategoriesDialog open={catsOpen} onOpenChange={setCatsOpen} products={products} defaultProject={projectFilter === "all" ? "pcv" : projectFilter} />}

        <div className="ml-auto text-xs text-muted-foreground hidden sm:block">
          {filtered.length} of {products.length}
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            if (filtered.length === 0) { toast.error("No products to export"); return; }
            exportToExcel(
              filtered.map((p) => ({
                Name: p.name,
                SKU: p.sku ?? "",
                Barcode: p.barcode ?? "",
                Project: projectLabel(p.project),
                Category: catName(p),
                Unit: p.unit ?? "",
                "Purchase Price": Number(p.purchase_price),
                "Selling Price": Number(p.selling_price),
                "Tax %": Number(p.tax_percent),
                Stock: Number(p.stock_quantity),
                "Low Stock Alert": Number(p.low_stock_threshold),
                "Stock Value": Number(p.stock_quantity) * Number(p.purchase_price),
                Status: p.is_active ? "Active" : "Inactive",
              })),
              "product-list",
              "Products",
            );
            toast.success(`Exported ${filtered.length} products`);
          }}
        >
          <FileDown className="h-4 w-4" /> Excel
        </Button>
        <Button variant="outline" size="sm" onClick={() => setImportOpen(true)}>
          <Upload className="h-4 w-4" /> Upload products
        </Button>
        <ProductImportDialog open={importOpen} onOpenChange={setImportOpen} existing={products as any[]} />
        <Button variant="outline" size="sm" onClick={() => setSheetOpen(true)}>
          <ClipboardList className="h-4 w-4" /> Stock Sheet
        </Button>
        <Button variant="outline" size="sm" onClick={async () => {
          try {
            const { downloadStockValueXlsx } = await import("@/lib/stock-value-export");
            const keys = projectFilter === "all" ? PROJECTS.map((x) => x.key) : [projectFilter];
            const sheets = keys.map((k) => {
              const list = products
                .filter((p) => p.is_active && !p.is_service && (p.project ?? "pcv") === k && catName(p) !== "Service")
                .sort((a, b) => catRank(a) - catRank(b) || catName(a).localeCompare(catName(b)) || a.name.localeCompare(b.name));
              const secs = new Map<string, { name: string; purchase: number; sale: number; qty: number }[]>();
              for (const p of list) {
                const t = catName(p) || "Other / Uncategorized";
                (secs.get(t) ?? secs.set(t, []).get(t)!).push({
                  name: p.name.replace(/\s+/g, " ").trim(), purchase: Number(p.purchase_price) || 0,
                  sale: Number(p.selling_price) || 0, qty: Number(p.stock_quantity) || 0,
                });
              }
              return { business: projectLabel(k), sections: [...secs].map(([title, items]) => ({ title, items })) };
            });
            await downloadStockValueXlsx(sheets);
          } catch (e) {
            toast.error(e instanceof Error ? e.message : "Download failed");
          }
        }}>
          <FileDown className="h-4 w-4" /> Stock Value List
        </Button>
        <Button asChild variant="outline" size="sm">
          <Link to="/adjustments/verification"><FileDown className="h-4 w-4" /> Verification Report</Link>
        </Button>
        {isAdmin && selected.size > 0 && (
          <Button variant="outline" size="sm" onClick={() => setRecatOpen(true)}>
            <Tags className="h-4 w-4" /> Change category ({selected.size})
          </Button>
        )}
        <Button asChild variant="outline" size="sm">
          <Link to="/inventory/count"><ClipboardEdit className="h-4 w-4" /> Stock Adjustment</Link>
        </Button>
        <StockCountDialog open={countOpen} onOpenChange={setCountOpen} products={[...filtered].filter((p) => catName(p) !== "Service").sort((a, b) => catRank(a) - catRank(b) || catName(a).localeCompare(catName(b)) || a.name.localeCompare(b.name)).map((p) => ({ ...p, category: catName(p) }))} />
        <Button
          variant="secondary"
          size="sm"
          onClick={() => {
            const count = selected.size > 0
              ? products.filter((p) => selected.has(p.id) && p.barcode).length
              : filtered.filter((p) => p.barcode).length;
            if (count === 0) { toast.error("No products with barcode found"); return; }
            setBulkOpen(true);
          }}
        >
          <Printer className="h-4 w-4" /> Barcode Labels{selected.size > 0 ? ` (${selected.size})` : ""}
        </Button>

        <Dialog open={open} onOpenChange={(v) => { setOpen(v); if (!v) setEditing(null); }}>
          <DialogTrigger asChild>
            <Button><Plus className="h-4 w-4" /> New product</Button>
          </DialogTrigger>
          <ProductDialog key={editing?.id ?? `new-${projectFilter}`} product={editing} defaultProject={projectFilter === "all" ? "pcv" : projectFilter} hasNoStock={products.length > 0 && "no_stock" in products[0]} hasLoose={products.length > 0 && "loose_sale" in products[0]} onDone={() => setOpen(false)} />
        </Dialog>
      </div>

      {/* Stock value of what is listed (follows business, category, stock and search filters). */}
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2 rounded-lg border bg-card px-4 py-3 text-sm">
        <div><span className="text-muted-foreground">Products</span> <b className="tabular-nums">{filtered.length}</b></div>
        <div><span className="text-muted-foreground">Stock</span> <b className="tabular-nums">{Math.round(totals.qty).toLocaleString("en-IN")}</b></div>
        <div><span className="text-muted-foreground">Value at cost</span> <b className="tabular-nums">{money(totals.cost)}</b></div>
        <div><span className="text-muted-foreground">Value at selling price</span> <b className="tabular-nums">{money(totals.sale)}</b></div>
        <div><span className="text-muted-foreground">Expected profit</span> <b className="tabular-nums text-emerald-700">{money(totals.sale - totals.cost)}</b></div>
        <div className="ml-auto flex items-center gap-2">
          <div className="inline-flex rounded-md border p-0.5" role="tablist" aria-label="View">
            {([["products", "Products"], ["categories", "By category"]] as const).map(([k, l]) => (
              <button key={k} type="button" role="tab" aria-selected={view === k} onClick={() => setView(k)}
                className={`rounded px-3 py-1 text-sm ${view === k ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"}`}>{l}</button>
            ))}
          </div>
          {view === "products" && (
            <Select value={sortBy} onValueChange={(v) => setSortBy(v as typeof sortBy)}>
              <SelectTrigger className="h-8 w-40" aria-label="Sort"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="name">Sort: Name</SelectItem>
                <SelectItem value="stock">Sort: Most stock</SelectItem>
                <SelectItem value="value">Sort: Highest value</SelectItem>
              </SelectContent>
            </Select>
          )}
        </div>
      </div>

      {view === "categories" && (
        <Card>
          <CardContent className="p-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Business</TableHead>
                  <TableHead>Category</TableHead>
                  <TableHead className="text-right">Products</TableHead>
                  <TableHead className="text-right">Stock</TableHead>
                  <TableHead className="text-right">Value at cost</TableHead>
                  <TableHead className="text-right">Value at selling price</TableHead>
                  <TableHead className="text-right">Low</TableHead>
                  <TableHead className="text-right">Out</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {byCategory.length === 0 && (
                  <TableRow><TableCell colSpan={8} className="py-6 text-center text-muted-foreground">No products.</TableCell></TableRow>
                )}
                {byCategory.map((r) => {
                  const pr = PROJECTS.find((x) => x.key === r.project)!;
                  const open = (stock: string) => { setCategoryFilter(r.name); setStockFilter(stock); setView("products"); if (projectFilter === "all") setProjectFilterState(r.project); };
                  return (
                    <TableRow key={`${r.project}|${r.name}`} className="cursor-pointer" onClick={() => open("all")}>
                      <TableCell><span className="inline-flex items-center gap-2"><span className="h-2 w-2 rounded-full" style={{ background: pr.tone }} />{pr.short}</span></TableCell>
                      <TableCell className="font-medium">{r.name}</TableCell>
                      <TableCell className="text-right tabular-nums">{r.count}</TableCell>
                      <TableCell className="text-right tabular-nums">{Math.round(r.qty).toLocaleString("en-IN")}</TableCell>
                      <TableCell className="text-right tabular-nums">{money(r.cost)}</TableCell>
                      <TableCell className="text-right tabular-nums">{money(r.sale)}</TableCell>
                      <TableCell className="text-right">
                        {r.low > 0 ? <button type="button" className="font-medium text-amber-700 underline-offset-2 hover:underline" onClick={(e) => { e.stopPropagation(); open("low"); }}>{r.low}</button> : <span className="text-muted-foreground">0</span>}
                      </TableCell>
                      <TableCell className="text-right">
                        {r.out > 0 ? <button type="button" className="font-medium text-destructive underline-offset-2 hover:underline" onClick={(e) => { e.stopPropagation(); open("out"); }}>{r.out}</button> : <span className="text-muted-foreground">0</span>}
                      </TableCell>
                    </TableRow>
                  );
                })}
                {(projectFilter === "all" ? PROJECTS.map((p) => p.key) : [projectFilter]).map((k) => {
                  const rows = byCategory.filter((r) => r.project === k);
                  if (!rows.length) return null;
                  const sum = (f: (r: (typeof rows)[number]) => number) => rows.reduce((n, r) => n + f(r), 0);
                  return (
                    <TableRow key={`t-${k}`} className="bg-muted/40 font-semibold">
                      <TableCell colSpan={2}>Total — {projectLabel(k)}</TableCell>
                      <TableCell className="text-right tabular-nums">{sum((r) => r.count)}</TableCell>
                      <TableCell className="text-right tabular-nums">{Math.round(sum((r) => r.qty)).toLocaleString("en-IN")}</TableCell>
                      <TableCell className="text-right tabular-nums">{money(sum((r) => r.cost))}</TableCell>
                      <TableCell className="text-right tabular-nums">{money(sum((r) => r.sale))}</TableCell>
                      <TableCell className="text-right tabular-nums">{sum((r) => r.low)}</TableCell>
                      <TableCell className="text-right tabular-nums">{sum((r) => r.out)}</TableCell>
                    </TableRow>
                  );
                })}
                {projectFilter === "all" && byCategory.length > 0 && (
                  <TableRow className="bg-muted font-bold">
                    <TableCell colSpan={2}>Grand total</TableCell>
                    <TableCell className="text-right tabular-nums">{byCategory.reduce((n, r) => n + r.count, 0)}</TableCell>
                    <TableCell className="text-right tabular-nums">{Math.round(byCategory.reduce((n, r) => n + r.qty, 0)).toLocaleString("en-IN")}</TableCell>
                    <TableCell className="text-right tabular-nums">{money(byCategory.reduce((n, r) => n + r.cost, 0))}</TableCell>
                    <TableCell className="text-right tabular-nums">{money(byCategory.reduce((n, r) => n + r.sale, 0))}</TableCell>
                    <TableCell className="text-right tabular-nums">{byCategory.reduce((n, r) => n + r.low, 0)}</TableCell>
                    <TableCell className="text-right tabular-nums">{byCategory.reduce((n, r) => n + r.out, 0)}</TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </CardContent>
          <div className="flex justify-end border-t p-2">
            <Button variant="outline" size="sm" onClick={() => exportToExcel(byCategory.map((r) => ({
              Business: projectLabel(r.project), Category: r.name, Products: r.count, Stock: r.qty,
              "Value at cost": Math.round(r.cost), "Value at selling price": Math.round(r.sale), Low: r.low, Out: r.out,
            })), "stock-by-category", "By category")}>
              <FileDown className="h-4 w-4" /> Excel
            </Button>
          </div>
        </Card>
      )}

      {/* Phones: products grouped by category, one card each */}
      <div className={view === "products" ? "space-y-1.5 md:hidden" : "hidden"}>
        {isLoading && <p className="py-8 text-center text-sm text-muted-foreground">Loading…</p>}
        {!isLoading && filtered.length === 0 && <p className="py-8 text-center text-sm text-muted-foreground">No products found.</p>}
        {sorted.map((p, i) => {
          const low = !p.is_service && Number(p.stock_quantity) <= Number(p.low_stock_threshold);
          const heading = sortBy === "name" && (i === 0 || catName(sorted[i - 1]) !== catName(p) || (sorted[i - 1].project ?? "pcv") !== (p.project ?? "pcv"));
          return (
            <Fragment key={p.id}>
              {heading && (
                <p className="sticky top-14 z-10 -mx-1 bg-background/95 px-1 pb-1 pt-3 text-sm font-semibold backdrop-blur">
                  {catName(p)} <span className="text-xs font-normal text-muted-foreground">· {catCounts.get(catKey(p)) ?? 0}</span>
                </p>
              )}
              <div className={`flex items-center gap-3 rounded-xl border bg-card p-2.5 ${selected.has(p.id) ? "border-primary bg-primary/5" : ""}`}>
                <ProductThumb path={p.image_url} name={p.name} />
                <Checkbox className="h-5 w-5 shrink-0" checked={selected.has(p.id)} aria-label={`Select ${p.name}`}
                  onCheckedChange={(v) => setSelected((prev) => { const n = new Set(prev); if (v) n.add(p.id); else n.delete(p.id); return n; })} />
                <button type="button" className="-ml-1 flex min-w-0 flex-1 items-center gap-2.5 text-left" onClick={() => { setEditing(p); setOpen(true); }}>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium"><HighlightText text={p.name} ranges={searchRanges.get(p.id)} /></span>
                    <span className="block text-xs text-muted-foreground tabular-nums">
                      ৳ {Number(p.selling_price).toFixed(0)}
                      {!p.is_active && " · Inactive"}
                      {sortBy !== "name" && ` · ${catName(p)}`}
                    </span>
                  </span>
                  <span className={`shrink-0 text-right text-sm font-semibold tabular-nums ${low ? "text-destructive" : ""}`}>
                    {p.is_service ? <span className="text-xs font-medium text-sky-700">Service</span> : <>{Number(p.stock_quantity)}<span className="ml-0.5 text-[11px] font-normal text-muted-foreground">{p.unit ?? ""}</span></>}
                  </span>
                </button>
                <Button variant="ghost" size="icon" className="h-9 w-9 shrink-0" aria-label={`Adjust stock of ${p.name}`} onClick={() => setAdjusting(p)}>
                  <ClipboardEdit className="h-4 w-4" />
                </Button>
              </div>
            </Fragment>
          );
        })}
      </div>

      <Card className={view === "products" ? "hidden md:block" : "hidden"}>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>
                  <span className="flex items-center gap-2">
                  <Checkbox className="h-5 w-5"
                    checked={filtered.length > 0 && filtered.every((p) => selected.has(p.id))}
                    onCheckedChange={(v) => {
                      setSelected((prev) => {
                        const next = new Set(prev);
                        if (v) filtered.forEach((p) => next.add(p.id));
                        else filtered.forEach((p) => next.delete(p.id));
                        return next;
                      });
                    }}
                    aria-label="Select all"
                  />
                  Name
                  </span>
                </TableHead>
                <TableHead>Category</TableHead>
                <TableHead>SKU</TableHead>
                <TableHead>Barcode</TableHead>
                <TableHead className="text-right">Price</TableHead>
                <TableHead className="text-right">Stock</TableHead>
                <TableHead className="text-right">Value</TableHead>
                <TableHead></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading && <TableRow><TableCell colSpan={8} className="text-center py-6 text-muted-foreground">Loading...</TableCell></TableRow>}
              {!isLoading && filtered.length === 0 && (
                <TableRow><TableCell colSpan={8} className="text-center py-6 text-muted-foreground">No products yet.</TableCell></TableRow>
              )}
              {sorted.map((p, i) => {
                const low = !p.is_service && Number(p.stock_quantity) <= Number(p.low_stock_threshold);
                // Category heading row when the list is in category order.
                const heading = sortBy === "name" && (i === 0 || catName(sorted[i - 1]) !== catName(p) || (sorted[i - 1].project ?? "pcv") !== (p.project ?? "pcv"));
                return (
                  <Fragment key={p.id}>
                  {heading && (
                    <TableRow className="bg-muted/60 hover:bg-muted/60">
                      <TableCell colSpan={8} className="py-2 text-sm font-semibold">
                        {catName(p)}
                        <span className="ml-2 text-xs font-normal text-muted-foreground">{catCounts.get(catKey(p)) ?? 0} products</span>
                      </TableCell>
                    </TableRow>
                  )}
                  <TableRow data-state={selected.has(p.id) ? "selected" : undefined}>
                    <TableCell className="font-medium">
                      <div className="flex items-center gap-2">
                        <ProductThumb path={p.image_url} name={p.name} />
                      <Checkbox className="h-5 w-5 shrink-0"
                        checked={selected.has(p.id)}
                        onCheckedChange={(v) => {
                          setSelected((prev) => {
                            const next = new Set(prev);
                            if (v) next.add(p.id); else next.delete(p.id);
                            return next;
                          });
                        }}
                        aria-label={`Select ${p.name}`}
                      />
                        <HighlightText text={p.name} ranges={searchRanges.get(p.id)} />
                        {!p.is_active && <Badge variant="secondary" className="ml-1">Inactive</Badge>}
                        {p.no_stock && <Badge variant="outline" className="ml-1 border-amber-300 bg-amber-50 text-amber-800">Bulk</Badge>}
                        {p.loose_sale && <Badge variant="outline" className="ml-1" title="Sold in parts at POS (0.5, 1.5 …)">Loose</Badge>}
                        {p.is_service && <Badge variant="outline" className="ml-1 border-sky-300 bg-sky-50 text-sky-800" title="Billed without stock">Service</Badge>}
                      </div>
                    </TableCell>
                    <TableCell>
                      <Badge variant="outline">{catName(p)}</Badge>
                      {projectFilter === "all" && (p.project ?? "pcv") === "ss" && (
                        <Badge className="ml-1 border-transparent bg-emerald-600 text-white hover:bg-emerald-600">SS</Badge>
                      )}
                    </TableCell>
                    <TableCell className="text-muted-foreground text-xs">{p.sku ?? "—"}</TableCell>
                    <TableCell className="font-mono text-[11px] text-muted-foreground">{p.barcode ?? "—"}</TableCell>
                    <TableCell className="text-right">৳ {Number(p.selling_price).toFixed(2)}</TableCell>
                    <TableCell className="text-right">
                      <span className={low ? "text-destructive font-medium" : p.is_service ? "text-xs text-sky-700" : ""}>
                        {p.is_service ? "Service" : `${Number(p.stock_quantity)} ${p.unit ?? ""}`}
                      </span>
                      {low && <AlertTriangle className="inline h-3.5 w-3.5 ml-1 text-destructive" />}
                    </TableCell>
                    <TableCell className="text-right tabular-nums text-muted-foreground">{money(costValue(p))}</TableCell>
                    <TableCell className="text-right">
                      <div className="flex justify-end gap-1">
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-8 w-8"
                          title="Adjust stock"
                          onClick={() => setAdjusting(p)}
                        >
                          <ClipboardEdit className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-8 w-8"
                          title={p.barcode ? `Print ${Math.max(1, Math.floor(Number(p.stock_quantity) || 0))} label(s) — stock qty` : "No barcode — edit product first"}
                          disabled={!p.barcode}
                          onClick={() => printLabels(p, Math.max(1, Math.floor(Number(p.stock_quantity) || 0)))}

                        >
                          <Printer className="h-3.5 w-3.5" />
                        </Button>
                        <Button variant="ghost" size="sm" onClick={() => { setEditing(p); setOpen(true); }}>Edit</Button>
                        {isAdmin && (
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-8 w-8 text-destructive hover:text-destructive"
                            title="Delete product"
                            onClick={() => setDeleting(p)}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                  </Fragment>
                );
              })}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <QuickAdjustDialog product={adjusting} onOpenChange={(v) => { if (!v) setAdjusting(null); }} />
      <AlertDialog open={!!deleting} onOpenChange={(v) => { if (!v) setDeleting(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete product?</AlertDialogTitle>
            <AlertDialogDescription>
              "{deleting?.name}" will be deleted permanently. If it has sales or purchase history it cannot be deleted — it will be marked "Inactive" instead.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => deleting && deleteMut.mutate(deleting)}
              disabled={deleteMut.isPending}
            >
              {deleteMut.isPending ? "Deleting…" : "Delete"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <StockSheetDialog
        open={sheetOpen}
        onOpenChange={setSheetOpen}
        products={products.filter((p) => p.is_active && !p.is_service && inProject(p))}
        projectFilter={projectFilter}
        catName={catName}
        catRank={catRank}
      />
      <RecategorizeDialog
        open={recatOpen}
        onOpenChange={setRecatOpen}
        products={products.filter((p) => selected.has(p.id))}
        onDone={() => { setRecatOpen(false); setSelected(new Set()); queryClient.invalidateQueries({ queryKey: ["products"] }); }}
      />
      <BarcodeLabelDialog
        open={bulkOpen}
        onOpenChange={setBulkOpen}
        products={labelProducts}
        hint="Copies default to 0 — use the +/− buttons or quick-set rows to choose how many labels to print. Stock is never changed by printing."
        onDone={() => { setBulkOpen(false); setSelected(new Set()); }}
      />
    </div>
  );
}

/** Monthly physical stock sheet: all categories or one, as an .xlsx. Reading only. */
function StockSheetDialog({ open, onOpenChange, products, projectFilter, catName, catRank }: {
  open: boolean; onOpenChange: (v: boolean) => void; products: Product[];
  projectFilter: "all" | Project; catName: (p: Product) => string; catRank: (p: Product) => number;
}) {
  const [scope, setScope] = useState("all");
  const [busy, setBusy] = useState(false);
  // Services are not stock: left out. Everything else is counted, zero stock included.
  const stockItems = products.filter((p) => catName(p) !== "Service" && p.category !== "service");
  const groups = useMemo(() => {
    const m = new Map<string, { rank: number; items: Product[] }>();
    for (const p of stockItems) {
      const k = catName(p);
      const g = m.get(k) ?? { rank: catRank(p), items: [] };
      g.items.push(p);
      m.set(k, g);
    }
    return [...m.entries()].sort((a, b) => a[1].rank - b[1].rank || a[0].localeCompare(b[0]))
      .map(([title, g]) => ({ title, products: g.items.sort((a, b) => a.name.localeCompare(b.name)) }));
  }, [stockItems]); // eslint-disable-line react-hooks/exhaustive-deps
  const chosen = scope === "all" ? groups : groups.filter((g) => g.title === scope);
  const count = chosen.reduce((n, g) => n + g.products.length, 0);

  async function download() {
    setBusy(true);
    try {
      const { downloadStockSheet } = await import("@/lib/stock-sheet-export");
      await downloadStockSheet({
        sections: chosen,
        business: projectFilter === "all" ? "All businesses" : projectLabel(projectFilter),
        scope: scope === "all" ? "All Categories" : scope,
      });
      toast.success(`Stock sheet downloaded — ${count} products`);
      onOpenChange(false);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Download failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader><DialogTitle>Monthly stock sheet</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">
            Excel sheet for counting stock by hand: SL, product, sale price, current stock, a blank column for the
            physical count and the change. Every product is listed, zero stock too. Nothing in the POS changes.
          </p>
          <div className="space-y-1.5">
            <Label>Category</Label>
            <Select value={scope} onValueChange={setScope}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Categories ({stockItems.length})</SelectItem>
                {groups.map((g) => <SelectItem key={g.title} value={g.title}>{g.title} ({g.products.length})</SelectItem>)}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">
              Business: {projectFilter === "all" ? "all businesses" : projectLabel(projectFilter)} — change it with the tabs above the list.
            </p>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={download} disabled={busy || count === 0}>
            <FileDown className="h-4 w-4" /> {busy ? "Preparing…" : `Download .xlsx (${count})`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Move the selected products to another category of the same business. */
export function RecategorizeDialog({ open, onOpenChange, products, onDone }: {
  open: boolean; onOpenChange: (v: boolean) => void; products: Pick<Product, "id" | "project">[]; onDone: () => void;
}) {
  const { cats } = useProductCategories();
  const [catId, setCatId] = useState("");
  const [busy, setBusy] = useState(false);
  const projects = new Set(products.map((p) => asProject(p.project)));
  const options = cats.filter((c) => c.is_active && projects.has(asProject(c.project)));
  const target = cats.find((c) => c.id === catId);
  const movable = target ? products.filter((p) => asProject(p.project) === asProject(target.project)) : [];

  async function save() {
    if (!target) return;
    setBusy(true);
    try {
      const ids = movable.map((p) => p.id);
      for (let i = 0; i < ids.length; i += 150) {
        const { error } = await (supabase as any).from("products")
          .update({ category_id: target.id, category: target.legacy_category })
          .in("id", ids.slice(i, i + 150));
        if (error) throw error;
      }
      const skipped = products.length - movable.length;
      toast.success(`${movable.length} product(s) moved to ${target.name}${skipped ? ` — ${skipped} of the other business skipped` : ""}`);
      setCatId("");
      onDone();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not change the category");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader><DialogTitle>Change category — {products.length} product(s)</DialogTitle></DialogHeader>
        <div className="space-y-1.5">
          <Label>New category</Label>
          <Select value={catId} onValueChange={setCatId}>
            <SelectTrigger><SelectValue placeholder="Choose a category" /></SelectTrigger>
            <SelectContent>
              {options.map((c) => (
                <SelectItem key={c.id} value={c.id}>{c.name}{projects.size > 1 ? ` · ${projectLabel(asProject(c.project))}` : ""}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          {target && movable.length < products.length && (
            <p className="text-xs text-amber-700">{products.length - movable.length} selected product(s) belong to the other business and stay as they are.</p>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={save} disabled={!target || busy || movable.length === 0}>{busy ? "Saving…" : "Move"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const ADJUST_REASONS = [
  { value: "damage", label: "Damaged / Broken" },
  { value: "loss", label: "Lost / Missing" },
  { value: "found", label: "Found / Extra" },
  { value: "correction", label: "Manual Correction" },
  { value: "expired", label: "Expired" },
  { value: "other", label: "Other" },
] as const;

function QuickAdjustDialog({ product, onOpenChange }: { product: Product | null; onOpenChange: (v: boolean) => void }) {
  const qc = useQueryClient();
  const [direction, setDirection] = useState<"in" | "out">("out");
  const [qty, setQty] = useState("");
  const [reason, setReason] = useState<string>("damage");
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);

  function reset() { setDirection("out"); setQty(""); setReason("damage"); setNotes(""); }

  async function submit() {
    if (!product) return;
    const n = Number(qty);
    if (!n || n <= 0) return toast.error("Quantity must be greater than 0");
    setSaving(true);
    const change = direction === "in" ? n : -n;
    const { error } = await supabase.rpc("adjust_stock" as never, {
      _product_id: product.id,
      _quantity_change: change,
      _reason: reason,
      _notes: notes.trim() || null,
    } as never);
    setSaving(false);
    if (error) return toast.error(error.message);
    toast.success("Stock updated");
    refreshAppData();
    qc.invalidateQueries({ queryKey: ["products"] });
      qc.invalidateQueries({ queryKey: ["pos-products"] });
    qc.invalidateQueries({ queryKey: ["stock-adjustments"] });
    reset();
    onOpenChange(false);
  }

  return (
    <Dialog open={!!product} onOpenChange={(v) => { if (!v) reset(); onOpenChange(v); }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Adjust Stock — {product?.name}</DialogTitle>
        </DialogHeader>
        {product && (
          <div className="space-y-4">
            <div className="rounded-md bg-muted p-3 text-sm">
              Current stock: <b>{Number(product.stock_quantity)} {product.unit ?? ""}</b>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <Label>Direction</Label>
                <Select value={direction} onValueChange={(v: "in" | "out") => setDirection(v)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="out">➖ Decrease</SelectItem>
                    <SelectItem value="in">➕ Increase</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label>Quantity</Label>
                <Input type="number" min="0" step="any" value={qty} onChange={(e) => setQty(e.target.value)} placeholder="0" />
              </div>
            </div>
            <div>
              <Label>Reason</Label>
              <Select value={reason} onValueChange={setReason}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {ADJUST_REASONS.map((r) => <SelectItem key={r.value} value={r.value}>{r.label}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>Notes (optional)</Label>
              <Textarea value={notes} onChange={(e) => setNotes(e.target.value.slice(0, 500))} rows={2} placeholder="Batch #, cause, reference..." />
            </div>
            {qty && (
              <div className="rounded-md bg-muted p-3 text-sm">
                After: <b>{Number(product.stock_quantity) + (direction === "in" ? Number(qty) : -Number(qty))} {product.unit ?? ""}</b>
              </div>
            )}
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={submit} disabled={saving || !qty}>{saving ? "Saving..." : "Save Adjustment"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function ProductDialog({ product, defaultProject = "pcv", hasNoStock = false, hasLoose = false, onDone }: { product: Product | null; defaultProject?: Project; hasNoStock?: boolean; hasLoose?: boolean; onDone: () => void }) {
  const [noStock, setNoStock] = useState<boolean>(!!product?.no_stock);
  const [looseSale, setLooseSale] = useState<boolean>(!!product?.loose_sale);
  const [isService, setIsService] = useState<boolean>(!!product?.is_service);
  // Mini pack cost helper: what the bulk goods cost ÷ how many packs.
  const [packCost, setPackCost] = useState("");
  const [packCount, setPackCount] = useState("");
  const packUnit = Number(packCost) > 0 && Number(packCount) > 0 ? Number(packCost) / Number(packCount) : null;
  const historyQ = useQuery({
    queryKey: ["cost-history", product?.id],
    enabled: !!product?.id && hasNoStock,
    queryFn: async () => {
      const { data, error } = await (supabase as any).from("product_cost_history")
        .select("old_cost,new_cost,quantity,unit_cost,source,ref_no,created_at").eq("product_id", product!.id)
        .order("created_at", { ascending: false }).limit(10);
      return error ? [] : (data ?? []) as { old_cost: number | null; new_cost: number; quantity: number | null; unit_cost: number | null; source: string; ref_no: string | null; created_at: string }[];
    },
  });
  const qc = useQueryClient();
  const { available: hasCats, cats } = useProductCategories();
  const activeCats = cats.filter((c) => c.is_active || c.id === product?.category_id);
  // Business first (which shop sells it), then an optional category of that business.
  const [business, setBusiness] = useState<Project>(product ? asProject(product.project) : defaultProject);
  const [categoryId, setCategoryId] = useState<string>(product?.category_id ?? "");
  const pickedCat = cats.find((c) => c.id === categoryId && c.project === business);
  const businessCats = activeCats.filter((c) => c.project === business);
  const pickBusiness = (b: Project) => {
    setBusiness(b);
    if (categoryId && cats.find((c) => c.id === categoryId)?.project !== b) setCategoryId("");
  };
  const [form, setForm] = useState({
    name: product?.name ?? "",
    sku: product?.sku ?? "",
    barcode: product?.barcode ?? "",
    category: product?.category ?? "medicine",
    unit: product?.unit ?? "pcs",
    purchase_price: product?.purchase_price ?? 0,
    selling_price: product?.selling_price ?? 0,
    tax_percent: product?.tax_percent ?? 0,
    stock_quantity: product?.stock_quantity ?? 0,
    low_stock_threshold: product?.low_stock_threshold ?? 5,
    description: product?.description ?? "",
    is_active: product?.is_active ?? true,
    image_url: product?.image_url ?? null as string | null,
    is_prescribable: (product as any)?.is_prescribable ?? false,
    dose_form: inferDoseForm(product?.name) ?? (product as any)?.dose_form ?? "tablet",
    dose_unit: (product as any)?.dose_unit ?? "",
  });
  // B2B prices are saved separately so an older database without these columns still saves the product.
  const hasB2bCols = !product || "wholesale_price" in (product as any);
  const [wholesale, setWholesale] = useState<string>((product as any)?.wholesale_price != null ? String((product as any).wholesale_price) : "");
  const [minPrice, setMinPrice] = useState<string>((product as any)?.min_selling_price != null ? String((product as any).min_selling_price) : "");
  // Editing stock: saved through adjust_stock so it shows in Stock Adjustments.
  const openStock = Number(product?.stock_quantity ?? 0);
  const [stockText, setStockText] = useState<string>(String(openStock));
  const [stockReason, setStockReason] = useState<string>("correction");
  const [stockNote, setStockNote] = useState("");
  const newStock = stockText.trim() === "" ? NaN : Number(stockText);
  const stockChanged = !!product && Number.isFinite(newStock) && newStock !== openStock;

  const save = useMutation({
    mutationFn: async () => {
      if (product && !(Number.isFinite(newStock) && newStock >= 0)) throw new Error("Stock must be 0 or more");
      const { stock_quantity: _openingStock, ...rest } = form;
      const payload: any = {
        ...rest,
        // New product: opening stock. Edit: never write stock here — it may have
        // changed since this window opened (a sale); stock changes go through adjust_stock.
        ...(product ? {} : { stock_quantity: form.stock_quantity }),
        sku: form.sku?.trim() ? form.sku.trim() : null,
        barcode: form.barcode?.trim() ? form.barcode.trim() : null,
        dose_form: form.is_prescribable ? form.dose_form : null,
        dose_unit: form.is_prescribable && form.dose_unit.trim() ? form.dose_unit.trim() : null,
      };
      if (hasNoStock) payload.no_stock = noStock;
      if (hasLoose) payload.loose_sale = looseSale;
      payload.is_service = isService;
      if (hasCats) {
        // Every product needs a category of its own business (the server keeps them in step).
        if (!pickedCat) throw new Error("Choose a category");
        payload.project = business;
        payload.category_id = pickedCat?.id ?? null;
        if (pickedCat) payload.category = pickedCat.legacy_category;
      }
      const w = wholesale.trim() === "" ? null : Number(wholesale);
      const mn = minPrice.trim() === "" ? null : Number(minPrice);
      if (w != null && !(w >= 0)) throw new Error("Wholesale price must be 0 or more");
      if (mn != null && !(mn >= 0)) throw new Error("Minimum price must be 0 or more");
      if (mn != null && mn > Number(form.selling_price)) throw new Error("Minimum price cannot be more than the selling price");
      let id = product?.id ?? null;
      if (product) {
        const { error } = await supabase.from("products").update(payload).eq("id", product.id);
        if (error) throw error;
      } else {
        const { data, error } = await supabase.from("products").insert(payload).select("id").single();
        if (error) throw error;
        id = data.id;
      }
      if (product && stockChanged) {
        const { data: fresh, error: fe } = await supabase.from("products").select("stock_quantity").eq("id", product.id).single();
        if (fe) throw fe;
        const current = Number(fresh.stock_quantity);
        if (current !== openStock && !confirm(`Stock changed to ${current} while you were editing (a sale or purchase). Set it to ${newStock} anyway?`)) {
          throw new Error("Product details saved. Stock was not changed — check it and try again.");
        }
        if (current !== newStock) {
          const { error: ae } = await supabase.rpc("adjust_stock" as never, {
            _product_id: product.id,
            _quantity_change: newStock - current,
            _reason: stockReason,
            _notes: `Set to ${newStock} from Edit product${stockNote.trim() ? ` — ${stockNote.trim()}` : ""}`,
          } as never);
          if (ae) throw new Error(`Product details saved, but stock was not: ${ae.message}`);
        }
      }
      const changed = w !== ((product as any)?.wholesale_price ?? null) || mn !== ((product as any)?.min_selling_price ?? null);
      if (id && hasB2bCols && changed) {
        const { error } = await (supabase as any).from("products").update({ wholesale_price: w, min_selling_price: mn }).eq("id", id);
        if (error) throw new Error(`Product saved, but wholesale / minimum price was not: ${error.message}`);
      }
    },
    onSuccess: () => {
      toast.success(product ? (stockChanged ? `Product updated, stock set to ${newStock}` : "Product updated") : "Product created");
      qc.invalidateQueries({ queryKey: ["products"] });
      qc.invalidateQueries({ queryKey: ["pos-products"] });
      if (stockChanged) refreshAppData();
      onDone();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  return (
    <DialogContent className="max-w-2xl">
      <DialogHeader><DialogTitle>{product ? "Edit product" : "New product"}</DialogTitle></DialogHeader>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-2 sm:col-span-2">
          <Label>Name</Label>
          <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        </div>
        {hasCats && (
          <div className="space-y-2 sm:col-span-2">
            <Label>Business</Label>
            <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Business">
              {PROJECTS.map((pr) => {
                const on = business === pr.key;
                return (
                  <button
                    key={pr.key}
                    type="button"
                    role="radio"
                    aria-checked={on}
                    onClick={() => pickBusiness(pr.key)}
                    className={`flex items-center justify-center gap-2 rounded-md border px-3 py-2 text-sm font-medium transition-colors ${on ? "border-transparent text-white" : "text-muted-foreground hover:text-foreground"}`}
                    style={on ? { background: pr.tone } : undefined}
                  >
                    <span className="h-2 w-2 rounded-full" style={{ background: on ? "#fff" : pr.tone }} />
                    {pr.label}
                  </button>
                );
              })}
            </div>
          </div>
        )}
        <div className="space-y-2">
          <Label>Category <span className="text-destructive">*</span></Label>
          {hasCats ? (
            <Select value={pickedCat ? categoryId : ""} onValueChange={setCategoryId}>
              <SelectTrigger aria-label="Category" className={pickedCat ? "" : "text-muted-foreground"}><SelectValue placeholder="Choose a category" /></SelectTrigger>
              <SelectContent>
                {businessCats.map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}
              </SelectContent>
            </Select>
          ) : (
            <Select value={form.category} onValueChange={(v) => setForm({ ...form, category: v })}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>{CATEGORIES.map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}</SelectContent>
            </Select>
          )}
        </div>
        <div className="space-y-2">
          <Label>Unit</Label>
          <Input value={form.unit} onChange={(e) => setForm({ ...form, unit: e.target.value })} placeholder="pcs, box, kg" />
        </div>
        <div className="space-y-2 rounded-md border p-3 sm:col-span-2">
          <label className="flex items-center gap-2 text-sm font-medium">
            <input
              type="checkbox"
              className="h-4 w-4 accent-primary"
              checked={form.is_prescribable}
              onChange={(e) => setForm({ ...form, is_prescribable: e.target.checked })}
            />
            Prescribable medicine (shows in the doctor&apos;s medicine picker)
          </label>
          {form.is_prescribable && (
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-2">
                <Label>Dose form</Label>
                <Select value={form.dose_form} onValueChange={(v) => setForm({ ...form, dose_form: v })}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {DOSE_FORMS.map((d) => (
                      <SelectItem key={d} value={d} className="capitalize">{d}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label>Dose unit (optional)</Label>
                <Input
                  value={form.dose_unit}
                  onChange={(e) => setForm({ ...form, dose_unit: e.target.value })}
                  placeholder="tablet, ml, sachet"
                />
              </div>
            </div>
          )}
        </div>
        <div className="space-y-2">
          <Label>SKU</Label>
          <Input value={form.sku} onChange={(e) => setForm({ ...form, sku: e.target.value })} />
        </div>
        <div className="space-y-2">
          <Label>Barcode</Label>
          <div className="flex gap-2">
            <Input
              value={form.barcode}
              onChange={(e) => setForm({ ...form, barcode: e.target.value })}
              placeholder="Scan or type…"
            />
            <Button
              type="button"
              variant="outline"
              size="icon"
              title="Auto-generate"
              onClick={() => setForm({ ...form, barcode: generateBarcode() })}
            >
              <Wand2 className="h-4 w-4" />
            </Button>
            {product?.barcode && (
              <Button
                type="button"
                variant="outline"
                size="icon"
                title="Print label"
                onClick={() => printLabels(product, 1)}
              >
                <Printer className="h-4 w-4" />
              </Button>
            )}
          </div>
        </div>
        <label className={`flex items-start gap-2 rounded-md border p-3 text-sm sm:col-span-2 ${isService ? "border-sky-300 bg-sky-50/60 dark:bg-sky-950/10" : ""}`}>
          <input type="checkbox" className="mt-0.5 h-4 w-4 accent-primary" checked={isService} onChange={(e) => setIsService(e.target.checked)} />
          <span>
            <span className="font-medium">Service (no stock)</span>
            <span className="block text-xs text-muted-foreground">Doctor fee, x-ray, delivery charge … Billed at POS without stock and left out of stock lists and counts. Everything else can be billed only while it is in stock.</span>
          </span>
        </label>
        {hasLoose && !noStock && !isService && (
          <label className="flex items-start gap-2 rounded-md border p-3 text-sm sm:col-span-2">
            <input type="checkbox" className="mt-0.5 h-4 w-4 accent-primary" checked={looseSale} onChange={(e) => setLooseSale(e.target.checked)} />
            <span>
              <span className="font-medium">Sell loose — part quantity at POS</span>
              <span className="block text-xs text-muted-foreground">Bill 0.5, 1.5, 0.25 … of this product (e.g. 1 kg food sold by half kg). Stock goes down by the same part. Price stays per unit.</span>
            </span>
          </label>
        )}
        {hasNoStock && (
          <label className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50/50 p-3 text-sm sm:col-span-2 dark:bg-amber-950/10">
            <input type="checkbox" className="mt-0.5 h-4 w-4 accent-primary" checked={noStock} onChange={(e) => setNoStock(e.target.checked)} />
            <span>
              <span className="font-medium">Bulk / Mixed — purchase does not add stock</span>
              <span className="block text-xs text-muted-foreground">For big bags mixed into mini packs. Purchases record the amount only and it is hidden in POS. Set its stock to 0 once — purchases never add to it.</span>
            </span>
          </label>
        )}
        <div className="space-y-2">
          <Label>Purchase price</Label>
          <Input type="number" step="0.01" value={form.purchase_price} onChange={(e) => setForm({ ...form, purchase_price: Number(e.target.value) })} />
          {!noStock && (
            <details className="text-xs text-muted-foreground">
              <summary className="cursor-pointer select-none">Mini pack cost helper</summary>
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                <span>Cost of goods used ৳</span>
                <Input className="h-7 w-24" inputMode="decimal" value={packCost} onChange={(e) => setPackCost(e.target.value)} aria-label="Cost of goods used" />
                <span>÷ packs</span>
                <Input className="h-7 w-16" inputMode="decimal" value={packCount} onChange={(e) => setPackCount(e.target.value)} aria-label="Number of packs" />
                <span>= {packUnit != null ? <b className="text-foreground">৳{packUnit.toFixed(2)}</b> : "—"}</span>
                {packUnit != null && (
                  <Button type="button" size="sm" variant="outline" className="h-7" onClick={() => setForm({ ...form, purchase_price: Number(packUnit.toFixed(2)) })}>Use</Button>
                )}
              </div>
            </details>
          )}
          {(historyQ.data?.length ?? 0) > 0 && (
            <details className="text-xs text-muted-foreground">
              <summary className="cursor-pointer select-none">Cost history</summary>
              <ul className="mt-1 space-y-0.5">
                {historyQ.data!.map((h, i) => (
                  <li key={i} className="tabular-nums">
                    {h.created_at.slice(0, 10)} · {h.ref_no ?? h.source.replace(/_/g, " ")} · ৳{Number(h.old_cost ?? 0).toFixed(2)} → <b className="text-foreground">৳{Number(h.new_cost).toFixed(2)}</b>
                    {h.quantity != null && h.unit_cost != null && <> ({Number(h.quantity) > 0 ? "+" : ""}{Number(h.quantity)} @ ৳{Number(h.unit_cost).toFixed(2)})</>}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
        <div className="space-y-2">
          <Label>Selling price</Label>
          <Input type="number" step="0.01" value={form.selling_price} onChange={(e) => setForm({ ...form, selling_price: Number(e.target.value) })} />
        </div>
        {hasB2bCols && (
          <>
            <div className="space-y-2">
              <Label>Wholesale price (B2B)</Label>
              <Input type="number" step="0.01" value={wholesale} onChange={(e) => setWholesale(e.target.value)} placeholder="Same as selling price" />
            </div>
            <div className="space-y-2">
              <Label>Minimum selling price</Label>
              <Input type="number" step="0.01" value={minPrice} onChange={(e) => setMinPrice(e.target.value)} placeholder="No minimum" />
              <p className="text-[11px] text-muted-foreground">Below this, only an admin can sell.</p>
            </div>
          </>
        )}
        <div className="space-y-2">
          <Label>Tax %</Label>
          <Input type="number" step="0.01" value={form.tax_percent} onChange={(e) => setForm({ ...form, tax_percent: Number(e.target.value) })} />
        </div>
        <div className="space-y-2">
          <Label>Low stock threshold</Label>
          <Input type="number" value={form.low_stock_threshold} onChange={(e) => setForm({ ...form, low_stock_threshold: Number(e.target.value) })} />
        </div>
        {!product ? (
          <div className="space-y-2 sm:col-span-2">
            <Label>Opening stock</Label>
            <Input type="number" value={form.stock_quantity} onChange={(e) => setForm({ ...form, stock_quantity: Number(e.target.value) })} />
          </div>
        ) : (
          <div className="space-y-3 rounded-md border p-3 sm:col-span-2">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-2">
                <Label>Stock ({form.unit || "pcs"})</Label>
                <Input type="number" min={0} step="any" inputMode="decimal" value={stockText} onChange={(e) => setStockText(e.target.value)} />
                <p className="text-[11px] text-muted-foreground">
                  Now {openStock}.{" "}
                  {stockChanged
                    ? <b className={newStock > openStock ? "text-emerald-600" : "text-destructive"}>{newStock > openStock ? "+" : ""}{Number((newStock - openStock).toFixed(2))} will be recorded in Stock Adjustments.</b>
                    : "Change it to set the counted stock."}
                </p>
              </div>
              {stockChanged && (
                <div className="space-y-2">
                  <Label>Reason</Label>
                  <Select value={stockReason} onValueChange={setStockReason}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="correction">Manual correction</SelectItem>
                      {hasNoStock && <SelectItem value="repack">Mini packs made (repack)</SelectItem>}
                      <SelectItem value="found">Found / extra</SelectItem>
                      <SelectItem value="damage">Damaged / broken</SelectItem>
                      <SelectItem value="loss">Lost / missing</SelectItem>
                      <SelectItem value="expired">Expired</SelectItem>
                      <SelectItem value="other">Other</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              )}
            </div>
            {stockChanged && (
              <Input value={stockNote} onChange={(e) => setStockNote(e.target.value)} placeholder="Note (optional), e.g. counted on shelf" maxLength={300} />
            )}
          </div>
        )}
        <div className="space-y-2 sm:col-span-2">
          <Label>Product image</Label>
          <ProductImageUpload
            value={form.image_url}
            onChange={(path) => setForm({ ...form, image_url: path })}
          />
        </div>
        <div className="space-y-2 sm:col-span-2">
          <Label>Description</Label>
          <Textarea rows={2} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
        </div>
      </div>
      <DialogFooter>
        <Button onClick={() => save.mutate()} disabled={save.isPending || !form.name}>
          {save.isPending ? "Saving..." : "Save"}
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}

/* -------------------- Suppliers -------------------- */

type Supplier = { id: string; name: string; contact_name: string | null; phone: string | null; email: string | null; address: string | null; balance_due: number; business?: string | null };

function SuppliersTab() {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ name: "", contact_name: "", phone: "", email: "", address: "" });
  const [ledgerFor, setLedgerFor] = useState<string | null>(null);
  const [supBiz, setSupBiz] = useState<Biz>("pcv");
  const [supTab, setSupTab] = useState<"all" | Project>("all");

  const { data: suppliers = [] } = useQuery({
    // unique cache key: the same key held a different column set on another page
    queryKey: ["suppliers", "full"],
    queryFn: async () => {
      const { data, error } = await supabase.from("suppliers").select("*").order("name");
      if (error) throw error;
      return data as Supplier[];
    },
  });

  const create = useMutation({
    mutationFn: async () => {
      let { error } = await (supabase as any).from("suppliers").insert(hasSupBiz ? { ...form, business: supBiz } : form);
      if (error && /business/.test(error.message ?? "")) ({ error } = await supabase.from("suppliers").insert(form));
      if (error) throw error;
    },
    onSuccess: () => {
      toast.success("Supplier added");
      qc.invalidateQueries({ queryKey: ["suppliers"] });
      setForm({ name: "", contact_name: "", phone: "", email: "", address: "" });
      setOpen(false);
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const hasSupBiz = suppliers.length > 0 && "business" in suppliers[0];
  const shownSuppliers = supTab === "all" ? suppliers : suppliers.filter((s) => bizMatches(s.business, supTab));
  const setSupplierBiz = async (s: Supplier, b: Biz) => {
    const { error } = await (supabase as any).from("suppliers").update({ business: b }).eq("id", s.id);
    if (error) { toast.error(error.message); return; }
    toast.success(`${s.name}: ${bizLabel(b)}`);
    qc.invalidateQueries({ queryKey: ["suppliers"] });
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {hasSupBiz ? (
          <div className="inline-flex rounded-md border p-0.5" role="tablist" aria-label="Business">
            {([["all", "All"], ...PROJECTS.map((p) => [p.key, p.label])] as ["all" | Project, string][]).map(([k, l]) => (
              <button key={k} type="button" role="tab" aria-selected={supTab === k} onClick={() => setSupTab(k)}
                className={`rounded px-3 py-1 text-sm ${supTab === k ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"}`}>{l}</button>
            ))}
          </div>
        ) : <span />}
        <Dialog open={open} onOpenChange={(v) => { setOpen(v); if (v) setSupBiz(supTab === "all" ? "pcv" : supTab); }}>
          <DialogTrigger asChild><Button><Truck className="h-4 w-4" /> New supplier</Button></DialogTrigger>
          <DialogContent>
            <DialogHeader><DialogTitle>New supplier</DialogTitle></DialogHeader>
            <div className="space-y-3">
              <div className="space-y-2"><Label>Name</Label><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></div>
              {hasSupBiz && (
                <div className="space-y-2">
                  <Label>Business</Label>
                  <BusinessPicker<Biz> value={supBiz} onChange={setSupBiz} extra={{ value: "both", label: "Both" }} />
                </div>
              )}
              <div className="space-y-2"><Label>Contact person</Label><Input value={form.contact_name} onChange={(e) => setForm({ ...form, contact_name: e.target.value })} /></div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-2"><Label>Phone</Label><Input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} /></div>
                <div className="space-y-2"><Label>Email</Label><Input value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></div>
              </div>
              <div className="space-y-2"><Label>Address</Label><Textarea rows={2} value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} /></div>
            </div>
            <DialogFooter><Button onClick={() => create.mutate()} disabled={!form.name || create.isPending}>Save</Button></DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
      <Card><CardContent className="p-0">
        <Table>
          <TableHeader><TableRow>
            <TableHead>Name</TableHead>{hasSupBiz && <TableHead>Business</TableHead>}<TableHead>Contact</TableHead><TableHead>Phone</TableHead><TableHead>Email</TableHead><TableHead className="text-right">Balance</TableHead><TableHead />
          </TableRow></TableHeader>
          <TableBody>
            {shownSuppliers.length === 0 && <TableRow><TableCell colSpan={7} className="text-center py-6 text-muted-foreground">No suppliers yet.</TableCell></TableRow>}
            {shownSuppliers.map((s) => (
              <TableRow key={s.id} className="cursor-pointer" onClick={() => setLedgerFor(s.id)}>
                <TableCell className="font-medium">{s.name}</TableCell>
                {hasSupBiz && (
                  <TableCell onClick={(e) => e.stopPropagation()}>
                    <Select value={asBiz(s.business)} onValueChange={(v) => void setSupplierBiz(s, v as Biz)}>
                      <SelectTrigger className="h-8 w-32" aria-label={`Business of ${s.name}`}><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {PROJECTS.map((p) => <SelectItem key={p.key} value={p.key}>{p.label}</SelectItem>)}
                        <SelectItem value="both">Both</SelectItem>
                      </SelectContent>
                    </Select>
                  </TableCell>
                )}
                <TableCell>{s.contact_name ?? "—"}</TableCell>
                <TableCell>{s.phone ?? "—"}</TableCell>
                <TableCell>{s.email ?? "—"}</TableCell>
                <TableCell className="text-right">৳ {Number(s.balance_due).toFixed(2)}</TableCell>
                <TableCell className="text-right">
                  <Button size="sm" variant="outline" className="h-7" onClick={(e) => { e.stopPropagation(); setLedgerFor(s.id); }}>Ledger</Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent></Card>
      <SupplierLedgerDialog key={ledgerFor ?? "none"} open={!!ledgerFor} onOpenChange={(v) => !v && setLedgerFor(null)} suppliers={suppliers} supplierId={ledgerFor} />
    </div>
  );
}

/* -------------------- Purchases -------------------- */

type StockBatch = { id: string; product_id: string; supplier_id: string | null; batch_no: string | null; quantity: number; purchase_price: number; expiry_date: string | null; received_at: string };

function PurchasesTab() {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ product_id: "", supplier_id: "", batch_no: "", quantity: 0, purchase_price: 0, new_selling_price: "" as string, expiry_date: "", notes: "" });
  // Idempotency key — stable across retries of the same submit attempt.
  // Reset on successful save or when the dialog is reopened with a fresh form.
  const requestIdRef = useRef<string | null>(null);

  const { data: products = [] } = useQuery({
    queryKey: ["products", "select"],
    queryFn: () => fetchAll<{ id: string; name: string }>(() => supabase.from("products").select("id,name").eq("is_active", true).order("name").order("id")),
  });
  const { data: suppliers = [] } = useQuery({
    queryKey: ["suppliers", "select"],
    queryFn: async () => (await supabase.from("suppliers").select("id,name").order("name")).data ?? [],
  });
  const { data: batches = [] } = useQuery({
    queryKey: ["batches"],
    queryFn: async () => {
      const { data, error } = await supabase.from("stock_batches")
        .select("*, product:products(name), supplier:suppliers(name)")
        .order("received_at", { ascending: false })
        .limit(50);
      if (error) throw error;
      return data as (StockBatch & { product: { name: string }; supplier: { name: string } | null })[];
    },
  });

  const record = useMutation({
    mutationFn: async () => {
      if (!requestIdRef.current) {
        requestIdRef.current =
          (globalThis.crypto as any)?.randomUUID?.() ??
          `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      }
      const { data: rpcData, error } = await (supabase.rpc as any)("record_purchase", {
        _product_id: form.product_id,
        _supplier_id: form.supplier_id || null,
        _batch_no: form.batch_no || null,
        _quantity: form.quantity,
        _purchase_price: form.purchase_price,
        _expiry_date: form.expiry_date || null,
        _notes: form.notes || null,
        _client_request_id: requestIdRef.current,
      });
      if (error) throw error;
      const duplicate = !!(rpcData as any)?.duplicate;

      const newSell = form.new_selling_price.trim() === "" ? null : Number(form.new_selling_price);
      const priceChanged = newSell !== null && !Number.isNaN(newSell) && newSell > 0 && !duplicate;
      if (priceChanged) {
        const { error: upErr } = await supabase.from("products").update({ selling_price: newSell }).eq("id", form.product_id);
        if (upErr) throw upErr;
      }
      return { priceChanged, newSell, duplicate };
    },
    onMutate: async () => {
      const newSell = form.new_selling_price.trim() === "" ? null : Number(form.new_selling_price);
      const priceChanged = newSell !== null && !Number.isNaN(newSell) && newSell > 0;
      const qty = Number(form.quantity) || 0;

      await Promise.all([
        qc.cancelQueries({ queryKey: ["products"] }),
        qc.cancelQueries({ queryKey: ["batches"] }),
      ]);
      const snapshots = [
        ...qc.getQueriesData({ queryKey: ["products"] }),
        ...qc.getQueriesData({ queryKey: ["batches"] }),
      ];

      // Optimistically bump product stock (+ optional selling price)
      qc.setQueriesData({ queryKey: ["products"] }, (old: any) => {
        if (!Array.isArray(old)) return old;
        return old.map((p: any) => {
          if (p?.id !== form.product_id) return p;
          const next = { ...p };
          if (typeof p.stock_quantity === "number") next.stock_quantity = p.stock_quantity + qty;
          if (priceChanged) next.selling_price = newSell;
          return next;
        });
      });

      // Optimistically prepend a temporary batch row
      const productName = (qc.getQueryData<any[]>(["products", "select"]) ?? qc.getQueryData<any[]>(["products"]))
        ?.find((p: any) => p?.id === form.product_id)?.name ?? "…";
      const supplierName = qc.getQueryData<any[]>(["suppliers", "select"])
        ?.find((s: any) => s?.id === form.supplier_id)?.name ?? null;
      const tempBatch = {
        id: `optimistic-${Date.now()}`,
        product_id: form.product_id,
        supplier_id: form.supplier_id || null,
        batch_no: form.batch_no || null,
        quantity: qty,
        purchase_price: Number(form.purchase_price) || 0,
        expiry_date: form.expiry_date || null,
        received_at: new Date().toISOString(),
        product: { name: productName },
        supplier: supplierName ? { name: supplierName } : null,
        __optimistic: true,
      };
      qc.setQueriesData({ queryKey: ["batches"] }, (old: any) => {
        if (!Array.isArray(old)) return old;
        return [tempBatch, ...old];
      });

      return {
        snapshots,
        priceChanged,
        expected: {
          product_id: form.product_id,
          batch_qty: qty,
          stock_after: (() => {
            const list = qc.getQueryData<any[]>(["products"]);
            const p = Array.isArray(list) ? list.find((x: any) => x?.id === form.product_id) : null;
            // list has already been optimistically updated → subtract qty to get pre-value, then add for expected
            return p && typeof p.stock_quantity === "number" ? p.stock_quantity : null;
          })(),
          selling_price: priceChanged ? newSell : null,
        },
      };
    },
    onError: (e: Error, _vars, ctx) => {
      if (ctx?.snapshots) for (const [key, data] of ctx.snapshots) qc.setQueryData(key, data);
      toast.error(e.message);
    },
    onSuccess: (result, _vars, ctx) => {
      if (result.duplicate) {
        // Roll back the optimistic stock/batch bump — server did not apply a new purchase.
        if (ctx?.snapshots) for (const [key, data] of ctx.snapshots) qc.setQueryData(key, data);
        toast.info("Duplicate request detected — purchase was already saved. No changes applied.");
      } else {
        toast.success(
          result.priceChanged
            ? `Purchase saved. Selling price updated to ৳ ${Number(result.newSell).toFixed(2)}`
            : "Purchase saved. Selling price unchanged."
        );
      }
      setForm({ product_id: "", supplier_id: "", batch_no: "", quantity: 0, purchase_price: 0, new_selling_price: "", expiry_date: "", notes: "" });
      requestIdRef.current = null; // fresh key for the next purchase
      setOpen(false);
    },
    onSettled: async (_data, error, _vars, ctx) => {
      const results = await Promise.allSettled([
        qc.invalidateQueries({ queryKey: ["batches"], refetchType: "all" }),
        qc.invalidateQueries({ queryKey: ["products"], refetchType: "all" }),
      ]);
      const refetchFailed = results.some((r) => r.status === "rejected");
      if (!error && refetchFailed && ctx?.snapshots?.length) {
        for (const [key, data] of ctx.snapshots) qc.setQueryData(key, data);
        toast.error("Refresh failed — rolled back stock preview. Please reload.");
        return;
      }
      if (error || !ctx?.expected) return;

      // Reconcile: refetch already replaced cache with server data. Compare and notify on mismatch.
      const exp = ctx.expected;
      const products = qc.getQueryData<any[]>(["products"]);
      const serverProduct = Array.isArray(products) ? products.find((p: any) => p?.id === exp.product_id) : null;
      const batches = qc.getQueryData<any[]>(["batches"]);
      const serverBatch = Array.isArray(batches)
        ? batches.find((b: any) => !b?.__optimistic && b?.product_id === exp.product_id)
        : null;

      const mismatches: string[] = [];
      if (serverProduct && exp.stock_after != null && Number(serverProduct.stock_quantity) !== Number(exp.stock_after)) {
        mismatches.push(`stock ${exp.stock_after} → ${serverProduct.stock_quantity}`);
      }
      if (serverBatch && Number(serverBatch.quantity) !== Number(exp.batch_qty)) {
        mismatches.push(`batch qty ${exp.batch_qty} → ${serverBatch.quantity}`);
      }
      if (
        serverProduct &&
        exp.selling_price != null &&
        Number(serverProduct.selling_price) !== Number(exp.selling_price)
      ) {
        mismatches.push(`price ${exp.selling_price} → ${serverProduct.selling_price}`);
      }
      if (mismatches.length) {
        toast.info(`Reconciled with server: ${mismatches.join(", ")}`);
      }
    },


  });


  return (
    <div className="space-y-4">
      <div className="flex justify-end gap-2">
        <BulkPurchaseDialog products={products as any[]} suppliers={suppliers as any[]} onDone={() => {
          qc.invalidateQueries({ queryKey: ["batches"] });
          qc.invalidateQueries({ queryKey: ["products"] });
      qc.invalidateQueries({ queryKey: ["pos-products"] });
        }} />
        <Dialog open={open} onOpenChange={(v) => { setOpen(v); if (!v) requestIdRef.current = null; }}>
          <DialogTrigger asChild><Button><PackagePlus className="h-4 w-4" /> Record purchase</Button></DialogTrigger>
          <DialogContent>
            <DialogHeader><DialogTitle>Record stock purchase</DialogTitle></DialogHeader>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-2 sm:col-span-2">
                <Label>Product</Label>
                <Select value={form.product_id} onValueChange={(v) => setForm({ ...form, product_id: v })}>
                  <SelectTrigger><SelectValue placeholder="Choose product" /></SelectTrigger>
                  <SelectContent>{products.map((p: any) => <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className="space-y-2 sm:col-span-2">
                <Label>Supplier</Label>
                <Select value={form.supplier_id} onValueChange={(v) => setForm({ ...form, supplier_id: v })}>
                  <SelectTrigger><SelectValue placeholder="Choose supplier (optional)" /></SelectTrigger>
                  <SelectContent>{suppliers.map((s: any) => <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              <div className="space-y-2"><Label>Batch #</Label><Input value={form.batch_no} onChange={(e) => setForm({ ...form, batch_no: e.target.value })} /></div>
              <div className="space-y-2"><Label>Expiry</Label><Input type="date" value={form.expiry_date} onChange={(e) => setForm({ ...form, expiry_date: e.target.value })} /></div>
              <div className="space-y-2"><Label>Quantity</Label><Input type="number" value={form.quantity} onChange={(e) => setForm({ ...form, quantity: Number(e.target.value) })} /></div>
              <div className="space-y-2"><Label>Purchase price</Label><Input type="number" step="0.01" value={form.purchase_price} onChange={(e) => setForm({ ...form, purchase_price: Number(e.target.value) })} /></div>
              <div className="space-y-2 sm:col-span-2"><Label>New selling price <span className="text-xs text-muted-foreground">(optional — updates product price)</span></Label><Input type="number" step="0.01" placeholder="Leave blank to keep current" value={form.new_selling_price} onChange={(e) => setForm({ ...form, new_selling_price: e.target.value })} /></div>
              <div className="space-y-2 sm:col-span-2"><Label>Notes</Label><Textarea rows={2} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></div>
            </div>
            <DialogFooter><Button onClick={() => record.mutate()} disabled={!form.product_id || !form.quantity || record.isPending}>Save</Button></DialogFooter>
          </DialogContent>
        </Dialog>
      </div>

      <Card><CardContent className="p-0">
        <Table>
          <TableHeader><TableRow>
            <TableHead>Date</TableHead><TableHead>Product</TableHead><TableHead>Supplier</TableHead><TableHead>Batch</TableHead><TableHead>Expiry</TableHead><TableHead className="text-right">Qty</TableHead><TableHead className="text-right">Cost</TableHead>
          </TableRow></TableHeader>
          <TableBody>
            {batches.length === 0 && <TableRow><TableCell colSpan={7} className="text-center py-6 text-muted-foreground">No purchases recorded.</TableCell></TableRow>}
            {batches.map((b) => (
              <TableRow key={b.id}>
                <TableCell className="text-xs text-muted-foreground">{new Date(b.received_at).toLocaleDateString()}</TableCell>
                <TableCell className="font-medium">{b.product?.name}</TableCell>
                <TableCell>{b.supplier?.name ?? "—"}</TableCell>
                <TableCell>{b.batch_no ?? "—"}</TableCell>
                <TableCell>{b.expiry_date ?? "—"}</TableCell>
                <TableCell className="text-right">{Number(b.quantity)}</TableCell>
                <TableCell className="text-right">৳ {Number(b.purchase_price).toFixed(2)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent></Card>
    </div>
  );
}

/* -------------------- Bulk Purchase -------------------- */

type BulkRow = {
  product_id: string;
  quantity: string;
  purchase_price: string;
  new_selling_price: string;
  batch_no: string;
  expiry_date: string;
};

const emptyRow = (): BulkRow => ({ product_id: "", quantity: "", purchase_price: "", new_selling_price: "", batch_no: "", expiry_date: "" });

function BulkPurchaseDialog({ products, suppliers, onDone }: { products: any[]; suppliers: any[]; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [supplierId, setSupplierId] = useState("");
  const [notes, setNotes] = useState("");
  const [rows, setRows] = useState<BulkRow[]>([emptyRow(), emptyRow(), emptyRow()]);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);

  const reset = () => {
    setSupplierId(""); setNotes(""); setRows([emptyRow(), emptyRow(), emptyRow()]); setProgress(null);
  };

  const updateRow = (i: number, patch: Partial<BulkRow>) => {
    setRows((rs) => rs.map((r, idx) => idx === i ? { ...r, ...patch } : r));
  };

  const validRows = rows.filter(r => r.product_id && Number(r.quantity) > 0 && Number(r.purchase_price) >= 0);
  const grandTotal = validRows.reduce((s, r) => s + Number(r.quantity) * Number(r.purchase_price), 0);

  const submitting = useRef(false);
  const submit = async () => {
    if (submitting.current) return; // double tap would record the purchase twice
    if (validRows.length === 0) { toast.error("Add at least one valid row (product, qty, price)."); return; }
    submitting.current = true;
    setProgress({ done: 0, total: validRows.length });
    const errors: string[] = [];
    const saved = new Set<BulkRow>();
    let ok = 0;
    for (let i = 0; i < validRows.length; i++) {
      const r = validRows[i];
      const reqId = (globalThis.crypto as any)?.randomUUID?.() ?? `${Date.now()}-${i}-${Math.random().toString(36).slice(2)}`;
      try {
        const { error } = await (supabase.rpc as any)("record_purchase", {
          _product_id: r.product_id,
          _supplier_id: supplierId || null,
          _batch_no: r.batch_no || null,
          _quantity: Number(r.quantity),
          _purchase_price: Number(r.purchase_price),
          _expiry_date: r.expiry_date || null,
          _notes: notes || null,
          _client_request_id: reqId,
        });
        if (error) throw error;
        const newSell = r.new_selling_price.trim() === "" ? null : Number(r.new_selling_price);
        if (newSell !== null && !Number.isNaN(newSell) && newSell > 0) {
          await supabase.from("products").update({ selling_price: newSell }).eq("id", r.product_id);
        }
        saved.add(r);
        ok++;
      } catch (e: any) {
        const name = products.find(p => p.id === r.product_id)?.name ?? r.product_id;
        errors.push(`${name}: ${e?.message ?? "failed"}`);
      }
      setProgress({ done: i + 1, total: validRows.length });
    }
    if (ok > 0) toast.success(`Saved ${ok} of ${validRows.length} purchases`);
    if (errors.length) toast.error(errors.slice(0, 3).join(" • "));
    onDone();
    refreshAppData();
    submitting.current = false;
    if (errors.length === 0) { reset(); setOpen(false); }
    else {
      // Keep only the failed rows: retrying used to re-submit the rows that
      // had already been saved, doubling their stock and purchase cost.
      setRows((rs) => {
        const left = rs.filter((r) => !saved.has(r));
        return left.length ? left : [emptyRow()];
      });
      setProgress(null);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => { setOpen(v); if (!v) reset(); }}>
      <DialogTrigger asChild><Button variant="outline"><PackagePlus className="h-4 w-4" /> Bulk purchase</Button></DialogTrigger>
      <DialogContent className="max-w-5xl">
        <DialogHeader><DialogTitle>Bulk stock purchase</DialogTitle></DialogHeader>
        <div className="grid gap-3 sm:grid-cols-2 mb-3">
          <div className="space-y-2">
            <Label>Supplier (applies to all rows)</Label>
            <Select value={supplierId} onValueChange={setSupplierId}>
              <SelectTrigger><SelectValue placeholder="Choose supplier (optional)" /></SelectTrigger>
              <SelectContent>{suppliers.map((s: any) => <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            <Label>Notes (applies to all)</Label>
            <Input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Optional" />
          </div>
        </div>

        <div className="border rounded-md max-h-[50vh] overflow-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="min-w-[200px]">Product</TableHead>
                <TableHead className="w-24">Qty</TableHead>
                <TableHead className="w-28">Cost ৳</TableHead>
                <TableHead className="w-28">New Sell ৳</TableHead>
                <TableHead className="w-32">Batch #</TableHead>
                <TableHead className="w-36">Expiry</TableHead>
                <TableHead className="w-24 text-right">Line ৳</TableHead>
                <TableHead className="w-10"></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r, i) => {
                const line = (Number(r.quantity) || 0) * (Number(r.purchase_price) || 0);
                return (
                  <TableRow key={i}>
                    <TableCell>
                      <Select value={r.product_id} onValueChange={(v) => updateRow(i, { product_id: v })}>
                        <SelectTrigger><SelectValue placeholder="Choose product" /></SelectTrigger>
                        <SelectContent>{products.map((p: any) => <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}</SelectContent>
                      </Select>
                    </TableCell>
                    <TableCell><Input type="number" value={r.quantity} onChange={(e) => updateRow(i, { quantity: e.target.value })} /></TableCell>
                    <TableCell><Input type="number" step="0.01" value={r.purchase_price} onChange={(e) => updateRow(i, { purchase_price: e.target.value })} /></TableCell>
                    <TableCell><Input type="number" step="0.01" placeholder="—" value={r.new_selling_price} onChange={(e) => updateRow(i, { new_selling_price: e.target.value })} /></TableCell>
                    <TableCell><Input value={r.batch_no} onChange={(e) => updateRow(i, { batch_no: e.target.value })} /></TableCell>
                    <TableCell><Input type="date" value={r.expiry_date} onChange={(e) => updateRow(i, { expiry_date: e.target.value })} /></TableCell>
                    <TableCell className="text-right text-sm">{line.toFixed(2)}</TableCell>
                    <TableCell>
                      <Button variant="ghost" size="sm" onClick={() => setRows((rs) => rs.filter((_, idx) => idx !== i))}>✕</Button>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>

        <div className="flex items-center justify-between mt-3">
          <Button variant="outline" size="sm" onClick={() => setRows((rs) => [...rs, emptyRow()])}>
            <Plus className="h-4 w-4" /> Add row
          </Button>
          <div className="text-sm">
            <span className="text-muted-foreground">Valid rows: </span><b>{validRows.length}</b>
            <span className="ml-4 text-muted-foreground">Grand total: </span><b>৳ {grandTotal.toFixed(2)}</b>
          </div>
        </div>

        {progress && (
          <div className="text-sm text-muted-foreground mt-2">Saving {progress.done} / {progress.total}...</div>
        )}

        <DialogFooter>
          <Button onClick={submit} disabled={validRows.length === 0 || !!progress}>
            {progress ? `Saving ${progress.done}/${progress.total}...` : `Save ${validRows.length} purchase${validRows.length === 1 ? "" : "s"}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}


/* -------------------- Categories (per project) -------------------- */

function ManageCategoriesDialog({ open, onOpenChange, products, defaultProject }: { open: boolean; onOpenChange: (v: boolean) => void; products: Product[]; defaultProject: Project }) {
  const qc = useQueryClient();
  const { cats } = useProductCategories();
  const [name, setName] = useState("");
  const [project, setProject] = useState<Project>(defaultProject);
  const [kind, setKind] = useState<string>("medicine");
  useEffect(() => { if (open) setProject(defaultProject); }, [open, defaultProject]);
  const [busy, setBusy] = useState(false);
  const [names, setNames] = useState<Record<string, string>>({});
  const used = (id: string) => products.filter((p) => p.category_id === id).length;

  const done = (msg: string) => {
    toast.success(msg);
    qc.invalidateQueries({ queryKey: ["product-categories"] });
    qc.invalidateQueries({ queryKey: ["products"] });
    qc.invalidateQueries({ queryKey: ["pos-products"] });
  };
  const run = async (fn: () => Promise<{ error: { message: string } | null }>, msg: string) => {
    setBusy(true);
    try {
      const { error } = await fn();
      if (error) throw new Error(/duplicate|unique/i.test(error.message) ? "That category already exists in this project" : error.message);
      done(msg);
      return true;
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not save");
      return false;
    } finally {
      setBusy(false);
    }
  };
  const db = () => (supabase as any).from("product_categories");

  const add = async () => {
    const n = name.trim();
    if (!n) { toast.error("Enter a category name"); return; }
    const sort = Math.max(0, ...cats.filter((c) => c.project === project).map((c) => c.sort)) + 1;
    if (await run(() => db().insert({ name: n, project, legacy_category: kind, sort }), `Category "${n}" added to ${projectLabel(project)}`)) setName("");
  };
  const rename = (c: ProductCategory) => {
    const n = (names[c.id] ?? c.name).trim();
    if (!n || n === c.name) return;
    void run(() => db().update({ name: n }).eq("id", c.id), "Category renamed");
  };
  const move = (c: ProductCategory, to: Project) => {
    const count = used(c.id);
    if (count > 0 && !confirm(`Move "${c.name}" and its ${count} products to ${projectLabel(to)}?`)) return;
    void run(() => db().update({ project: to }).eq("id", c.id), `"${c.name}" moved to ${projectLabel(to)}`);
  };
  const remove = (c: ProductCategory) => {
    const count = used(c.id);
    if (count > 0) {
      // Products keep their project; hide the category instead of leaving them without one.
      void run(() => db().update({ is_active: !c.is_active }).eq("id", c.id), c.is_active ? `"${c.name}" hidden` : `"${c.name}" shown again`);
      return;
    }
    if (!confirm(`Delete category "${c.name}"?`)) return;
    void run(() => db().delete().eq("id", c.id), "Category deleted");
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader><DialogTitle>Categories</DialogTitle></DialogHeader>
        <p className="text-sm text-muted-foreground -mt-2">
          A product's category decides its project. Sasthya Seba products are sold on Sasthya Seba bills (SS-… invoices).
        </p>
        <div className="grid gap-2 sm:grid-cols-[1fr_auto_auto_auto] items-end rounded-md border p-3">
          <div className="space-y-1">
            <Label htmlFor="cat-name">New category</Label>
            <Input id="cat-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Tablet" onKeyDown={(e) => { if (e.key === "Enter") void add(); }} />
          </div>
          <div className="space-y-1">
            <Label>Project</Label>
            <Select value={project} onValueChange={(v) => setProject(v as Project)}>
              <SelectTrigger className="w-40" aria-label="Project"><SelectValue /></SelectTrigger>
              <SelectContent>{PROJECTS.map((p) => <SelectItem key={p.key} value={p.key}>{p.label}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <Label>Type</Label>
            <Select value={kind} onValueChange={setKind}>
              <SelectTrigger className="w-32" aria-label="Type"><SelectValue /></SelectTrigger>
              <SelectContent>{LEGACY_CATEGORIES.map((c) => <SelectItem key={c} value={c}>{LEGACY_LABEL[c]}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <Button onClick={() => void add()} disabled={busy}><Plus className="h-4 w-4" /> Add</Button>
        </div>
        <div className="grid gap-4 sm:grid-cols-2 max-h-[55vh] overflow-y-auto">
          {PROJECTS.map((pr) => (
            <div key={pr.key} className="space-y-2">
              <div className="flex items-center gap-2 font-medium">
                <span className="h-2.5 w-2.5 rounded-full" style={{ background: pr.tone }} />
                {pr.label}
              </div>
              {cats.filter((c) => c.project === pr.key).map((c) => (
                <div key={c.id} className={`flex items-center gap-1 ${c.is_active ? "" : "opacity-50"}`}>
                  <Input
                    className="h-8"
                    aria-label={`Category name ${c.name}`}
                    value={names[c.id] ?? c.name}
                    onChange={(e) => setNames({ ...names, [c.id]: e.target.value })}
                    onBlur={() => rename(c)}
                    onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
                  />
                  <span className="w-8 text-right text-xs text-muted-foreground" title="Products">{used(c.id)}</span>
                  <Button variant="ghost" size="sm" className="h-8 px-2 text-xs" disabled={busy}
                    title={`Move to ${projectLabel(pr.key === "pcv" ? "ss" : "pcv")}`}
                    onClick={() => move(c, pr.key === "pcv" ? "ss" : "pcv")}>
                    → {pr.key === "pcv" ? "SS" : "PCV"}
                  </Button>
                  <Button variant="ghost" size="icon" className="h-8 w-8" disabled={busy}
                    title={used(c.id) > 0 ? (c.is_active ? "Hide (has products)" : "Show again") : "Delete"}
                    onClick={() => remove(c)}>
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              ))}
            </div>
          ))}
        </div>
        <DialogFooter><Button variant="outline" onClick={() => onOpenChange(false)}>Done</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
