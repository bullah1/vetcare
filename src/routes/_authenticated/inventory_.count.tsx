import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, CheckCircle2, ClipboardList, FileBarChart, Pencil, Search, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/lib/auth-context";
import { fetchAll } from "@/lib/fetch-all";
import { asProject, PROJECTS, type Project } from "@/lib/projects";
import { useProductCategories } from "@/lib/product-categories";
import { refreshAppData } from "@/lib/refresh-data";
import {
  COUNT_NOTE, defaultCountMonth, loadCountSession, monthLabel, saveCountSession, type CountEntry,
} from "@/lib/stock-count";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog } from "@/components/ui/dialog";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { ProductDialog, type Product as FullProduct } from "./inventory";

export const Route = createFileRoute("/_authenticated/inventory_/count")({
  head: () => ({ meta: [{ title: "Stock Count — Pet Care Vet ERP" }] }),
  component: StockCountPage,
});

type P = {
  id: string; name: string; sku: string | null; unit: string | null; stock_quantity: number;
  project: string | null; category_id: string | null; is_active: boolean;
};

const fmt = (v: number) => Number(v).toLocaleString("en-US", { maximumFractionDigits: 3 });
const draftKey = (month: string) => `stock-count-draft:${month}`;
function readDraft(month: string): Record<string, string> {
  try { return JSON.parse(localStorage.getItem(draftKey(month)) ?? "{}"); } catch { return {}; }
}
function writeDraft(month: string, v: Record<string, string>) {
  try { localStorage.setItem(draftKey(month), JSON.stringify(v)); } catch { /* storage off */ }
}

/** Monthly physical count, one category at a time. */
function StockCountPage() {
  const qc = useQueryClient();
  const { user, hasRole } = useAuth();
  const isAdmin = hasRole("admin");
  const { cats } = useProductCategories();
  const [month, setMonth] = useState(defaultCountMonth());
  const [monthly, setMonthly] = useState(true);
  const [biz, setBiz] = useState<Project>("pcv");
  const [catId, setCatId] = useState<string>("");
  const [q, setQ] = useState("");
  const [values, setValues] = useState<Record<string, string>>(() => readDraft(defaultCountMonth()));
  const [saving, setSaving] = useState(false);
  // Row tools (admin): rename in place, full edit, delete with a confirm.
  const [renameId, setRenameId] = useState<string | null>(null);
  const [renameText, setRenameText] = useState("");
  const [busyRename, setBusyRename] = useState(false);
  const [deleting, setDeleting] = useState<P | null>(null);
  const [busyDelete, setBusyDelete] = useState(false);
  const [full, setFull] = useState<FullProduct | null>(null);
  const inputs = useRef<(HTMLInputElement | null)[]>([]);

  useEffect(() => { setValues(readDraft(month)); }, [month]);
  useEffect(() => { writeDraft(month, values); }, [month, values]);

  const productsQ = useQuery({
    queryKey: ["stock-count-products"],
    queryFn: () => fetchAll<P>(() => (supabase as any).from("products")
      .select("id,name,sku,unit,stock_quantity,project,category_id,is_active").eq("is_active", true).order("id")),
  });
  const sessionQ = useQuery({
    queryKey: ["stock-count-session", month],
    queryFn: () => loadCountSession(month),
    enabled: monthly,
  });
  const counted = monthly ? sessionQ.data?.items ?? {} : {};

  const bizCats = useMemo(
    () => cats.filter((c) => c.is_active && asProject(c.project) === biz && c.name !== "Service"),
    [cats, biz],
  );
  const byCat = useMemo(() => {
    const m = new Map<string, P[]>();
    for (const p of productsQ.data ?? []) {
      if (asProject(p.project) !== biz || !p.category_id) continue;
      (m.get(p.category_id) ?? m.set(p.category_id, []).get(p.category_id)!).push(p);
    }
    for (const list of m.values()) list.sort((a, b) => a.name.localeCompare(b.name));
    return m;
  }, [productsQ.data, biz]);

  useEffect(() => {
    if (!bizCats.some((c) => c.id === catId)) setCatId(bizCats.find((c) => byCat.has(c.id))?.id ?? bizCats[0]?.id ?? "");
  }, [bizCats, byCat]); // eslint-disable-line react-hooks/exhaustive-deps

  const catProducts = byCat.get(catId) ?? [];
  const list = useMemo(() => {
    const s = q.trim().toLowerCase();
    return s ? catProducts.filter((p) => p.name.toLowerCase().includes(s) || (p.sku ?? "").toLowerCase().includes(s)) : catProducts;
  }, [catProducts, q]);

  const typed = (p: P) => {
    const raw = values[p.id];
    if (raw === undefined || raw.trim() === "") return null;
    const v = Number(raw);
    return Number.isNaN(v) || v < 0 ? null : v;
  };
  const progress = (cid: string) => {
    const ps = byCat.get(cid) ?? [];
    return { done: ps.filter((p) => counted[p.id] || typed(p) !== null).length, total: ps.length, pending: ps.filter((p) => typed(p) !== null).length };
  };

  const pendingHere = catProducts.filter((p) => typed(p) !== null);
  const changesHere = pendingHere.filter((p) => typed(p) !== Number(p.stock_quantity));
  const cat = bizCats.find((c) => c.id === catId);

  async function save() {
    if (!pendingHere.length) return;
    setSaving(true);
    const failed: string[] = [];
    const items: Record<string, CountEntry> = {};
    const at = new Date().toISOString();
    for (const p of pendingHere) {
      const final = typed(p)!;
      const current = Number(p.stock_quantity);
      if (final !== current) {
        const { error } = await supabase.rpc("adjust_stock" as never, {
          _product_id: p.id, _quantity_change: final - current, _reason: "correction",
          _notes: `${monthly ? `${COUNT_NOTE(month)}: ` : ""}Physical count: set to ${final} (was ${current})${user?.email ? ` by ${user.email}` : ""}`,
        } as never);
        if (error) { failed.push(`${p.name}: ${error.message}`); continue; }
      }
      items[p.id] = { system: current, counted: final, at, by: user?.email ?? null };
    }
    let sessionSaved = true;
    if (monthly && Object.keys(items).length) {
      try { await saveCountSession(month, items); } catch { sessionSaved = false; }
    }
    // Saved numbers leave the draft.
    setValues((v) => { const n = { ...v }; for (const id of Object.keys(items)) delete n[id]; return n; });
    await Promise.all([
      qc.invalidateQueries({ queryKey: ["stock-count-products"] }),
      qc.invalidateQueries({ queryKey: ["stock-count-session", month] }),
      qc.invalidateQueries({ queryKey: ["products"] }),
      qc.invalidateQueries({ queryKey: ["stock-adjustments"] }),
      qc.invalidateQueries({ queryKey: ["stock-verification"] }),
    ]);
    refreshAppData();
    setSaving(false);
    const n = Object.keys(items).length;
    if (n) toast.success(`${cat?.name ?? "Category"}: ${n} counted, ${changesHere.length - failed.length} changed`);
    if (!sessionSaved) toast.warning("Changed products are saved. Matched products were not marked as counted — only an admin can save the full count.");
    if (failed.length) toast.error(failed.slice(0, 3).join(" • "));
  }

  const refreshProducts = () => Promise.all([
    qc.invalidateQueries({ queryKey: ["stock-count-products"] }),
    qc.invalidateQueries({ queryKey: ["products"] }),
    qc.invalidateQueries({ queryKey: ["pos-products"] }),
  ]);

  async function rename(p: P) {
    const name = renameText.replace(/\s+/g, " ").trim();
    if (!name) { toast.error("Name cannot be empty"); return; }
    if (name === p.name.trim()) { setRenameId(null); return; }
    setBusyRename(true);
    const { error } = await supabase.from("products").update({ name } as never).eq("id", p.id);
    setBusyRename(false);
    if (error) { toast.error(error.message); return; }
    toast.success("Name updated");
    setRenameId(null);
    await refreshProducts();
  }

  async function openFull(id: string) {
    const { data, error } = await supabase.from("products").select("*").eq("id", id).maybeSingle();
    if (error || !data) { toast.error(error?.message ?? "Product not found"); return; }
    setFull(data as unknown as FullProduct);
  }

  // Same rule as Inventory: delete, or mark Inactive when it has sales/purchase history.
  async function confirmDelete() {
    if (!deleting) return;
    const p = deleting;
    setBusyDelete(true);
    try {
      const { error } = await supabase.from("products").delete().eq("id", p.id);
      if (error) {
        if ((error as { code?: string }).code === "23503" || /foreign key/i.test(error.message)) {
          const { error: upErr } = await supabase.from("products").update({ is_active: false } as never).eq("id", p.id);
          if (upErr) throw upErr;
          toast.info(`"${p.name}" has sales/purchase history — marked Inactive instead`);
        } else throw error;
      } else {
        toast.success(`"${p.name}" deleted`);
      }
      setValues((v) => { const n = { ...v }; delete n[p.id]; return n; });
      setDeleting(null);
      setRenameId(null);
      await refreshProducts();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Delete failed");
    } finally {
      setBusyDelete(false);
    }
  }

  const totals = useMemo(() => {
    let done = 0, all = 0;
    for (const c of bizCats) { const p = progress(c.id); done += p.done; all += p.total; }
    return { done, all };
  }, [bizCats, byCat, values, counted]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="min-w-0 space-y-3">
      {/* Controls */}
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="hidden items-center gap-2 text-xl font-semibold md:flex"><ClipboardList className="h-5 w-5" /> Stock Count</h1>
        <label className="flex items-center gap-2 rounded-md border bg-card px-2.5 py-1.5 text-sm md:ml-4">
          <input type="checkbox" className="h-4 w-4" checked={monthly} onChange={(e) => setMonthly(e.target.checked)} />
          Monthly count for
          <input type="month" aria-label="Count month" className="h-7 rounded border bg-background px-1.5 text-sm" value={month}
            disabled={!monthly} onChange={(e) => e.target.value && setMonth(e.target.value)} />
        </label>
        <div className="inline-flex rounded-md border p-0.5" role="tablist" aria-label="Business">
          {PROJECTS.map((p) => (
            <button key={p.key} type="button" role="tab" aria-selected={biz === p.key} onClick={() => setBiz(p.key)}
              className={`rounded px-2.5 py-1.5 text-xs ${biz === p.key ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"}`}>
              {p.label}
            </button>
          ))}
        </div>
        <Button asChild variant="outline" size="sm" className="ml-auto">
          <Link to="/adjustments/verification"><FileBarChart className="h-4 w-4" /> Verification Report</Link>
        </Button>
      </div>
      {monthly && !isAdmin && (
        <p className="rounded-md border border-amber-300 bg-amber-50 p-2 text-xs text-amber-800">
          Only an admin can mark matched products as counted. Changed products are still saved for you.
        </p>
      )}

      <div className="grid gap-3 md:grid-cols-[15rem_1fr]">
        {/* Categories */}
        <nav aria-label="Categories" className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-1 md:mx-0 md:flex-col md:overflow-visible md:px-0">
          {bizCats.map((c) => {
            const pg = progress(c.id);
            const full = pg.total > 0 && pg.done === pg.total;
            const on = c.id === catId;
            return (
              <button key={c.id} type="button" onClick={() => { setCatId(c.id); setQ(""); }}
                className={`flex shrink-0 items-center justify-between gap-3 rounded-lg border px-3 py-2 text-left text-sm md:w-full ${on ? "border-primary bg-primary/10 font-semibold" : "bg-card hover:bg-muted/50"}`}>
                <span className="flex items-center gap-1.5 whitespace-nowrap">
                  {full && <CheckCircle2 className="h-4 w-4 text-emerald-600" />}{c.name}
                </span>
                <span className={`whitespace-nowrap text-xs tabular-nums ${full ? "text-emerald-700" : "text-muted-foreground"}`}>
                  {pg.done}/{pg.total}{pg.pending ? ` · ${pg.pending} unsaved` : ""}
                </span>
              </button>
            );
          })}
        </nav>

        {/* Products of the category */}
        <section className="min-w-0 rounded-xl border bg-card">
          <div className="flex flex-wrap items-center gap-2 border-b p-3">
            <h2 className="font-semibold">{cat?.name ?? "—"} <span className="text-sm font-normal text-muted-foreground">· {catProducts.length} products</span></h2>
            <div className="relative ml-auto w-full sm:w-64">
              <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input className="h-9 pl-8" placeholder="Search in this category" value={q} onChange={(e) => setQ(e.target.value)} />
            </div>
          </div>
          {productsQ.isLoading && <p className="p-6 text-center text-sm text-muted-foreground">Loading…</p>}
          {!productsQ.isLoading && list.length === 0 && <p className="p-6 text-center text-sm text-muted-foreground">No products.</p>}
          {/* Aligned columns: SL | Product (edit/delete) | Now | Counted | Change — the box sits next to the name. */}
          <div className="overflow-x-auto">
            <div className="min-w-[36rem] sm:min-w-0">
              <div className="sticky top-0 z-10 grid grid-cols-[2.25rem_minmax(10rem,20rem)_4.5rem_6.5rem_4rem] items-center gap-x-2 border-b bg-muted px-3 py-1.5 text-[11px] font-medium text-muted-foreground">
                <span className="text-right">SL</span><span>Product</span><span className="text-right">Now</span>
                <span className="text-right">Counted</span><span className="text-right">Change</span>
              </div>
              {list.map((p, i) => {
                const current = Number(p.stock_quantity);
                const v = typed(p);
                const delta = v === null ? null : Math.round((v - current) * 1000) / 1000;
                const saved = counted[p.id];
                const renaming = renameId === p.id;
                return (
                  <div key={p.id}
                    className={`grid grid-cols-[2.25rem_minmax(10rem,20rem)_4.5rem_6.5rem_4rem] items-center gap-x-2 px-3 py-1.5 focus-within:bg-primary/10 ${i % 2 ? "bg-muted/30" : ""}`}>
                    <span className="text-right text-xs text-muted-foreground tabular-nums">{String(i + 1).padStart(2, "0")}</span>
                    <div className="flex min-w-0 items-center gap-1">
                      {renaming ? (
                        <form className="flex min-w-0 flex-1 items-center gap-1" onSubmit={(e) => { e.preventDefault(); void rename(p); }}>
                          <Input autoFocus className="h-8 min-w-0 flex-1 text-sm" value={renameText} onChange={(e) => setRenameText(e.target.value)}
                            onKeyDown={(e) => { if (e.key === "Escape") setRenameId(null); }} aria-label="Product name" />
                          <Button type="submit" size="icon" className="h-8 w-8 shrink-0" aria-label="Save name" disabled={renaming && busyRename}><Check className="h-4 w-4" /></Button>
                          <Button type="button" size="icon" variant="ghost" className="h-8 w-8 shrink-0" aria-label="Cancel" onClick={() => setRenameId(null)}><X className="h-4 w-4" /></Button>
                        </form>
                      ) : (
                        <>
                          <span className="min-w-0 flex-1 text-sm font-medium leading-tight [overflow-wrap:anywhere]">
                            {p.name}
                            {saved && v === null && <span className="ml-1.5 text-[11px] font-normal text-emerald-700">✓ {fmt(saved.counted)}</span>}
                          </span>
                          {isAdmin && (
                            <span className="flex shrink-0 items-center">
                              <button type="button" title="Edit" aria-label={`Edit ${p.name}`} onClick={() => { setRenameId(p.id); setRenameText(p.name); }}
                                className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"><Pencil className="h-3.5 w-3.5" /></button>
                              <button type="button" title="Delete" aria-label={`Delete ${p.name}`} onClick={() => setDeleting(p)}
                                className="rounded p-1 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"><Trash2 className="h-3.5 w-3.5" /></button>
                            </span>
                          )}
                        </>
                      )}
                    </div>
                    <span className="text-right text-sm tabular-nums text-muted-foreground">{fmt(current)}</span>
                    <Input
                      ref={(el) => { inputs.current[i] = el; }}
                      type="number" min="0" step="any" inputMode="decimal" enterKeyHint="next"
                      aria-label={`Counted ${p.name}`}
                      className="h-9 w-full text-right text-base tabular-nums"
                      placeholder={saved ? fmt(saved.counted) : fmt(current)}
                      value={values[p.id] ?? ""}
                      onChange={(e) => setValues((s) => ({ ...s, [p.id]: e.target.value }))}
                      onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); inputs.current[i + 1]?.focus(); inputs.current[i + 1]?.select(); } }}
                    />
                    <span className={`text-right text-sm font-semibold tabular-nums ${delta === null ? "" : delta < 0 ? "text-destructive" : delta > 0 ? "text-amber-600" : "text-emerald-700"}`}>
                      {delta === null ? "" : delta === 0 ? "✓" : `${delta > 0 ? "+" : ""}${fmt(delta)}`}
                    </span>
                    {renaming && isAdmin && (
                      <div className="col-span-5 flex flex-wrap items-center gap-2 pb-1 pl-[2.75rem] pt-1.5">
                        <Button type="button" size="sm" variant="outline" className="h-8" onClick={() => void openFull(p.id)}>More… (price, category)</Button>
                        <Button type="button" size="sm" variant="outline" className="h-8 border-destructive/40 text-destructive hover:bg-destructive/10"
                          onClick={() => setDeleting(p)}><Trash2 className="h-3.5 w-3.5" /> Delete product</Button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </section>
      </div>

      {/* Save bar */}
      <div className="sticky bottom-[calc(4.25rem+env(safe-area-inset-bottom))] z-30 -mx-1 rounded-xl border bg-background/95 px-3 py-2.5 shadow-lg backdrop-blur md:bottom-3">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center gap-3">
          <p className="text-xs text-muted-foreground">
            {monthly ? `${monthLabel(month)} · ` : ""}{totals.done}/{totals.all} counted in {PROJECTS.find((x) => x.key === biz)?.label}
            {pendingHere.length > 0 && <> · <b className="text-foreground">{cat?.name}: {pendingHere.length} typed, {changesHere.length} change{changesHere.length === 1 ? "" : "s"}</b></>}
          </p>
          <Button className="ml-auto" onClick={save} disabled={!pendingHere.length || saving}>
            {saving ? "Saving…" : `Save ${cat?.name ?? ""}`}
          </Button>
        </div>
      </div>

      <AlertDialog open={!!deleting} onOpenChange={(v) => { if (!v && !busyDelete) setDeleting(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this product?</AlertDialogTitle>
            <AlertDialogDescription>
              <b className="text-foreground">{deleting?.name}</b> will be deleted. If it has sales or purchase history it is not deleted —
              it is marked Inactive and leaves POS, the stock sheet and this list, while old records stay correct.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busyDelete}>Cancel</AlertDialogCancel>
            <AlertDialogAction className="bg-destructive text-destructive-foreground hover:bg-destructive/90" disabled={busyDelete}
              onClick={(e) => { e.preventDefault(); void confirmDelete(); }}>
              {busyDelete ? "Deleting…" : "Delete"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Dialog open={!!full} onOpenChange={(v) => { if (!v) setFull(null); }}>
        {full && (
          <ProductDialog key={full.id} product={full} defaultProject={asProject(full.project)}
            hasNoStock={"no_stock" in full} hasLoose={"loose_sale" in full}
            onDone={() => { setFull(null); setRenameId(null); void refreshProducts(); }} />
        )}
      </Dialog>
    </div>
  );
}
