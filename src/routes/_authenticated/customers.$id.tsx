import { createFileRoute, Link } from "@tanstack/react-router";
import { Fragment, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { ArrowLeft, CalendarClock, ChevronDown, ChevronRight, HandCoins, Mail, MapPin, Pencil, Phone, Repeat, RotateCcw, User, Wallet } from "lucide-react";
import { PageHeader } from "@/components/PageHeader";
import { DeliveryRiskBadge } from "@/lib/customer-risk";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { CollectDueDialog } from "@/components/CollectDueDialog";
import { CustomerTimeline } from "@/components/CustomerTimeline";
import { CustomerLedger } from "@/components/CustomerLedger";
import { CustomerProductsTab, ItemsSummary, ItemsTable, itemsBySale, useCustomerItems } from "@/components/CustomerProducts";
import { CustomerEditDialog } from "@/components/CustomerEditDialog";
import { CustomerPaymentDialog } from "@/components/CustomerPaymentDialog";
import { fetchCustomerProfileStats } from "@/lib/customer-mix";
import { daysSince } from "@/lib/customer-insights";
import { fetchAll } from "@/lib/fetch-all";
import { withSchemaFallback } from "@/lib/schema-fallback";
import { asProject, projectLabel, PROJECTS } from "@/lib/projects";

export const Route = createFileRoute("/_authenticated/customers/$id")({
  head: () => ({
    meta: [
      { title: "Customer profile — Dues & Invoices | Pet Care Vet ERP" },
      { name: "description", content: "Customer profile with current due, total paid, recent POS invoices, ledger and upcoming appointments." },
      { property: "og:title", content: "Customer profile — Dues & Invoices | Pet Care Vet ERP" },
      { property: "og:description", content: "Single customer view: due, payments, invoices and upcoming appointments." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: CustomerDetailPage,
});

type Sale = {
  id: string;
  project?: string | null;
  invoice_no: string;
  created_at: string;
  total: number;
  paid: number;
  due: number;
  status: string;
};

const fmt = (n: number) => `৳${Number(n || 0).toLocaleString("en-BD", { maximumFractionDigits: 2 })}`;

function CustomerDetailPage() {
  const { id } = Route.useParams();
  const [editOpen, setEditOpen] = useState(false);
  const [payOpen, setPayOpen] = useState(false);
  const [dueSale, setDueSale] = useState<Sale | null>(null);

  const { data, isLoading, refetch } = useQuery({
    queryKey: ["customer-detail", id],
    queryFn: async () => {
      const [ownerRes, salesRes, apptRes, petsRes] = await Promise.all([
        supabase.from("pet_owners").select("id,full_name,phone,gender,email,address,notes,created_at").eq("id", id).maybeSingle(),
        // All invoices: totals below were summed over only the latest 200.
        withSchemaFallback(
          "sales.project",
          () => fetchAll<Sale>(() => (supabase as any)
            .from("sales")
            .select("id,invoice_no,created_at,total,paid,due,status,project")
            .eq("owner_id", id)
            .order("created_at", { ascending: false })
            .order("id")),
          () => fetchAll<Sale>(() => supabase
            .from("sales")
            .select("id,invoice_no,created_at,total,paid,due,status")
            .eq("owner_id", id)
            .order("created_at", { ascending: false })
            .order("id")),
        ).then((data) => ({ data, error: null })),
        supabase
          .from("appointments")
          .select("id,scheduled_at,status,reason,pet_id,doctor:doctors(full_name)")
          .eq("owner_id", id)
          .gte("scheduled_at", new Date().toISOString())
          .order("scheduled_at", { ascending: true })
          .limit(20),
        supabase.from("pets").select("id,name,species").eq("owner_id", id).limit(50),
      ]);
      if (ownerRes.error) throw ownerRes.error;
      return {
        owner: ownerRes.data,
        sales: (salesRes.data ?? []) as Sale[],
        appointments: (apptRes.data ?? []) as any[],
        pets: (petsRes.data ?? []) as any[],
      };
    },
  });

  const ownerPhone = data?.owner?.phone ?? null;
  const { data: purchase } = useQuery({
    queryKey: ["customer-purchase-stats", id, ownerPhone],
    enabled: !!data?.owner,
    queryFn: () => fetchCustomerProfileStats(id, ownerPhone),
  });

  const { data: creditBalance = 0 } = useQuery({
    queryKey: ["credit-balance", id],
    queryFn: async () => {
      const { data, error } = await (supabase.rpc as any)("customer_credit_balance", { _owner_id: id });
      if (error) return 0;
      return Number(data) || 0;
    },
  });

  const qc = useQueryClient();
  const refetchAll = () => {
    refetch();
    qc.invalidateQueries({ queryKey: ["customer-ledger", id] });
    qc.invalidateQueries({ queryKey: ["customer-timeline", id] });
    qc.invalidateQueries({ queryKey: ["customers-ledger"] });
    qc.invalidateQueries({ queryKey: ["customer-purchase-stats", id] });
  };

  const owner = data?.owner;
  const sales = data?.sales ?? [];
  // Items of every invoice: shown under each invoice and in the Products tab.
  const itemsQ = useCustomerItems(id);
  const bySale = useMemo(() => itemsBySale(itemsQ.data), [itemsQ.data]);
  const [openSale, setOpenSale] = useState<string | null>(null);

  const totals = useMemo(() => {
    const active = sales.filter((s) => s.status !== "void");
    return {
      due: active.reduce((a, s) => a + Number(s.due), 0),
      // Each business keeps its own due.
      dueBy: Object.fromEntries(PROJECTS.map((p) => [p.key, active.filter((s) => asProject(s.project) === p.key).reduce((a, s) => a + Number(s.due), 0)])) as Record<string, number>,
      hasSs: active.some((s) => asProject(s.project) === "ss"),
      paid: active.reduce((a, s) => a + Number(s.paid), 0),
      // value after returns (gross total overstated returned invoices)
      billed: active.reduce((a, s) => a + Number(s.paid) + Number(s.due), 0),
      count: active.length,
    };
  }, [sales]);

  const petName = (pid: string | null) => data?.pets.find((p) => p.id === pid)?.name ?? "—";

  if (isLoading) return <div className="p-6 text-muted-foreground">Loading…</div>;
  if (!owner) return <div className="p-6 text-muted-foreground">Customer not found.</div>;

  return (
    <div className="p-0 sm:p-2">
      <PageHeader
        title={owner.full_name}
        description="Customer profile — dues, payments, invoices and upcoming appointments"
        icon={User}
        actions={
          <div className="flex gap-2">
            <Button variant="outline" size="sm" asChild>
              <Link to="/receivables"><ArrowLeft className="h-4 w-4" /> All customers</Link>
            </Button>
            <Button variant="outline" size="sm" onClick={() => refetch()}>
              <RotateCcw className="h-4 w-4" /> Refresh
            </Button>
            <Button size="sm" variant="secondary" onClick={() => setPayOpen(true)}>
              <HandCoins className="h-4 w-4" /> Receive payment
            </Button>
            <Button size="sm" onClick={() => setEditOpen(true)}>
              <Pencil className="h-4 w-4" /> Edit
            </Button>
          </div>
        }
      />

      <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-6">
        <Card><CardContent className="p-4"><div className="text-xs text-muted-foreground">Current due</div><div className={`text-xl sm:text-2xl font-semibold ${totals.due > 0 ? "text-destructive" : ""}`}>{fmt(totals.due)}</div>
          {totals.hasSs && (
            <div className="mt-1 space-y-0.5 text-xs">
              {PROJECTS.map((p) => (
                <div key={p.key} className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 text-muted-foreground"><span className="h-1.5 w-1.5 rounded-full" style={{ background: p.tone }} />{p.label}</span>
                  <span className="tabular-nums">{fmt(totals.dueBy[p.key] ?? 0)}</span>
                </div>
              ))}
            </div>
          )}
          {creditBalance > 0.004 && (
            <div className="mt-1 flex items-center justify-between gap-2 text-xs text-emerald-700">
              <span>Store credit</span><span className="tabular-nums font-medium">{fmt(creditBalance)}</span>
            </div>
          )}
        </CardContent></Card>
        <Card><CardContent className="p-4"><div className="text-xs text-muted-foreground">Total paid</div><div className="text-xl sm:text-2xl font-semibold text-emerald-600">{fmt(totals.paid)}</div></CardContent></Card>
        <Card><CardContent className="p-4"><div className="text-xs text-muted-foreground">Lifetime billed</div><div className="text-xl sm:text-2xl font-semibold">{fmt(totals.billed)}</div></CardContent></Card>
        <Card><CardContent className="p-4"><div className="text-xs text-muted-foreground">Invoices</div><div className="text-xl sm:text-2xl font-semibold">{totals.count}</div></CardContent></Card>
      </div>

      <Card className="mb-6">
        <CardHeader className="pb-2">
          <CardTitle className="text-base flex items-center gap-2">
            <Repeat className="h-4 w-4" /> Purchase behaviour
            {purchase && (
              <Badge variant={purchase.type === "new" ? "default" : "secondary"} className="ml-1 capitalize">
                {purchase.type} customer
              </Badge>
            )}
          </CardTitle>
        </CardHeader>
        <CardContent>
          {!purchase ? (
            <div className="text-sm text-muted-foreground">No purchases recorded yet — this customer will count as new on their first sale.</div>
          ) : (
            <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
              <div className="rounded-lg border p-3">
                <div className="text-xs text-muted-foreground">First purchase</div>
                <div className="text-sm font-medium">{format(new Date(purchase.firstPurchase), "dd MMM yyyy")}</div>
              </div>
              <div className="rounded-lg border p-3">
                <div className="text-xs text-muted-foreground">Last purchase</div>
                <div className="text-sm font-medium">{format(new Date(purchase.lastPurchase), "dd MMM yyyy")}</div>
                <div className="text-[11px] text-muted-foreground">{daysSince(purchase.lastPurchase)} days ago</div>
              </div>
              <div className="rounded-lg border p-3">
                <div className="text-xs text-muted-foreground">Total orders</div>
                <div className="text-sm font-medium">{purchase.orders}</div>
              </div>
              <div className="rounded-lg border p-3">
                <div className="text-xs text-muted-foreground">Total purchase amount</div>
                <div className="text-sm font-medium">{fmt(purchase.amount)}</div>
              </div>
              <div className="rounded-lg border p-3">
                <div className="text-xs text-muted-foreground">Returned after</div>
                <div className="text-sm font-medium">{purchase.gapDays === null ? "—" : `${purchase.gapDays} days`}</div>
                <div className="text-[11px] text-muted-foreground">gap between last two purchases</div>
              </div>
            </div>
          )}
          {purchase && purchase.linkedAccounts > 1 && (
            <div className="mt-3 text-xs text-muted-foreground">
              Merged history from {purchase.linkedAccounts} accounts sharing this mobile number.
            </div>
          )}
        </CardContent>
      </Card>

      <div className="grid lg:grid-cols-3 gap-4 mb-6">
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-base">Contact</CardTitle></CardHeader>
          <CardContent className="space-y-2 text-sm">
            <div className="flex items-center gap-2"><Phone className="h-4 w-4 text-muted-foreground" /> {owner.phone || "—"}</div>
            <div className="flex items-center gap-2"><span className="text-muted-foreground">Gender:</span> <span className="capitalize">{owner.gender || "—"}</span></div>
            <div className="flex items-center gap-2"><Mail className="h-4 w-4 text-muted-foreground" /> {owner.email || "—"}</div>
            <div className="flex items-center gap-2"><MapPin className="h-4 w-4 text-muted-foreground" /> {owner.address || "—"}</div>
            <DeliveryRiskBadge phone={owner.phone} />
            {owner.notes && <div className="text-xs text-muted-foreground pt-1">{owner.notes}</div>}
            <div className="flex flex-wrap gap-1 pt-2">
              {(data?.pets ?? []).map((p) => (
                <Badge key={p.id} variant="secondary">{p.name} · {p.species}</Badge>
              ))}
            </div>
          </CardContent>
        </Card>

        <Card className="lg:col-span-2">
          <CardHeader className="pb-2">
            <CardTitle className="text-base flex items-center gap-2"><CalendarClock className="h-4 w-4" /> Upcoming appointments</CardTitle>
          </CardHeader>
          <CardContent className="p-0">
            {(data?.appointments ?? []).length === 0 ? (
              <div className="p-4 text-sm text-muted-foreground">No upcoming appointments.</div>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>When</TableHead>
                    <TableHead>Pet</TableHead>
                    <TableHead>Doctor</TableHead>
                    <TableHead>Reason</TableHead>
                    <TableHead className="text-right">Status</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(data?.appointments ?? []).map((a) => (
                    <TableRow key={a.id}>
                      <TableCell className="whitespace-nowrap">{format(new Date(a.scheduled_at), "dd MMM yyyy, hh:mm a")}</TableCell>
                      <TableCell>{petName(a.pet_id)}</TableCell>
                      <TableCell>{a.doctor?.full_name ?? "—"}</TableCell>
                      <TableCell className="max-w-[220px] truncate">{a.reason ?? "—"}</TableCell>
                      <TableCell className="text-right"><Badge variant="secondary">{a.status}</Badge></TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      </div>

      <Tabs defaultValue="invoices">
        <TabsList>
          <TabsTrigger value="invoices">Invoices</TabsTrigger>
          <TabsTrigger value="products">Products</TabsTrigger>
          <TabsTrigger value="ledger">Ledger</TabsTrigger>
          <TabsTrigger value="timeline">History timeline</TabsTrigger>
        </TabsList>

        <TabsContent value="invoices" className="pt-3">
          <Card>
            <CardContent className="p-0">
              {sales.length === 0 ? (
                <div className="p-6 text-sm text-muted-foreground text-center">This customer has no invoices.</div>
              ) : (
                <>
                {/* Phones: compact list */}
                <ul className="divide-y md:hidden">
                  {sales.slice(0, 50).map((s) => (
                    <li key={s.id} className="px-3 py-2.5">
                    <div className="flex items-center gap-3">
                      <button type="button" className="min-w-0 flex-1 text-left" aria-expanded={openSale === s.id}
                        onClick={() => setOpenSale((v) => (v === s.id ? null : s.id))}>
                        <p className="truncate text-sm font-medium">
                          {s.invoice_no.replace(/^INV-\d{6}-/, "#")}
                          {s.status !== "completed" && <span className="ml-1.5 text-[11px] font-normal capitalize text-muted-foreground">{s.status === "void" ? "cancelled" : s.status.replace("_", " ")}</span>}
                        </p>
                        <p className="text-xs text-muted-foreground">{format(new Date(s.created_at), "dd MMM yyyy, hh:mm a")}</p>
                        <ItemsSummary items={bySale.get(s.id)} max={2} />
                      </button>
                      <div className="shrink-0 text-right">
                        <p className="text-sm font-semibold tabular-nums">{fmt(Number(s.total))}</p>
                        {Number(s.due) > 0 && <p className="text-xs text-destructive tabular-nums">Due {fmt(Number(s.due))}</p>}
                      </div>
                      {Number(s.due) > 0 && s.status !== "void" && (
                        <Button size="sm" variant="outline" className="h-9 shrink-0" onClick={() => setDueSale(s)}>
                          <Wallet className="h-4 w-4" />
                        </Button>
                      )}
                    </div>
                    {openSale === s.id && bySale.get(s.id) && (
                      <div className="mt-2 rounded-md bg-muted/40 p-2"><ItemsTable items={bySale.get(s.id)!} /></div>
                    )}
                    </li>
                  ))}
                </ul>
                <div className="hidden md:block">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Invoice</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead className="text-right">Total</TableHead>
                      <TableHead className="text-right">Paid</TableHead>
                      <TableHead className="text-right">Due</TableHead>
                      <TableHead className="text-right">Action</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {sales.slice(0, 50).map((s) => (
                      <Fragment key={s.id}>
                      <TableRow className="cursor-pointer" onClick={() => setOpenSale((v) => (v === s.id ? null : s.id))}>
                        <TableCell className="max-w-[28rem]">
                          <div className="flex items-center gap-1 font-medium">
                            {openSale === s.id ? <ChevronDown className="h-3.5 w-3.5 shrink-0" /> : <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />}
                            {s.invoice_no}
                            {totals.hasSs && <span className="ml-1.5 text-[10px] font-normal text-muted-foreground">{projectLabel(s.project)}</span>}
                          </div>
                          <div className="text-xs text-muted-foreground">{format(new Date(s.created_at), "dd MMM yyyy, hh:mm a")}</div>
                          <ItemsSummary items={bySale.get(s.id)} />
                        </TableCell>
                        <TableCell>
                          <Badge variant="secondary" className={s.status === "void" ? "line-through text-destructive" : ""}>
                            {s.status.replace("_", " ")}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-right tabular-nums">{fmt(Number(s.total))}</TableCell>
                        <TableCell className="text-right tabular-nums text-emerald-600">{fmt(Number(s.paid))}</TableCell>
                        <TableCell className="text-right tabular-nums text-destructive">{Number(s.due) > 0 ? fmt(Number(s.due)) : "—"}</TableCell>
                        <TableCell className="text-right">
                          {Number(s.due) > 0 && s.status !== "void" && (
                            <Button size="sm" variant="outline" onClick={(e) => { e.stopPropagation(); setDueSale(s); }}>
                              <Wallet className="h-4 w-4" /> Collect
                            </Button>
                          )}
                        </TableCell>
                      </TableRow>
                      {openSale === s.id && (
                        <TableRow className="bg-muted/30 hover:bg-muted/30">
                          <TableCell colSpan={6} className="py-2">
                            {bySale.get(s.id) ? <ItemsTable items={bySale.get(s.id)!} /> : <p className="text-xs text-muted-foreground">{itemsQ.isLoading ? "Loading…" : "No items."}</p>}
                          </TableCell>
                        </TableRow>
                      )}
                      </Fragment>
                    ))}
                  </TableBody>
                </Table>
                </div>
                </>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="products" className="pt-3">
          <CustomerProductsTab items={itemsQ.data} loading={itemsQ.isLoading} />
        </TabsContent>

        <TabsContent value="ledger" className="pt-3">
          <CustomerLedger ownerId={owner.id} customerName={owner.full_name} customerPhone={owner.phone} />
        </TabsContent>

        <TabsContent value="timeline" className="pt-3">
          <CustomerTimeline ownerId={owner.id} />
        </TabsContent>
      </Tabs>

      <CustomerPaymentDialog
        open={payOpen}
        onOpenChange={setPayOpen}
        customerName={owner.full_name}
        invoices={sales
          .filter((s) => s.status !== "void" && Number(s.due) > 0)
          .map((s) => ({ id: s.id, invoice_no: s.invoice_no, due: Number(s.due), created_at: s.created_at, project: asProject(s.project) }))}
        onRecorded={() => refetchAll()}
      />

      <CustomerEditDialog
        customer={owner as any}
        open={editOpen}
        onOpenChange={setEditOpen}
        onSaved={() => refetch()}
      />

      <CollectDueDialog
        sale={dueSale ? { id: dueSale.id, invoice_no: dueSale.invoice_no, due: Number(dueSale.due), owner: { full_name: owner.full_name } } : null}
        open={!!dueSale}
        onOpenChange={(o) => !o && setDueSale(null)}
        onCollected={() => { setDueSale(null); refetchAll(); }}
      />
    </div>
  );
}
