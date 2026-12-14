// What a customer bought: the items of every invoice, and a product-wise summary.
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { format } from "date-fns";
import { Search } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { fetchAll } from "@/lib/fetch-all";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

export type CustomerItem = {
  id: string; sale_id: string; product_id: string | null; name: string;
  quantity: number; unit_price: number; line_total: number; returned_quantity: number;
  created_at: string; invoice_no: string; status: string;
};

const fmt = (n: number) => `৳${Number(n || 0).toLocaleString("en-BD", { maximumFractionDigits: 2 })}`;
const qty = (n: number) => Number(n || 0).toLocaleString("en-BD", { maximumFractionDigits: 2 });

/** Every invoice line of this customer (cancelled invoices left out). */
export function useCustomerItems(ownerId: string) {
  return useQuery({
    queryKey: ["customer-items", ownerId],
    queryFn: async () => {
      const rows = await fetchAll<any>(() => (supabase as any)
        .from("sale_items")
        .select("id,sale_id,product_id,name,quantity,unit_price,line_total,returned_quantity,sales!inner(owner_id,created_at,invoice_no,status)")
        .eq("sales.owner_id", ownerId)
        .order("id"));
      return rows
        .filter((r) => r.sales?.status !== "void" && r.sales?.status !== "cancelled")
        .map((r): CustomerItem => ({
          id: r.id, sale_id: r.sale_id, product_id: r.product_id, name: String(r.name ?? "").trim(),
          quantity: Number(r.quantity) || 0, unit_price: Number(r.unit_price) || 0, line_total: Number(r.line_total) || 0,
          returned_quantity: Number(r.returned_quantity) || 0,
          created_at: r.sales.created_at, invoice_no: r.sales.invoice_no, status: r.sales.status,
        }));
    },
  });
}

/** Items grouped by invoice id. */
export function itemsBySale(items: CustomerItem[] | undefined) {
  const m = new Map<string, CustomerItem[]>();
  for (const it of items ?? []) (m.get(it.sale_id) ?? m.set(it.sale_id, []).get(it.sale_id)!).push(it);
  return m;
}

/** One line: "Chonk 1.5kg ×1, PA-Cool ×2 …" */
export function ItemsSummary({ items, max = 3 }: { items?: CustomerItem[]; max?: number }) {
  if (!items?.length) return null;
  const shown = items.slice(0, max).map((i) => `${i.name} ×${qty(i.quantity)}`).join(", ");
  return (
    <p className="truncate text-xs text-muted-foreground" title={items.map((i) => `${i.name} ×${qty(i.quantity)}`).join(", ")}>
      {shown}{items.length > max ? ` +${items.length - max} more` : ""}
    </p>
  );
}

/** All lines of one invoice. */
export function ItemsTable({ items }: { items: CustomerItem[] }) {
  return (
    <table className="w-full text-xs">
      <thead className="text-muted-foreground">
        <tr><th className="py-1 text-left font-medium">Product</th><th className="py-1 text-right font-medium">Qty</th>
          <th className="py-1 text-right font-medium">Price</th><th className="py-1 text-right font-medium">Total</th></tr>
      </thead>
      <tbody>
        {items.map((i) => (
          <tr key={i.id} className="border-t border-border/60">
            <td className="py-1 pr-2">{i.name}{i.returned_quantity > 0 && <span className="ml-1 text-[10px] text-destructive">returned {qty(i.returned_quantity)}</span>}</td>
            <td className="py-1 text-right tabular-nums">{qty(i.quantity)}</td>
            <td className="py-1 text-right tabular-nums">{fmt(i.unit_price)}</td>
            <td className="py-1 text-right font-medium tabular-nums">{fmt(i.line_total)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Product-wise purchase history: times bought, quantity, amount, last bought. */
export function CustomerProductsTab({ items, loading }: { items?: CustomerItem[]; loading?: boolean }) {
  const [q, setQ] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const rows = useMemo(() => {
    const m = new Map<string, { name: string; invoices: Set<string>; qty: number; amount: number; last: string }>();
    for (const it of items ?? []) {
      const day = new Date(it.created_at).toLocaleDateString("en-CA", { timeZone: "Asia/Dhaka" });
      if (from && day < from) continue;
      if (to && day > to) continue;
      const key = it.product_id ?? `name:${it.name.toLowerCase()}`;
      const r = m.get(key) ?? { name: it.name, invoices: new Set<string>(), qty: 0, amount: 0, last: it.created_at };
      const kept = it.quantity > 0 ? Math.max(it.quantity - it.returned_quantity, 0) / it.quantity : 0;
      r.invoices.add(it.sale_id);
      r.qty += it.quantity - it.returned_quantity;
      r.amount += it.line_total * kept;
      if (it.created_at > r.last) { r.last = it.created_at; r.name = it.name; }
      m.set(key, r);
    }
    const s = q.trim().toLowerCase();
    return [...m.values()]
      .filter((r) => r.qty > 0.0005 && (!s || r.name.toLowerCase().includes(s)))
      .sort((a, b) => (a.last < b.last ? 1 : -1));
  }, [items, q, from, to]);
  const total = rows.reduce((t, r) => t + r.amount, 0);

  return (
    <Card>
      <CardContent className="space-y-3 p-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-0 flex-1 sm:max-w-xs">
            <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
            <Input className="h-9 pl-8" placeholder="Search product" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <label className="flex items-center gap-1 text-xs text-muted-foreground">From
            <input type="date" className="h-9 rounded-md border bg-background px-2 text-sm" value={from} onChange={(e) => setFrom(e.target.value)} />
          </label>
          <label className="flex items-center gap-1 text-xs text-muted-foreground">To
            <input type="date" className="h-9 rounded-md border bg-background px-2 text-sm" value={to} onChange={(e) => setTo(e.target.value)} />
          </label>
          <span className="ml-auto text-xs text-muted-foreground tabular-nums">{rows.length} products · {fmt(total)}</span>
        </div>
        {loading ? <p className="py-6 text-center text-sm text-muted-foreground">Loading…</p>
          : rows.length === 0 ? <p className="py-6 text-center text-sm text-muted-foreground">No products bought{q || from || to ? " for this search" : ""}.</p>
          : (
            <>
              <ul className="divide-y md:hidden">
                {rows.map((r) => (
                  <li key={r.name + r.last} className="flex items-start gap-3 py-2">
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium leading-snug">{r.name}</p>
                      <p className="text-xs text-muted-foreground">{r.invoices.size}× bought · last {format(new Date(r.last), "dd MMM yyyy")}</p>
                    </div>
                    <div className="shrink-0 text-right">
                      <p className="text-sm font-semibold tabular-nums">{fmt(r.amount)}</p>
                      <p className="text-xs text-muted-foreground tabular-nums">qty {qty(r.qty)}</p>
                    </div>
                  </li>
                ))}
              </ul>
              <div className="hidden md:block">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Product</TableHead>
                      <TableHead className="text-right">Times bought</TableHead>
                      <TableHead className="text-right">Total qty</TableHead>
                      <TableHead className="text-right">Total amount</TableHead>
                      <TableHead className="text-right">Last bought</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {rows.map((r) => (
                      <TableRow key={r.name + r.last}>
                        <TableCell className="font-medium">{r.name}</TableCell>
                        <TableCell className="text-right tabular-nums">{r.invoices.size}</TableCell>
                        <TableCell className="text-right tabular-nums">{qty(r.qty)}</TableCell>
                        <TableCell className="text-right font-semibold tabular-nums">{fmt(r.amount)}</TableCell>
                        <TableCell className="text-right text-sm text-muted-foreground">{format(new Date(r.last), "dd MMM yyyy")}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </>
          )}
      </CardContent>
    </Card>
  );
}
