import { createFileRoute, Link } from "@tanstack/react-router";
import { Fragment, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, FileDown, Printer } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { buildVerification, defaultCountMonth, monthLabel, type VerifyRow } from "@/lib/stock-count";
import { sectionTotals, type VerifySection } from "@/lib/stock-verification-export";

export const Route = createFileRoute("/_authenticated/adjustments_/verification")({
  head: () => ({ meta: [{ title: "Stock Verification Report — Pet Care Vet ERP" }] }),
  component: StockVerificationPage,
});

const BIZ = [
  { key: "all", label: "All" },
  { key: "pcv", label: "Pet Care Vet" },
  { key: "ss", label: "Sasthya Seba" },
] as const;
type Biz = (typeof BIZ)[number]["key"];
type Show = "all" | "diff" | "not_counted";

const fmt = (v: number | null) => (v === null ? "—" : Number(v).toLocaleString("en-US", { maximumFractionDigits: 2 }));
const sgn = (v: number | null) => (v === null ? "—" : `${v > 0 ? "+" : ""}${fmt(v)}`);
const tk = (v: number) => `৳${Math.abs(v).toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
const STATUS = {
  matched: { label: "Matched", cls: "bg-emerald-100 text-emerald-800" },
  short: { label: "Short", cls: "bg-red-100 text-red-800" },
  excess: { label: "Excess", cls: "bg-amber-100 text-amber-800" },
  not_counted: { label: "Not counted", cls: "bg-muted text-muted-foreground" },
} as const;

function StockVerificationPage() {
  const [month, setMonth] = useState(defaultCountMonth());
  const [biz, setBiz] = useState<Biz>("all");
  const [cat, setCat] = useState("all");
  const [show, setShow] = useState<Show>("all");

  const q = useQuery({
    queryKey: ["stock-verification", month],
    queryFn: () => buildVerification(month),
    staleTime: 30_000,
  });

  const inBiz = (r: VerifyRow) => biz === "all" || r.project === biz;
  const categories = useMemo(() => {
    const seen = new Map<string, number>();
    for (const r of q.data?.rows ?? []) if (inBiz(r) && !seen.has(r.category)) seen.set(r.category, r.catRank);
    return [...seen.entries()].sort((a, b) => a[1] - b[1]).map(([n]) => n);
  }, [q.data, biz]); // eslint-disable-line react-hooks/exhaustive-deps

  const scoped = useMemo(() => (q.data?.rows ?? []).filter((r) => inBiz(r) && (cat === "all" || r.category === cat)),
    [q.data, biz, cat]); // eslint-disable-line react-hooks/exhaustive-deps
  const visible = scoped.filter((r) => show === "all" || (show === "diff" ? r.status === "short" || r.status === "excess" : r.status === "not_counted"));
  const sections: VerifySection[] = useMemo(() => {
    const m = new Map<string, VerifyRow[]>();
    for (const r of visible) (m.get(`${r.project}|${r.category}`) ?? m.set(`${r.project}|${r.category}`, []).get(`${r.project}|${r.category}`)!).push(r);
    return [...m.entries()].map(([k, rows]) => ({ title: k.split("|")[1], rows }));
  }, [visible]);

  const sum = useMemo(() => {
    const c = (s: VerifyRow["status"]) => scoped.filter((r) => r.status === s);
    const short = c("short"), excess = c("excess");
    const val = (rows: VerifyRow[]) => rows.reduce((t, r) => t + (r.changeValue ?? 0), 0);
    return {
      total: scoped.length, counted: scoped.length - c("not_counted").length, matched: c("matched").length,
      short: short.length, shortVal: val(short), excess: excess.length, excessVal: val(excess),
      notCounted: c("not_counted").length, net: val(short) + val(excess),
    };
  }, [scoped]);

  const business = BIZ.find((b) => b.key === biz)!.label === "All" ? "All businesses" : BIZ.find((b) => b.key === biz)!.label;
  const scope = cat === "all" ? "All Categories" : cat;
  const summaryPairs: [string, string][] = [
    ["Products", String(sum.total)], ["Counted", String(sum.counted)], ["Matched", String(sum.matched)],
    ["Short", `${sum.short} (${tk(sum.shortVal)})`], ["Excess", `${sum.excess} (${tk(sum.excessVal)})`],
    ["Not counted", String(sum.notCounted)], ["Net change", `${sum.net < 0 ? "−" : "+"}${tk(sum.net)}`],
  ];

  async function excel() {
    try {
      const { downloadVerificationXlsx, downloadNotCountedXlsx } = await import("@/lib/stock-verification-export");
      if (show === "not_counted") { await downloadNotCountedXlsx({ sections, month, monthName: monthLabel(month), business, scope }); return; }
      await downloadVerificationXlsx({ sections, month, monthName: monthLabel(month), business, scope });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Download failed");
    }
  }
  async function print() {
    const { printVerification, printNotCounted } = await import("@/lib/stock-verification-export");
    if (show === "not_counted") {
      if (!printNotCounted({ sections, monthName: monthLabel(month), business, scope })) toast.error("Allow pop-ups to print the report");
      return;
    }
    if (!printVerification({ sections, monthName: monthLabel(month), business, scope, summary: summaryPairs })) {
      toast.error("Allow pop-ups to print the report");
    }
  }

  return (
    <div className="min-w-0 space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Button asChild variant="ghost" size="sm" className="hidden md:inline-flex">
          <Link to="/adjustments"><ArrowLeft className="h-4 w-4" /> Adjustments</Link>
        </Button>
        <h1 className="hidden text-xl font-semibold md:block">{show === "not_counted" ? "Not Counted Products" : "Stock Verification"} — {monthLabel(month)}</h1>
        <div className="ml-auto flex flex-wrap gap-2">
          <Button variant="outline" size="sm" onClick={excel} disabled={!visible.length}><FileDown className="h-4 w-4" /> Excel</Button>
          <Button variant="outline" size="sm" onClick={print} disabled={!visible.length}><Printer className="h-4 w-4" /> Print / PDF</Button>
        </div>
      </div>

      <Card>
        <CardContent className="flex flex-wrap items-end gap-3 p-3">
          <label className="space-y-1 text-xs text-muted-foreground">
            <span className="block">Month</span>
            <input type="month" className="h-9 rounded-md border bg-background px-2 text-sm text-foreground" value={month}
              onChange={(e) => { if (e.target.value) { setMonth(e.target.value); setCat("all"); } }} />
          </label>
          <div className="space-y-1 text-xs text-muted-foreground">
            <span className="block">Business</span>
            <div className="inline-flex rounded-md border p-0.5" role="tablist">
              {BIZ.map((b) => (
                <button key={b.key} type="button" role="tab" aria-selected={biz === b.key} onClick={() => { setBiz(b.key); setCat("all"); }}
                  className={`rounded px-2.5 py-1.5 text-xs ${biz === b.key ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"}`}>
                  {b.label}
                </button>
              ))}
            </div>
          </div>
          <div className="min-w-[12rem] space-y-1 text-xs text-muted-foreground">
            <span className="block">Category</span>
            <Select value={cat} onValueChange={setCat}>
              <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Categories</SelectItem>
                {categories.map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1 text-xs text-muted-foreground">
            <span className="block">Show</span>
            <div className="inline-flex rounded-md border p-0.5" role="tablist">
              {([["all", "All"], ["diff", "Differences"], ["not_counted", `Not counted (${sum.notCounted})`]] as const).map(([k, label]) => (
                <button key={k} type="button" role="tab" aria-selected={show === k} onClick={() => setShow(k)}
                  className={`whitespace-nowrap rounded px-2.5 py-1.5 text-xs ${show === k ? (k === "not_counted" ? "bg-destructive text-destructive-foreground" : "bg-primary text-primary-foreground") : "text-muted-foreground hover:text-foreground"}`}>
                  {label}
                </button>
              ))}
            </div>
          </div>
        </CardContent>
      </Card>

      {q.isLoading && <p className="py-10 text-center text-sm text-muted-foreground">Building the report…</p>}
      {q.error && <p className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">{(q.error as Error).message}</p>}

      {q.data && (
        <>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7">
            {[
              ["Products", String(sum.total), ""],
              ["Counted", `${sum.counted}`, sum.total ? `${Math.round((sum.counted / sum.total) * 100)}%` : ""],
              ["Matched", String(sum.matched), "text-emerald-700"],
              ["Short", String(sum.short), "text-destructive", sum.short ? `−${tk(sum.shortVal)}` : ""],
              ["Excess", String(sum.excess), "text-amber-600", sum.excess ? `+${tk(sum.excessVal)}` : ""],
              ["Not counted", String(sum.notCounted), sum.notCounted ? "text-destructive" : "text-emerald-700"],
              ["Net change", `${sum.net < 0 ? "−" : sum.net > 0 ? "+" : ""}${tk(sum.net)}`, sum.net < 0 ? "text-destructive" : sum.net > 0 ? "text-amber-600" : ""],
            ].map(([label, value, tone, sub]) => (
              <div key={label} role={label === "Not counted" ? "button" : undefined} tabIndex={label === "Not counted" ? 0 : undefined}
                onClick={label === "Not counted" ? () => setShow("not_counted") : undefined}
                onKeyDown={label === "Not counted" ? (e) => { if (e.key === "Enter") setShow("not_counted"); } : undefined}
                className={`rounded-xl border bg-card p-3 ${label === "Not counted" ? `cursor-pointer hover:border-destructive ${show === "not_counted" ? "border-destructive ring-1 ring-destructive" : ""}` : ""}`}>
                <p className="text-xs text-muted-foreground">{label}</p>
                <p className={`text-xl font-semibold tabular-nums ${label === "Counted" ? "" : tone}`}>{value}</p>
                {(label === "Counted" ? tone : sub) && <p className="text-xs text-muted-foreground tabular-nums">{label === "Counted" ? tone : sub}</p>}
              </div>
            ))}
          </div>

          {q.data.counts === 0 && (
            <p className="rounded-md border bg-muted/40 p-3 text-sm text-muted-foreground">
              No count saved for {monthLabel(month)} yet. Open <b>Stock Count</b>, keep “Monthly count” ticked for this month,
              type the counted numbers and save. Until then System Stock shows the month-end figure.
            </p>
          )}

          <Card>
            <CardContent className="overflow-x-auto p-0">
              <table className="w-full min-w-[1080px] text-sm">
                <thead className="sticky top-0 bg-muted text-xs text-muted-foreground">
                  <tr className="[&>th]:px-2 [&>th]:py-2 [&>th]:text-right [&>th]:font-medium">
                    <th className="w-10 !text-center">SL</th>
                    <th className="!text-left">Product</th>
                    <th>Opening</th><th>Purchased</th><th>Sold</th><th>Sales ret.</th><th>Purch. ret.</th><th>Adjusted</th>
                    <th className="bg-muted-foreground/10">System</th><th className="bg-muted-foreground/10">Physical</th><th>Change</th><th>Change ৳</th>
                    <th className="!text-center">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {sections.length === 0 && (
                    <tr><td colSpan={13} className="py-8 text-center text-muted-foreground">Nothing to show.</td></tr>
                  )}
                  {sections.map((sec) => {
                    const t = sectionTotals(sec.rows);
                    return (
                      <Fragment key={sec.title + sec.rows[0]?.project}>
                        <tr className="bg-foreground text-background">
                          <td colSpan={13} className="px-2 py-1.5 font-semibold">{sec.title} <span className="font-normal opacity-70">· {sec.rows.length}</span></td>
                        </tr>
                        {sec.rows.map((r, i) => (
                          <tr key={r.id} className="border-b tabular-nums [&>td]:px-2 [&>td]:py-1.5 [&>td]:text-right">
                            <td className="!text-center text-muted-foreground">{String(i + 1).padStart(2, "0")}</td>
                            <td className="!text-left">{r.name}</td>
                            <td>{fmt(r.opening)}</td>
                            <td className={r.purchased ? "" : "text-muted-foreground/50"}>{fmt(r.purchased)}</td>
                            <td className={r.sold ? "" : "text-muted-foreground/50"}>{fmt(r.sold)}</td>
                            <td className={r.salesReturn ? "" : "text-muted-foreground/50"}>{fmt(r.salesReturn)}</td>
                            <td className={r.purchaseReturn ? "" : "text-muted-foreground/50"}>{fmt(r.purchaseReturn)}</td>
                            <td className={r.adjusted ? "" : "text-muted-foreground/50"}>{sgn(r.adjusted)}</td>
                            <td className="bg-muted/40 font-semibold">{fmt(r.system)}</td>
                            <td className="bg-muted/40 font-semibold">{fmt(r.counted)}</td>
                            <td className={`font-semibold ${r.status === "short" ? "text-destructive" : r.status === "excess" ? "text-amber-600" : ""}`}>{sgn(r.change)}</td>
                            <td className={r.status === "short" ? "text-destructive" : r.status === "excess" ? "text-amber-600" : ""}>{r.changeValue === null ? "—" : sgn(r.changeValue)}</td>
                            <td className="!text-center">
                              <span className={`inline-block rounded-full px-2 py-0.5 text-[11px] font-medium ${STATUS[r.status].cls}`}>{STATUS[r.status].label}</span>
                            </td>
                          </tr>
                        ))}
                        <tr className="border-b-2 bg-muted/60 font-semibold tabular-nums [&>td]:px-2 [&>td]:py-1.5 [&>td]:text-right">
                          <td></td><td className="!text-left">Total — {sec.title}</td>
                          <td>{fmt(t.opening)}</td><td>{fmt(t.purchased)}</td><td>{fmt(t.sold)}</td><td>{fmt(t.salesReturn)}</td>
                          <td>{fmt(t.purchaseReturn)}</td><td>{sgn(t.adjusted)}</td><td>{fmt(t.system)}</td><td>{fmt(t.counted)}</td>
                          <td>{sgn(t.change)}</td><td>{sgn(t.changeValue)}</td><td></td>
                        </tr>
                      </Fragment>
                    );
                  })}
                  {sections.length > 1 && (() => {
                    const g = sectionTotals(visible);
                    return (
                      <tr className="bg-muted font-bold tabular-nums [&>td]:px-2 [&>td]:py-2 [&>td]:text-right">
                        <td></td><td className="!text-left">GRAND TOTAL</td>
                        <td>{fmt(g.opening)}</td><td>{fmt(g.purchased)}</td><td>{fmt(g.sold)}</td><td>{fmt(g.salesReturn)}</td>
                        <td>{fmt(g.purchaseReturn)}</td><td>{sgn(g.adjusted)}</td><td>{fmt(g.system)}</td><td>{fmt(g.counted)}</td>
                        <td>{sgn(g.change)}</td><td>{sgn(g.changeValue)}</td><td></td>
                      </tr>
                    );
                  })()}
                </tbody>
              </table>
            </CardContent>
          </Card>
          <p className="text-xs text-muted-foreground">
            System = Opening + Purchased − Sold + Sales return − Purchase return ± Adjusted, at the moment each product was counted.
            Change = Physical − System; Change ৳ at purchase price.
          </p>
        </>
      )}
    </div>
  );
}
