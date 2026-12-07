-- Purchase edit: any day (admin). Lines whose product has been sold since the stock
-- came in are locked (must stay as they were) and are kept untouched, so editing the
-- rest never moves sold stock. New lines are stocked in before old ones come out, so
-- the no-negative-stock guard is never tripped by the edit itself.
CREATE OR REPLACE FUNCTION public.update_purchase_invoice(_invoice_id uuid, _supplier_id uuid, _supplier_invoice_no text, _invoice_date date, _items jsonb, _discount numeric DEFAULT 0, _vat numeric DEFAULT 0, _freight numeric DEFAULT 0, _notes text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _inv record; _old record; _l record; _bad text;
  _subtotal numeric := 0; _total numeric; _due numeric; _status text; _batch_id uuid; _product_name text; _stock_only boolean;
  _pend boolean; _since timestamptz; _sold uuid[] := '{}'; _old_ids uuid[];
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'auth required'; END IF;
  IF NOT public.has_role(auth.uid(), 'admin') THEN RAISE EXCEPTION 'Only an admin can edit a purchase'; END IF;
  IF jsonb_array_length(COALESCE(_items, '[]'::jsonb)) = 0 THEN RAISE EXCEPTION 'no items'; END IF;

  SELECT * INTO _inv FROM public.purchase_invoices WHERE id = _invoice_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'invoice not found'; END IF;
  _pend := COALESCE(_inv.pending_receipt, false);
  _stock_only := COALESCE(_inv.stock_only, false);

  IF EXISTS (SELECT 1 FROM public.purchase_returns WHERE invoice_id = _invoice_id)
     OR EXISTS (SELECT 1 FROM public.purchase_invoice_items WHERE invoice_id = _invoice_id AND returned_quantity > 0) THEN
    RAISE EXCEPTION 'This purchase has a return, so it cannot be edited.';
  END IF;

  -- Products of this purchase sold since its stock came in: their lines are locked.
  IF NOT _pend THEN
    _since := COALESCE(_inv.received_at, _inv.created_at);
    SELECT COALESCE(array_agg(DISTINCT pi.product_id), '{}') INTO _sold
    FROM public.purchase_invoice_items pi
    WHERE pi.invoice_id = _invoice_id AND NOT pi.no_stock
      AND EXISTS (SELECT 1 FROM public.sale_items si JOIN public.sales s ON s.id = si.sale_id
                  WHERE si.product_id = pi.product_id AND s.created_at > _since
                    AND s.status::text NOT IN ('void', 'cancelled'));

    -- A locked product must come back exactly as it was (same quantity and price).
    SELECT string_agg(DISTINCT p.name, ', ') INTO _bad
    FROM unnest(_sold) AS sp(pid)
    JOIN public.products p ON p.id = sp.pid
    LEFT JOIN (SELECT product_id, SUM(quantity) q, SUM(line_total) t FROM public.purchase_invoice_items
               WHERE invoice_id = _invoice_id GROUP BY product_id) o ON o.product_id = sp.pid
    LEFT JOIN (SELECT product_id, SUM(qty) q, SUM(line_total) t FROM public.purchase_lines(_items, _freight)
               GROUP BY product_id) n ON n.product_id = sp.pid
    WHERE n.product_id IS NULL OR abs(o.q - n.q) > 0.0005 OR abs(o.t - n.t) > 0.005;
    IF _bad IS NOT NULL THEN
      RAISE EXCEPTION 'Already sold since this purchase, so these lines cannot be changed or removed: %', _bad;
    END IF;

    -- Lowering a line below what is left on the shelf is not possible.
    SELECT string_agg(p.name, ', ') INTO _bad
    FROM (
      SELECT pid, SUM(q) AS delta FROM (
        SELECT product_id AS pid, -quantity AS q FROM public.purchase_invoice_items WHERE invoice_id = _invoice_id AND NOT no_stock
        UNION ALL
        SELECT product_id, qty FROM public.purchase_lines(_items, _freight) WHERE NOT no_stock
      ) t GROUP BY pid
    ) d JOIN public.products p ON p.id = d.pid
    WHERE COALESCE(p.stock_quantity, 0) + d.delta < 0;
    IF _bad IS NOT NULL THEN
      RAISE EXCEPTION 'Cannot lower % that much: some of that stock is already sold.', _bad;
    END IF;
  END IF;

  SELECT COALESCE(array_agg(id), '{}') INTO _old_ids FROM public.purchase_invoice_items
  WHERE invoice_id = _invoice_id AND NOT (product_id = ANY(_sold));

  IF NOT _stock_only AND _inv.supplier_id IS NOT NULL AND _inv.due > 0 THEN
    UPDATE public.suppliers SET balance_due = COALESCE(balance_due,0) - _inv.due WHERE id = _inv.supplier_id;
  END IF;

  -- 1) New / changed lines in (locked lines stay as they are).
  FOR _l IN SELECT * FROM public.purchase_lines(_items, _freight) LOOP
    IF _l.qty IS NULL OR _l.qty <= 0 THEN RAISE EXCEPTION 'quantity must be above 0'; END IF;
    _subtotal := _subtotal + _l.line_total;
    CONTINUE WHEN _l.product_id = ANY(_sold);
    _batch_id := NULL;
    IF _pend THEN
      NULL;
    ELSIF _l.no_stock THEN
      UPDATE public.products SET purchase_price = round(_l.landed, 4) WHERE id = _l.product_id;
    ELSE
      INSERT INTO public.stock_batches(product_id, supplier_id, batch_no, quantity, received_quantity, purchase_price, expiry_date, notes)
      VALUES (_l.product_id, _supplier_id, NULLIF(_l.item->>'batch_no',''), _l.qty, _l.qty, round(_l.landed, 4),
              NULLIF(_l.item->>'expiry_date','')::date, 'Invoice ' || _inv.invoice_no)
      RETURNING id INTO _batch_id;
      PERFORM public.cost_stock_in(_l.product_id, _l.qty, _l.landed, 'purchase_edit', _inv.invoice_no);
    END IF;
    UPDATE public.products
      SET selling_price = CASE WHEN NULLIF(_l.item->>'new_selling_price','') IS NOT NULL
                               THEN (_l.item->>'new_selling_price')::numeric ELSE selling_price END
      WHERE id = _l.product_id
      RETURNING name INTO _product_name;
    INSERT INTO public.purchase_invoice_items(invoice_id, product_id, name, quantity, purchase_price, discount, line_total,
      batch_no, expiry_date, batch_id, no_stock, freight_share, landed_cost, freight_fixed)
    VALUES (_invoice_id, _l.product_id, COALESCE(_product_name, _l.item->>'name'), _l.qty, _l.price, _l.disc, _l.line_total,
            NULLIF(_l.item->>'batch_no',''), NULLIF(_l.item->>'expiry_date','')::date, _batch_id,
            _l.no_stock, _l.share, round(_l.landed, 4), _l.fixed);
  END LOOP;

  -- 2) Old (unlocked) lines out.
  FOR _old IN SELECT * FROM public.purchase_invoice_items WHERE id = ANY(_old_ids) LOOP
    IF NOT _old.no_stock AND NOT _pend THEN
      PERFORM public.cost_stock_out(_old.product_id, _old.quantity, COALESCE(_old.landed_cost, _old.purchase_price), 'purchase_edit', _inv.invoice_no);
    END IF;
    IF _old.batch_id IS NOT NULL THEN DELETE FROM public.stock_batches WHERE id = _old.batch_id; END IF;
  END LOOP;
  DELETE FROM public.purchase_invoice_items WHERE id = ANY(_old_ids);

  _total := _subtotal - COALESCE(_discount,0) + COALESCE(_vat,0) + COALESCE(_freight,0);
  IF _stock_only THEN
    _due := 0; _status := 'stock';
  ELSE
    _due := GREATEST(_total - _inv.paid, 0);
    _status := CASE WHEN _due <= 0 AND _total > 0 THEN 'paid' ELSE 'posted' END;
    IF _supplier_id IS NOT NULL AND _due > 0 THEN
      UPDATE public.suppliers SET balance_due = COALESCE(balance_due,0) + _due WHERE id = _supplier_id;
    END IF;
  END IF;

  UPDATE public.purchase_invoices
    SET supplier_id = _supplier_id, supplier_invoice_no = _supplier_invoice_no,
        invoice_date = COALESCE(_invoice_date, invoice_date),
        subtotal = _subtotal, discount = COALESCE(_discount,0), vat = COALESCE(_vat,0), freight = COALESCE(_freight,0),
        total = _total, due = _due, status = _status, notes = _notes
    WHERE id = _invoice_id;

  RETURN jsonb_build_object('invoice_id', _invoice_id, 'invoice_no', _inv.invoice_no, 'total', _total, 'due', _due, 'status', _status);
END;
$function$;

-- Which products of a purchase were sold since its stock came in (for the edit screen).
CREATE OR REPLACE FUNCTION public.purchase_sold_products(_invoice_id uuid)
 RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT DISTINCT pi.product_id
  FROM public.purchase_invoices inv
  JOIN public.purchase_invoice_items pi ON pi.invoice_id = inv.id
  WHERE inv.id = _invoice_id AND auth.uid() IS NOT NULL AND NOT COALESCE(inv.pending_receipt, false) AND NOT pi.no_stock
    AND EXISTS (SELECT 1 FROM public.sale_items si JOIN public.sales s ON s.id = si.sale_id
                WHERE si.product_id = pi.product_id AND s.created_at > COALESCE(inv.received_at, inv.created_at)
                  AND s.status::text NOT IN ('void', 'cancelled'));
$$;
REVOKE EXECUTE ON FUNCTION public.purchase_sold_products(uuid) FROM anon, public;
GRANT EXECUTE ON FUNCTION public.purchase_sold_products(uuid) TO authenticated;
