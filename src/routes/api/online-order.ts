import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { buildHeldItems, normalizeBdPhone } from "@/lib/online-order";

/**
 * Website → POS: a dibedex.com order arrives here and becomes a Pending Bill
 * (held bill, channel "online", project "ss") that staff resume at the POS.
 * No sale, stock or money moves at this stage.
 *
 * Auth: Bearer ONLINE_ORDER_SECRET (same value set on the website project).
 * Idempotent on (source, external_ref) — resending the same order returns
 * the existing pending bill instead of creating a duplicate.
 * Needs SUPABASE_SERVICE_ROLE_KEY (server only) and the online-order
 * migration (held_bills.source / external_ref / delivery_* columns).
 */
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const Payload = z.object({
  source: z.string().trim().min(1).max(60),
  external_ref: z.string().trim().min(1).max(120),
  customer: z.object({
    name: z.string().trim().min(1).max(120),
    phone: z.string().trim().min(6).max(25),
    address: z.string().trim().max(600).optional().nullable(),
  }),
  items: z
    .array(
      z.object({
        key: z.string().trim().min(1).max(100),
        name: z.string().trim().min(1).max(200),
        detail: z.string().trim().max(200).optional().nullable(),
        qty: z.number().int().min(1).max(100),
        unit_price: z.number().min(0).max(1_000_000),
      }),
    )
    .min(1)
    .max(50),
  delivery_charge: z.number().min(0).max(100_000).default(0),
  total: z.number().min(0).max(10_000_000).optional().nullable(),
  note: z.string().trim().max(600).optional().nullable(),
});

export const Route = createFileRoute("/api/online-order")({
  server: {
    handlers: {
      GET: async () => json({ status: "ok", message: "Online order ingest. Use POST." }),
      POST: async ({ request }) => {
        const expected = process.env["ONLINE_ORDER_SECRET"];
        if (!expected) return json({ status: "error", message: "Online order ingest is not configured" }, 503);
        const token = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
        if (!token || token !== expected) return json({ status: "error", message: "Unauthorized" }, 401);

        let raw: unknown;
        try {
          raw = await request.json();
        } catch {
          return json({ status: "error", message: "Invalid JSON" }, 400);
        }
        const parsed = Payload.safeParse(raw);
        if (!parsed.success) {
          return json({ status: "error", message: "Invalid payload", issues: parsed.error.issues.map((i) => i.path.join(".")) }, 400);
        }
        const data = parsed.data;
        const phone = normalizeBdPhone(data.customer.phone);
        if (!phone) return json({ status: "error", message: "Invalid phone number" }, 400);

        try {
          const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
          const db = supabaseAdmin as any;

          // Idempotency: same website order → same pending bill.
          const { data: existing } = await db
            .from("held_bills")
            .select("id,bill_no,status")
            .eq("source", data.source)
            .eq("external_ref", data.external_ref)
            .maybeSingle();
          if (existing) {
            return json({ status: "success", duplicate: true, held_bill_id: existing.id, bill_no: existing.bill_no });
          }

          // Customer: find by phone (any stored format), else create for Sasthya Seba.
          let ownerId: string | null = null;
          const { data: candidates } = await db
            .from("pet_owners")
            .select("id,full_name,phone,address,business")
            .ilike("phone", `%${phone.slice(-9)}%`)
            .limit(20);
          const found = (candidates ?? []).find((c: any) => normalizeBdPhone(c.phone ?? "") === phone);
          if (found) {
            ownerId = found.id;
            const patch: Record<string, unknown> = {};
            if (found.business === "pcv") patch.business = "both";
            if (!found.address && data.customer.address) patch.address = data.customer.address;
            if (Object.keys(patch).length > 0) await db.from("pet_owners").update(patch).eq("id", found.id);
          } else {
            const { data: created, error: custErr } = await db
              .from("pet_owners")
              .insert({
                full_name: data.customer.name,
                phone,
                address: data.customer.address ?? null,
                business: "ss",
                notes: `${data.source} online order`,
              })
              .select("id")
              .single();
            if (custErr) throw new Error(custErr.message);
            ownerId = created.id;
          }

          // Map items to Sasthya Seba products; unmapped lines stay clearly marked.
          const { data: products } = await db
            .from("products")
            .select("id,name,sku,barcode")
            .eq("project", "ss")
            .eq("is_active", true)
            .limit(2000);
          const built = buildHeldItems(
            { ...data, customer: { ...data.customer, phone } },
            products ?? [],
          );

          const noteParts = [
            `${data.source} online order ${data.external_ref}`,
            data.customer.address ? `Address: ${data.customer.address}` : null,
            data.note ? `Note: ${data.note}` : null,
            built.unmapped.length > 0
              ? `⚠ POS product not matched: ${built.unmapped.join(", ")} — add the correct product at POS`
              : null,
          ].filter(Boolean);

          let lastError: any = null;
          for (let attempt = 0; attempt < 5; attempt++) {
            const { data: billNo, error: noErr } = await db.rpc("next_held_bill_no");
            if (noErr) throw new Error(noErr.message);
            const { data: bill, error } = await db
              .from("held_bills")
              .insert({
                bill_no: billNo,
                owner_id: ownerId,
                customer_name: data.customer.name,
                customer_phone: phone,
                items: built.items,
                subtotal: built.subtotal,
                discount: 0,
                total: built.total,
                note: noteParts.join(" · "),
                channel: "online",
                status: "pending",
                project: "ss",
                source: data.source,
                external_ref: data.external_ref,
                delivery_charge: data.delivery_charge || 0,
                delivery_address: data.customer.address ?? null,
              })
              .select("id,bill_no")
              .single();
            if (!error) {
              return json({
                status: "success",
                duplicate: false,
                held_bill_id: bill.id,
                bill_no: bill.bill_no,
                unmapped: built.unmapped,
              });
            }
            lastError = error;
            if (error.code === "23505") {
              // Either bill_no raced (retry) or the same order landed twice (duplicate).
              const { data: raced } = await db
                .from("held_bills")
                .select("id,bill_no")
                .eq("source", data.source)
                .eq("external_ref", data.external_ref)
                .maybeSingle();
              if (raced) {
                return json({ status: "success", duplicate: true, held_bill_id: raced.id, bill_no: raced.bill_no });
              }
              continue;
            }
            throw new Error(error.message);
          }
          throw new Error(lastError?.message ?? "Could not create pending bill");
        } catch (e: any) {
          return json({ status: "error", message: e?.message ?? "Server error" }, 500);
        }
      },
    },
  },
});
