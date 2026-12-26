// Dashboard card: one day's sales, returns, due, collections, expenses and
// cash drawer, read from the daily_reconciliation() database function.
// Read-only. Net sales = gross valid bills − goods returns (cancellations excluded).
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";

const money = (v: number) => {
  const x = Math.round((Number(v) || 0) * 100) / 100;
  return `${x < 0 ? "−" : ""}৳${Math.abs(x).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
};

const METHOD_LABEL: Record<string, string> = { cash: "Cash", bkash: "bKash", rocket: "Rocket", nagad: "Nagad", card: "Card", bank: "Bank" };
const labelOf = (m: string) => METHOD_LABEL[m] ?? m;

type Recon = {
  day: string; bills: number; gross_sales: number; goods_returns: number; net_sales: number;
  cancellations: { count: number; amount: number };
  new_due_on_todays_bills: number; due_reduced_by_returns: number;
  old_due_collected: number; old_due_collected_by_method: Record<string, number>;
  paid_on_todays_bills_by_method: Record<string, number>;
  refunds_paid_in_cash: number; expenses: { total: number; cash: number };
  cash_drawer_expected: number; outstanding_due_change: number;
};

function Row({ label, value, strong, muted }: { label: string; value: string; strong?: boolean; muted?: boolean }) {
  return (
    <div className={`flex items-baseline justify-between gap-3 py-1 text-sm ${muted ? "text-muted-foreground" : ""}`}>
      <span>{label}</span>
      <span className={`tabular-nums ${strong ? "font-semibold" : ""}`}>{value}</span>
    </div>
  );
}

function MethodList({ data }: { data: Record<string, number> }) {
  const entries = Object.entries(data);
  if (entries.length === 0) return null;
  return (
    <div className="ml-3 border-l pl-3">
      {entries.map(([m, v]) => <Row key={m} label={labelOf(m)} value={money(v)} muted />)}
    </div>
  );
}

export function DailyReconciliation() {
  const [open, setOpen] = useState(false);
  const q = useQuery({
    queryKey: ["daily-reconciliation"],
    enabled: open,
    queryFn: async () => {
      const db = supabase as any; // function not in generated types yet
      const { data, error } = await db.rpc("daily_reconciliation");
      if (error) throw error;
      return data as Recon;
    },
  });

  return (
    <section aria-label="Daily reconciliation" className="rounded-2xl border bg-card p-4">
      <button type="button" onClick={() => setOpen((v) => !v)} className="flex w-full items-center justify-between text-left">
        <span className="text-sm font-semibold">Today's reconciliation</span>
        <span className="text-xs text-primary">{open ? "Hide" : "Show"}</span>
      </button>
      {open && (
        <div className="mt-3 space-y-3">
          {q.isLoading && <p className="text-sm text-muted-foreground">Loading…</p>}
          {q.error && <p className="text-sm text-destructive">Could not load: {(q.error as Error).message}</p>}
          {q.data && (() => {
            const r = q.data;
            return (
              <>
                <div>
                  <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Sales</p>
                  <Row label={`Gross sales (${r.bills} bills)`} value={money(r.gross_sales)} />
                  <Row label="Goods returned" value={`− ${money(r.goods_returns)}`} />
                  <Row label="Net sales" value={money(r.net_sales)} strong />
                  {r.cancellations.count > 0 && (
                    <Row label={`Cancelled bills (${r.cancellations.count}) — not in sales`} value={money(r.cancellations.amount)} muted />
                  )}
                </div>
                <div>
                  <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Due</p>
                  <Row label="New due on today's bills" value={money(r.new_due_on_todays_bills)} />
                  <Row label="Old due reduced by returns" value={`− ${money(r.due_reduced_by_returns)}`} />
                  <Row label="Old due collected" value={money(r.old_due_collected)} />
                  <MethodList data={r.old_due_collected_by_method} />
                  <Row label="Change in total due today" value={money(r.outstanding_due_change)} strong />
                </div>
                <div>
                  <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Money received on today's bills</p>
                  <MethodList data={r.paid_on_todays_bills_by_method} />
                </div>
                <div>
                  <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Cash drawer</p>
                  <Row label="Expenses (cash)" value={`− ${money(r.expenses.cash)}`} />
                  <Row label="Expected in drawer" value={money(r.cash_drawer_expected)} strong />
                </div>
              </>
            );
          })()}
        </div>
      )}
    </section>
  );
}
