import { createFileRoute, Link } from "@tanstack/react-router";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, CheckCircle2, ClipboardList, FileBarChart, Pencil, Search, Tags, Trash2, X } from "lucide-react";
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
import { ProductDialog, RecategorizeDialog, type Product as FullProduct } from "./inventory";

export const Route = createFileRoute("/_authenticated/inventory_/count")({
  head: () => ({ meta: [{ title: "Stock Count — Pet Care Vet ERP" }] }),
  component: StockCountPage,
});

type P = {
  id: string; name: string; sku: string | null; unit: string | null; stock_quantity: number;
  project: string | null; category_id: string | null; is_active: boolean; is_service?: boolean | null;
};

const ALL = "all";
const OTHER = "other";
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
  // Every save here is part of the month's count (no "plain" counts any more).
  const monthly = true;
  const [recount, setRecount] = useState(0); // products already counted this month, asking before saving again
  const [biz, setBiz] = useState<Project>("pcv");
  const [catId, setCatId] = useState<string>(ALL);
  const [q, setQ] = useState("");
  // Which products to list: everything, only the ones not counted (saved) yet, or only the counted ones.
  const [view, setView] = useState<"all" | "todo" | "done">("all");
  const [values, setValues] = useState<Record<string, string>>(() => readDraft(defaultCountMonth()));
  const [saving, setSaving] = useState(false);
  // Row tools (admin): rename in place, full edit, delete with a confirm.
  const [renameId, setRenameId] = useState<string | null>(null);
  const [renameText, setRenameText] = useState("");
  const [busyRename, setBusyRename] = useState(false);
  const [deleting, setDeleting] = useState<P | null>(null);
  const [busyDelete, setBusyDelete] = useState(false);
  const [full, setFull] = useState<FullProduct | null>(null);
  // Bulk category change (admin): tick products, then move them together.
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [recatOpen, setRecatOpen] = useState(false);
  const togglePick = (id: string) => setPicked((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const inputs = useRef<(HTMLInputElement | null)[]>([]);

  useEffect(() => { setValues(readDraft(month)); }, [month]);
  useEffect(() => { setPicked(new Set()); }, [biz]);
  useEffect(() => { writeDraft(month, values); }, [month, values]);

  const productsQ = useQuery({
    queryKey: ["stock-count-products"],
    queryFn: () => fetchAll<P>(() => (supabase as any).from("products")
      .select("id,name,sku,unit,stock_quantity,project,category_id,is_active,is_service").eq("is_active", true).order("id")),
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
  const serviceIds = useMemo(
    () => new Set(cats.filter((c) => c.name === "Service").map((c) => c.id)),
    [cats],
  );
  const byCat = useMemo(() => {
    const known = new Set(bizCats.map((c) => c.id));
    const m = new Map<string, P[]>();
    for (const p of productsQ.data ?? []) {
      if (asProject(p.project) !== biz) continue;
      if (p.is_service || (p.category_id && serviceIds.has(p.category_id))) continue; // services are not stock
      const key = p.category_id && known.has(p.category_id) ? p.category_id : OTHER;
      (m.get(key) ?? m.set(key, []).get(key)!).push(p);
    }
    for (const list of m.values()) list.sort((a, b) => a.name.localeCompare(b.name));
    return m;
  }, [productsQ.data, biz, bizCats, serviceIds]);

  // Category buttons: All, the business's categories, then Other when something has no live category.
  const groups = useMemo(() => {
    const g = bizCats.map((c) => ({ id: c.id, name: c.name }));
    if (byCat.has(OTHER)) g.push({ id: OTHER, name: "Other / Uncategorized" });
    return g;
  }, [bizCats, byCat]);
  const navItems = useMemo(() => [{ id: ALL, name: "All Categories" }, ...groups], [groups]);
  const groupName = useMemo(() => new Map(groups.map((g) => [g.id, g.name])), [groups]);

  useEffect(() => {
    if (!navItems.some((c) => c.id === catId)) setCatId(ALL);
  }, [navItems]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Products of a button, with the group each one belongs to (for headings under All). */
  const productsOf = (cid: string): { p: P; g: string }[] =>
    cid === ALL
      ? groups.flatMap((g) => (byCat.get(g.id) ?? []).map((p) => ({ p, g: g.id })))
      : (byCat.get(cid) ?? []).map((p) => ({ p, g: cid }));

  const rows = useMemo(() => productsOf(catId), [catId, groups, byCat]); // eslint-disable-line react-hooks/exhaustive-deps
  const catProducts = useMemo(() => rows.map((r) => r.p), [rows]);
  const list = useMemo(() => {
    const s = q.trim().toLowerCase();
    return rows.filter(({ p }) =>
      (view === "all" || (view === "todo" ? !counted[p.id] : !!counted[p.id])) &&
      (!s || p.name.toLowerCase().includes(s) || (p.sku ?? "").toLowerCase().includes(s)));
  }, [rows, q, view, counted]);

  const typed = (p: P) => {
    const raw = values[p.id];
    if (raw === undefined || raw.trim() === "") return null;
    const v = Number(raw);
    return Number.isNaN(v) || v < 0 ? null : v;
  };
  const progress = (cid: string) => {
    const ps = productsOf(cid).map((r) => r.p);
    return { done: ps.filter((p) => counted[p.id] || typed(p) !== null).length, total: ps.length, pending: ps.filter((p) => typed(p) !== null).length, left: ps.filter((p) => !counted[p.id]).length };
  };

  const pendingHere = catProducts.filter((p) => typed(p) !== null);
  const changesHere = pendingHere.filter((p) => typed(p) !== Number(p.stock_quantity));
  const cat = navItems.find((c) => c.id === catId);

  function requestSave() {
    const again = pendingHere.filter((p) => counted[p.id]).length;
    if (again) setRecount(again); else void save();
  }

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

  const totalsP = progress(ALL);
  const totals = { done: totalsP.done, all: totalsP.total };

  const bizLabel = PROJECTS.find((x) => x.key === biz)?.label;
  const here = progress(catId);
  const pct = (d: number, t: number) => (t ? Math.round((d / t) * 100) : 0);
  const COLS = "md:grid-cols-[2.5rem_minmax(0,1fr)_5rem_7.5rem_5rem]";

  return (
    <div className="min-w-0 space-y-3">
      {/* Controls */}
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="mr-2 hidden items-center gap-2 text-xl font-semibold md:flex"><ClipboardList className="h-5 w-5" /> Stock Count</h1>
        <div className="inline-flex rounded-lg border bg-card p-0.5" role="tablist" aria-label="Business">
          {PROJECTS.map((p) => (
            <button key={p.key} type="button" role="tab" aria-selected={biz === p.key} onClick={() => setBiz(p.key)}
              className={`rounded-md px-3 py-1.5 text-sm ${biz === p.key ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"}`}>
              {p.label}
            </button>
          ))}
        </div>
        <label className="flex items-center gap-2 rounded-lg border bg-card px-2.5 py-1 text-sm">
          <span className="whitespace-nowrap">Count for</span>
          <input type="month" aria-label="Count month" className="h-8 rounded-md border bg-background px-1.5 text-sm" value={month}
            onChange={(e) => e.target.value && setMonth(e.target.value)} />
        </label>
        <Button asChild variant="outline" size="sm" className="h-9 sm:ml-auto">
          <Link to="/adjustments/verification"><FileBarChart className="h-4 w-4" /> Verification Report</Link>
        </Button>
      </div>
      {monthly && !isAdmin && (
        <p className="rounded-md border border-amber-300 bg-amber-50 p-2 text-xs text-amber-800">
          Only an admin can mark matched products as counted. Changed products are still saved for you.
        </p>
      )}

      <div className="grid items-start gap-3 md:grid-cols-[15rem_minmax(0,1fr)]">
        {/* Categories: a sticky chip row on phones, a sticky list on PC */}
        <nav aria-label="Categories"
          className="sticky top-14 z-20 -mx-3 flex gap-1.5 overflow-x-auto border-b bg-background/95 px-3 py-2 backdrop-blur md:top-[4.5rem] md:mx-0 md:max-h-[calc(100vh-6rem)] md:flex-col md:overflow-y-auto md:rounded-xl md:border md:bg-card md:p-2">
          {navItems.map((c) => {
            const pg = progress(c.id);
            const done = pg.total > 0 && pg.done === pg.total;
            const on = c.id === catId;
            return (
              <button key={c.id} type="button" aria-current={on ? "true" : undefined}
                onClick={() => { setCatId(c.id); setQ(""); window.scrollTo({ top: 0 }); }}
                className={`shrink-0 rounded-lg border px-3 py-1.5 text-left text-sm md:w-full md:py-2 ${on ? "border-primary bg-primary/10" : "border-transparent bg-muted/50 hover:bg-muted md:bg-transparent"}`}>
                <span className="flex items-center justify-between gap-3">
                  <span className={`flex items-center gap-1.5 whitespace-nowrap ${on ? "font-semibold" : ""}`}>
                    {done && <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />}{c.name}
                  </span>
                  <span className={`whitespace-nowrap text-xs tabular-nums ${done ? "text-emerald-700" : "text-muted-foreground"}`}>
                    {pg.done}/{pg.total}
                  </span>
                </span>
                <span className="mt-1 block h-1 overflow-hidden rounded-full bg-muted" aria-hidden>
                  <span className={`block h-full rounded-full ${done ? "bg-emerald-500" : "bg-primary"}`} style={{ width: `${pct(pg.done, pg.total)}%` }} />
                </span>
                {(pg.left > 0 || pg.pending > 0) && (
                  <span className="mt-0.5 flex gap-2 whitespace-nowrap text-[11px]">
                    {pg.left > 0 && <span className="text-destructive">{pg.left} left</span>}
                    {pg.pending > 0 && <span className="hidden text-amber-700 md:inline">{pg.pending} unsaved</span>}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {/* Products of the category */}
        <section className="min-w-0 rounded-xl border bg-card">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b p-3">
            <div className="min-w-0">
              <h2 className="text-lg font-semibold leading-tight">{cat?.name ?? "—"}</h2>
              <p className="text-xs text-muted-foreground tabular-nums">
                {here.total - here.left}/{here.total} saved · <span className={here.left ? "text-destructive" : "text-emerald-700"}>{here.left} not counted</span>{pendingHere.length ? ` · ${pendingHere.length} typed, not saved` : ""}{monthly ? ` · ${monthLabel(month)}` : ""}
              </p>
            </div>
            <div className="inline-flex w-full rounded-lg border p-0.5 sm:ml-auto sm:w-auto" role="tablist" aria-label="Show">
              {([["all", "All"], ["todo", `Not counted (${here.left})`], ["done", "Counted"]] as const).map(([k, label]) => (
                <button key={k} type="button" role="tab" aria-selected={view === k} onClick={() => setView(k)}
                  className={`flex-1 whitespace-nowrap rounded-md px-3 py-1.5 text-sm sm:flex-none ${view === k ? (k === "todo" ? "bg-destructive text-destructive-foreground" : "bg-primary text-primary-foreground") : "text-muted-foreground hover:text-foreground"}`}>
                  {label}
                </button>
              ))}
            </div>
            <div className="relative w-full sm:w-56">
              <Search className="absolute left-2.5 top-3 h-4 w-4 text-muted-foreground" />
              <Input className="h-10 pl-8" placeholder="Search in this category" value={q} onChange={(e) => setQ(e.target.value)} />
            </div>
          </div>

          {/* Column titles (PC/tablet) — stick under the app header */}
          <div className={`sticky top-14 z-10 hidden items-center gap-x-3 border-b bg-muted px-3 py-2 text-xs font-medium text-muted-foreground md:grid ${COLS}`}>
            <span className="text-right">SL</span><span>Product</span><span className="text-right">Now</span>
            <span className="text-right">Counted</span><span className="text-right">Change</span>
          </div>

          {productsQ.isLoading && <p className="p-6 text-center text-sm text-muted-foreground">Loading…</p>}
          {!productsQ.isLoading && list.length === 0 && (
            <p className="p-6 text-center text-sm text-muted-foreground">
              {view === "todo" && !q.trim() && here.total > 0 ? "✓ Everything here is counted." : "No products."}
            </p>
          )}

          <div className="divide-y">
            {list.map(({ p, g }, i) => {
              const heading = catId === ALL && !q.trim() && (i === 0 || list[i - 1].g !== g);
              const hp = heading ? progress(g) : null;
              const current = Number(p.stock_quantity);
              const v = typed(p);
              const delta = v === null ? null : Math.round((v - current) * 1000) / 1000;
              const saved = counted[p.id];
              const renaming = renameId === p.id;
              const changeEl = (
                <span className={`text-right text-sm font-semibold tabular-nums ${delta === null ? "text-muted-foreground" : delta < 0 ? "text-destructive" : delta > 0 ? "text-amber-600" : "text-emerald-700"}`}>
                  {delta === null ? (saved ? <span className="font-normal text-emerald-700">✓ saved</span> : "—") : delta === 0 ? "✓ OK" : `${delta > 0 ? "+" : ""}${fmt(delta)}`}
                </span>
              );
              return (
                <Fragment key={p.id}>
                {heading && hp && (
                  <div className="flex items-center justify-between gap-2 bg-muted/70 px-3 py-1.5 text-xs font-semibold uppercase text-foreground">
                    <span>{groupName.get(g)}</span>
                    <span className="font-normal normal-case tabular-nums text-muted-foreground">{hp.done}/{hp.total} counted</span>
                  </div>
                )}
                <div
                  className={`grid grid-cols-[1.75rem_minmax(0,1fr)] items-center gap-x-2 gap-y-1.5 px-3 py-2 focus-within:bg-primary/10 md:gap-x-3 ${COLS} ${v !== null ? "bg-amber-50/60 dark:bg-amber-500/5" : saved ? "bg-emerald-50/50 dark:bg-emerald-500/5" : ""}`}>
                  <span className="self-start pt-1 text-right text-xs text-muted-foreground tabular-nums md:self-center md:pt-0">{String(i + 1).padStart(2, "0")}</span>
                  <div className="flex min-w-0 items-center gap-1">
                    {renaming ? (
                      <form className="flex min-w-0 flex-1 items-center gap-1" onSubmit={(e) => { e.preventDefault(); void rename(p); }}>
                        <Input autoFocus className="h-9 min-w-0 flex-1 text-sm" value={renameText} onChange={(e) => setRenameText(e.target.value)}
                          onKeyDown={(e) => { if (e.key === "Escape") setRenameId(null); }} aria-label="Product name" />
                        <Button type="submit" size="icon" className="h-9 w-9 shrink-0" aria-label="Save name" disabled={busyRename}><Check className="h-4 w-4" /></Button>
                        <Button type="button" size="icon" variant="ghost" className="h-9 w-9 shrink-0" aria-label="Cancel" onClick={() => setRenameId(null)}><X className="h-4 w-4" /></Button>
                      </form>
                    ) : (
                      <>
                        {isAdmin && (
                          <input type="checkbox" aria-label={`Select ${p.name}`} title="Select to change category"
                            className="-mr-0.5 h-5 w-5 shrink-0 accent-primary" checked={picked.has(p.id)} onChange={() => togglePick(p.id)} />
                        )}
                        <span className="min-w-0 flex-1 text-sm font-medium leading-snug [overflow-wrap:anywhere]">{p.name}</span>
                        {isAdmin && (
                          <span className="flex shrink-0 items-center">
                            <button type="button" title="Edit" aria-label={`Edit ${p.name}`} onClick={() => { setRenameId(p.id); setRenameText(p.name); }}
                              className="rounded p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"><Pencil className="h-4 w-4" /></button>
                            <button type="button" title="Delete" aria-label={`Delete ${p.name}`} onClick={() => setDeleting(p)}
                              className="rounded p-1.5 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"><Trash2 className="h-4 w-4" /></button>
                          </span>
                        )}
                      </>
                    )}
                  </div>

                  {/* Phone: second line = Now · box · Change. PC: three columns. */}
                  <div className="col-start-2 grid grid-cols-[auto_minmax(0,7rem)_minmax(3.5rem,auto)] items-center justify-between gap-2 md:contents">
                    <span className="text-sm tabular-nums text-muted-foreground md:text-right">
                      <span className="md:hidden">Now </span><b className="font-semibold text-foreground md:font-normal md:text-muted-foreground">{fmt(current)}</b>
                    </span>
                    <Input
                      ref={(el) => { inputs.current[i] = el; }}
                      type="number" min="0" step="any" inputMode="decimal" enterKeyHint="next"
                      aria-label={`Counted ${p.name}`}
                      className={`h-11 w-full text-right text-base font-semibold tabular-nums placeholder:font-normal placeholder:text-muted-foreground/50 md:h-10 ${v !== null ? "border-primary" : ""}`}
                      placeholder={saved ? fmt(saved.counted) : "Count"}
                      value={values[p.id] ?? ""}
                      onChange={(e) => setValues((s) => ({ ...s, [p.id]: e.target.value }))}
                      onFocus={(e) => e.target.select()}
                      onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); inputs.current[i + 1]?.focus(); } }}
                    />
                    {changeEl}
                  </div>

                  {renaming && isAdmin && (
                    <div className="col-span-full flex flex-wrap items-center gap-2 pb-1 pl-9 md:pl-[3.25rem]">
                      <Button type="button" size="sm" variant="outline" className="h-8" onClick={() => void openFull(p.id)}>More… (price, category)</Button>
                      <Button type="button" size="sm" variant="outline" className="h-8 border-destructive/40 text-destructive hover:bg-destructive/10"
                        onClick={() => setDeleting(p)}><Trash2 className="h-3.5 w-3.5" /> Delete product</Button>
                    </div>
                  )}
                </div>
                </Fragment>
              );
            })}
          </div>
        </section>
      </div>

      {/* Save bar — sits above the phone's bottom menu */}
      <div className="sticky bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-30 rounded-xl border bg-background/95 p-2.5 shadow-lg backdrop-blur md:bottom-3">
        {picked.size > 0 ? (
          <div className="flex items-center gap-2">
            <p className="min-w-0 flex-1 text-sm"><b>{picked.size}</b> selected</p>
            <Button variant="ghost" className="h-11" onClick={() => setPicked(new Set())}>Cancel</Button>
            <Button size="lg" className="h-11 shrink-0 px-5 text-base" onClick={() => setRecatOpen(true)}>
              <Tags className="h-5 w-5" /> Change category
            </Button>
          </div>
        ) : (
        <div className="flex items-center gap-3">
          <div className="min-w-0 flex-1 text-xs leading-tight text-muted-foreground">
            <p className="truncate">
              <b className="text-sm text-foreground">{pendingHere.length}</b> typed in {cat?.name ?? "—"}
              {pendingHere.length > 0 && <> · <span className={changesHere.length ? "font-semibold text-amber-700" : ""}>{changesHere.length} change{changesHere.length === 1 ? "" : "s"}</span></>}
            </p>
            <p className="truncate tabular-nums">{bizLabel}: {totals.done}/{totals.all} counted ({pct(totals.done, totals.all)}%)</p>
          </div>
          <Button size="lg" className="h-11 shrink-0 px-6 text-base" onClick={requestSave} disabled={!pendingHere.length || saving}>
            <Check className="h-5 w-5" />{saving ? "Saving…" : "Save"}
          </Button>
        </div>
        )}
      </div>

      <AlertDialog open={recount > 0} onOpenChange={(v) => { if (!v) setRecount(0); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Count these again?</AlertDialogTitle>
            <AlertDialogDescription>
              {recount} product{recount === 1 ? " was" : "s were"} already counted for {monthLabel(month)}. Saving again replaces that count
              with the new numbers. The report keeps the stock from before the first count, so the month's short / excess stays correct.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => { setRecount(0); void save(); }}>Save again</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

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

      <RecategorizeDialog open={recatOpen} onOpenChange={setRecatOpen}
        products={(productsQ.data ?? []).filter((p) => picked.has(p.id))}
        onDone={() => { setRecatOpen(false); setPicked(new Set()); void refreshProducts(); }} />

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
