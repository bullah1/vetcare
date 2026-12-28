-- Partial goods receipt. A purchase can be paid in full while its goods arrive in
-- parts (for example 1 carton today, 1 carton tomorrow). Each line tracks how many
-- units have been received; stock is added only for the units that arrived.
-- Pending purchases keep their payment and due exactly as before.
-- Safe to run more than once.

ALTER TABLE public.purchase_invoice_items ADD COLUMN IF NOT EXISTS received_qty numeric(12,2) NOT NULL DEFAULT 0;

-- Lines of purchases that are already received count as fully received.
UPDATE public.purchase_invoice_items i
  SET received_qty = i.quantity
  FROM public.purchase_invoices p
  WHERE p.id = i.invoice_id AND NOT COALESCE(p.pending_receipt, false) AND i.received_qty = 0;

-- Stock for one line's units (no_stock lines only record the cost).
CREATE OR REPLACE FUNCTION public.receive_line_units(_item_id uuid, _qty numeric)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE _item record; _inv record; _cost numeric; _batch_id uuid;
BEGIN
  SELECT * INTO _item FROM public.purchase_invoice_items WHERE id = _item_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'purchase line not found'; END IF;
  SELECT * INTO _inv FROM public.purchase_invoices WHERE id = _item.invoice_id;
  IF _qty IS NULL OR _qty <= 0 THEN RETURN; END IF;
  IF _qty > _item.quantity - _item.received_qty + 0.0001 THEN
    RAISE EXCEPTION 'Only % left to receive for %', _item.quantity - _item.received_qty, _item.name;
  END IF;

  _cost := round(COALESCE(_item.landed_cost, _item.purchase_price), 4);
  IF _item.no_stock THEN
    UPDATE public.products SET purchase_price = _cost WHERE id = _item.product_id;
  ELSE
    INSERT INTO public.stock_batches(product_id, supplier_id, batch_no, quantity, received_quantity, purchase_price, expiry_date, notes)
    VALUES (_item.product_id, _inv.supplier_id, _item.batch_no, _qty, _qty, _cost,
            _item.expiry_date, 'Invoice ' || _inv.invoice_no)
    RETURNING id INTO _batch_id;
    UPDATE public.purchase_invoice_items SET batch_id = COALESCE(batch_id, _batch_id) WHERE id = _item.id;
    PERFORM public.cost_stock_in(_item.product_id, _qty, _cost, 'purchase_receive', _inv.invoice_no);
  END IF;
  UPDATE public.purchase_invoice_items SET received_qty = received_qty + _qty WHERE id = _item.id;
END;
$function$;

REVOKE ALL ON FUNCTION public.receive_line_units(uuid, numeric) FROM PUBLIC, anon, authenticated;

-- Receive some units now. _lines = [{"item_id": "...", "qty": 12}, ...]
-- The purchase becomes "received" only when every line has all its units.
CREATE OR REPLACE FUNCTION public.receive_purchase_lines(_invoice_id uuid, _received_by_name text, _lines jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE _inv record; _l jsonb; _open int;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'auth required'; END IF;
  IF NOT public.is_staff(auth.uid()) THEN RAISE EXCEPTION 'not authorized'; END IF;
  IF NULLIF(btrim(_received_by_name), '') IS NULL THEN RAISE EXCEPTION 'Enter the name of the person who received the goods.'; END IF;
  IF jsonb_typeof(_lines) <> 'array' OR jsonb_array_length(_lines) = 0 THEN RAISE EXCEPTION 'Enter the quantity received.'; END IF;

  SELECT * INTO _inv FROM public.purchase_invoices WHERE id = _invoice_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'invoice not found'; END IF;
  IF NOT COALESCE(_inv.pending_receipt, false) THEN RAISE EXCEPTION 'This purchase is already fully received.'; END IF;

  FOR _l IN SELECT * FROM jsonb_array_elements(_lines) LOOP
    PERFORM public.receive_line_units((_l->>'item_id')::uuid, COALESCE((_l->>'qty')::numeric, 0));
  END LOOP;

  SELECT count(*) INTO _open FROM public.purchase_invoice_items
    WHERE invoice_id = _invoice_id AND received_qty < quantity - 0.0001;
  IF _open = 0 THEN
    UPDATE public.purchase_invoices
      SET pending_receipt = false, received_at = now(), received_by = auth.uid(), received_by_name = btrim(_received_by_name)
      WHERE id = _invoice_id;
  ELSE
    UPDATE public.purchase_invoices SET received_by_name = btrim(_received_by_name) WHERE id = _invoice_id;
  END IF;

  RETURN jsonb_build_object('invoice_no', _inv.invoice_no, 'fully_received', _open = 0, 'open_lines', _open);
END;
$function$;

REVOKE ALL ON FUNCTION public.receive_purchase_lines(uuid, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.receive_purchase_lines(uuid, text, jsonb) TO authenticated;

-- "Stock received" for everything that is still open (keeps the old one-button flow).
CREATE OR REPLACE FUNCTION public.receive_purchase_invoice(_invoice_id uuid, _received_by_name text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE _lines jsonb;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'auth required'; END IF;
  IF NOT public.is_staff(auth.uid()) THEN RAISE EXCEPTION 'not authorized'; END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('item_id', id, 'qty', quantity - received_qty)), '[]'::jsonb)
    INTO _lines FROM public.purchase_invoice_items
    WHERE invoice_id = _invoice_id AND quantity - received_qty > 0.0001;
  IF _lines = '[]'::jsonb THEN
    UPDATE public.purchase_invoices SET pending_receipt = false, received_at = now(), received_by = auth.uid(),
      received_by_name = btrim(_received_by_name) WHERE id = _invoice_id AND pending_receipt;
    RETURN jsonb_build_object('received', true);
  END IF;
  RETURN public.receive_purchase_lines(_invoice_id, _received_by_name, _lines);
END;
$function$;

-- A line that already has received units cannot be removed while the purchase is
-- still partly received (that would leave stock and the bill out of step).
CREATE OR REPLACE FUNCTION public.trg_purchase_item_partial_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
BEGIN
  IF OLD.received_qty > 0.0001 AND EXISTS (
       SELECT 1 FROM public.purchase_invoices p WHERE p.id = OLD.invoice_id AND COALESCE(p.pending_receipt, false)) THEN
    RAISE EXCEPTION 'Some goods of this purchase are already received. Finish receiving it before editing or deleting.';
  END IF;
  RETURN OLD;
END;
$function$;

DROP TRIGGER IF EXISTS purchase_item_partial_guard ON public.purchase_invoice_items;
CREATE TRIGGER purchase_item_partial_guard BEFORE DELETE ON public.purchase_invoice_items
  FOR EACH ROW EXECUTE FUNCTION public.trg_purchase_item_partial_guard();

NOTIFY pgrst, 'reload schema';
