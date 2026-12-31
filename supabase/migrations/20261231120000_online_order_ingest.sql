-- Online order ingest (dibedex.com → POS Pending Bills), Phase 1.
-- A website order becomes a held/pending bill (channel 'online', project 'ss').
-- source + external_ref make ingest idempotent: the same website order can
-- never create two pending bills. delivery_charge / delivery_address keep the
-- website delivery details visible to staff (the charge also appears as a
-- "Delivery charge" line inside items, so totals match the website total).
-- Safe to run more than once. No new anon access: held_bills RLS stays
-- staff-only; the ingest route writes with the service role after checking
-- the ONLINE_ORDER_SECRET bearer token.

ALTER TABLE public.held_bills ADD COLUMN IF NOT EXISTS source text;
ALTER TABLE public.held_bills ADD COLUMN IF NOT EXISTS external_ref text;
ALTER TABLE public.held_bills ADD COLUMN IF NOT EXISTS delivery_charge numeric NOT NULL DEFAULT 0;
ALTER TABLE public.held_bills ADD COLUMN IF NOT EXISTS delivery_address text;

CREATE UNIQUE INDEX IF NOT EXISTS ux_held_bills_source_external_ref
  ON public.held_bills (source, external_ref)
  WHERE external_ref IS NOT NULL;
