-- Edit a sale's lines, prices and discount in place (admin), keeping stock, money,
-- dues, store credit and the cash drawer right. Every edit is recorded in sale_edits.
CREATE TABLE IF NOT EXISTS public.sale_edits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sale_id uuid NOT NULL REFERENCES public.sales(id) ON DELETE CASCADE,
  edited_by uuid,
  edited_at timestamptz NOT NULL DEFAULT now(),
  total_before numeric(14,2) NOT NULL,
  total_after numeric(14,2) NOT NULL,
  before jsonb NOT NULL,
  after jsonb NOT NULL,
  settlement jsonb,
  note text,
  client_request_id uuid UNIQUE
);
CREATE INDEX IF NOT EXISTS sale_edits_sale_idx ON public.sale_edits(sale_id, edited_at);
ALTER TABLE public.sale_edits ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS sale_edits_staff_read ON public.sale_edits;
CREATE POLICY sale_edits_staff_read ON public.sale_edits FOR SELECT TO authenticated USING (public.is_staff(auth.uid()));

CREATE OR REPLACE FUNCTION public.edit_sale(
  _sale_id uuid,
  _items jsonb,                -- full new list: [{id?, product_id?, name, quantity, unit_price, discount}]
  _discount numeric,           -- whole-bill discount
  _collect jsonb DEFAULT '[]', -- when the bill grows: [{method, amount}] taken now (rest stays due)
  _refund_method text DEFAULT NULL, -- when the bill shrinks: cash/bkash/nagad/rocket/card/bank/credit
  _note text DEFAULT NULL,
  _client_request_id uuid DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  _sale public.sales%ROWTYPE;
  _done jsonb;
  _before jsonb; _after jsonb;
  _it jsonb; _old public.sale_items%ROWTYPE; _p record;
  _keep uuid[] := '{}';
  _subtotal numeric := 0; _tax numeric := 0; _total numeric;
  _paid numeric; _diff numeric; _collected numeric := 0; _refund numeric := 0;
  _pay jsonb; _m text; _a numeric; _qty numeric; _price numeric; _disc numeric;
  _bad text; _uid uuid := auth.uid();
BEGIN
  IF _uid IS NULL THEN RAISE EXCEPTION 'auth required'; END IF;
  IF NOT public.has_role(_uid, 'admin') THEN RAISE EXCEPTION 'Only an admin can edit a sale'; END IF;

  IF _client_request_id IS NOT NULL THEN
    SELECT jsonb_build_object('sale_id', sale_id, 'total_before', total_before, 'total_after', total_after, 'duplicate', true)
      INTO _done FROM public.sale_edits WHERE client_request_id = _client_request_id;
    IF _done IS NOT NULL THEN RETURN _done; END IF;
  END IF;

  SELECT * INTO _sale FROM public.sales WHERE id = _sale_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'sale not found'; END IF;
  IF _sale.status::text <> 'completed' THEN RAISE EXCEPTION 'Only a normal (not cancelled or returned) bill can be edited.'; END IF;
  IF EXISTS (SELECT 1 FROM public.sale_returns WHERE sale_id = _sale_id) THEN
    RAISE EXCEPTION 'This bill has a return or exchange — use Return instead of Edit.';
  END IF;
  IF public.sale_locked(_sale_id) THEN
    RAISE EXCEPTION 'This bill is from a closed cash drawer shift — it cannot be edited. Use Return instead.';
  END IF;
  IF COALESCE((SELECT sum(amount) FROM public.payments WHERE sale_id = _sale_id AND method::text = 'credit'), 0) < -0.004 THEN
    RAISE EXCEPTION 'This bill already gave store credit — use Return instead of Edit.';
  END IF;
  IF jsonb_typeof(_items) <> 'array' OR jsonb_array_length(_items) = 0 THEN RAISE EXCEPTION 'A bill needs at least one line.'; END IF;
  IF COALESCE(_discount, 0) < 0 THEN RAISE EXCEPTION 'Discount cannot be below 0'; END IF;

  PERFORM 1 FROM public.sale_items WHERE sale_id = _sale_id FOR UPDATE;
  SELECT jsonb_build_object('discount', _sale.discount, 'total', _sale.total,
           'items', COALESCE(jsonb_agg(jsonb_build_object('id', id, 'product_id', product_id, 'name', name,
             'quantity', quantity, 'unit_price', unit_price, 'discount', discount) ORDER BY id), '[]'))
    INTO _before FROM public.sale_items WHERE sale_id = _sale_id;

  -- Validate the new lines.
  FOR _it IN SELECT * FROM jsonb_array_elements(_items) LOOP
    _qty := (_it->>'quantity')::numeric; _price := (_it->>'unit_price')::numeric; _disc := COALESCE((_it->>'discount')::numeric, 0);
    IF _qty IS NULL OR _qty <= 0 THEN RAISE EXCEPTION 'Quantity must be above 0 (%).', COALESCE(_it->>'name', 'a line'); END IF;
    IF _price IS NULL OR _price < 0 OR _disc < 0 OR _disc > _qty * _price + 0.004 THEN
      RAISE EXCEPTION 'Check the price and discount of %.', COALESCE(_it->>'name', 'a line');
    END IF;
    IF NULLIF(_it->>'id', '') IS NOT NULL THEN
      SELECT * INTO _old FROM public.sale_items WHERE id = (_it->>'id')::uuid AND sale_id = _sale_id;
      IF NOT FOUND THEN RAISE EXCEPTION 'A line does not belong to this bill.'; END IF;
      -- Doctor / clinic service lines stay exactly as they were.
      IF (_old.doctor_id IS NOT NULL OR _old.service_id IS NOT NULL)
         AND (abs(_old.quantity - _qty) > 0.0005 OR abs(_old.unit_price - _price) > 0.004 OR abs(_old.discount - _disc) > 0.004) THEN
        RAISE EXCEPTION '% is a clinic / doctor line — it cannot be changed here.', _old.name;
      END IF;
      _keep := _keep || _old.id;
    ELSIF NULLIF(_it->>'product_id', '') IS NOT NULL THEN
      SELECT id, project INTO _p FROM public.products WHERE id = (_it->>'product_id')::uuid;
      IF NOT FOUND THEN RAISE EXCEPTION 'product not found'; END IF;
      IF _p.project IS DISTINCT FROM _sale.project THEN RAISE EXCEPTION 'That product belongs to the other business.'; END IF;
    ELSIF COALESCE(trim(_it->>'name'), '') = '' THEN
      RAISE EXCEPTION 'A charge line needs a name.';
    END IF;
    IF NULLIF(_it->>'product_id', '') IS NOT NULL AND _qty <> trunc(_qty)
       AND NOT COALESCE((SELECT loose_sale FROM public.products WHERE id = (_it->>'product_id')::uuid), false) THEN
      RAISE EXCEPTION '% is sold in whole numbers only.', (SELECT name FROM public.products WHERE id = (_it->>'product_id')::uuid);
    END IF;
  END LOOP;
  SELECT string_agg(name, ', ') INTO _bad FROM public.sale_items
   WHERE sale_id = _sale_id AND NOT (id = ANY(_keep)) AND (doctor_id IS NOT NULL OR service_id IS NOT NULL);
  IF _bad IS NOT NULL THEN RAISE EXCEPTION 'Clinic / doctor lines cannot be removed here: %', _bad; END IF;

  -- Stock: give back first, then take (so the no-negative-stock rule only stops real shortages).
  FOR _p IN
    WITH oldq AS (SELECT product_id pid, sum(quantity) q FROM public.sale_items WHERE sale_id = _sale_id AND product_id IS NOT NULL GROUP BY 1),
         newq AS (SELECT COALESCE(si.product_id, NULLIF(x->>'product_id','')::uuid) pid, sum((x->>'quantity')::numeric) q
                  FROM jsonb_array_elements(_items) x
                  LEFT JOIN public.sale_items si ON si.id = NULLIF(x->>'id','')::uuid
                  WHERE COALESCE(si.product_id, NULLIF(x->>'product_id','')::uuid) IS NOT NULL
                  GROUP BY 1)
    SELECT COALESCE(o.pid, n.pid) pid, COALESCE(n.q, 0) - COALESCE(o.q, 0) d
    FROM oldq o FULL JOIN newq n ON n.pid = o.pid
    ORDER BY (COALESCE(n.q, 0) - COALESCE(o.q, 0)) ASC
  LOOP
    IF abs(_p.d) > 0.0005 THEN
      UPDATE public.products SET stock_quantity = stock_quantity - _p.d WHERE id = _p.pid;
    END IF;
  END LOOP;

  -- Lines: update kept ones, drop removed ones, add new ones.
  DELETE FROM public.sale_items WHERE sale_id = _sale_id AND NOT (id = ANY(_keep));
  FOR _it IN SELECT * FROM jsonb_array_elements(_items) LOOP
    _qty := (_it->>'quantity')::numeric; _price := (_it->>'unit_price')::numeric; _disc := COALESCE((_it->>'discount')::numeric, 0);
    IF NULLIF(_it->>'id', '') IS NOT NULL THEN
      UPDATE public.sale_items
         SET quantity = _qty, unit_price = _price, discount = _disc,
             line_total = round(_qty * _price - _disc + COALESCE(tax, 0), 2),
             price_overridden = CASE WHEN list_price IS NOT NULL THEN abs(_price - list_price) > 0.004 ELSE price_overridden END
       WHERE id = (_it->>'id')::uuid;
    ELSE
      INSERT INTO public.sale_items(sale_id, product_id, name, quantity, unit_price, discount, tax, line_total, cost_price, list_price, price_overridden)
      SELECT _sale_id, NULLIF(_it->>'product_id','')::uuid,
             COALESCE(p.name, NULLIF(trim(_it->>'name'), '')), _qty, _price, _disc, 0, round(_qty * _price - _disc, 2),
             COALESCE(p.purchase_price, 0), p.selling_price, CASE WHEN p.id IS NULL THEN false ELSE abs(_price - COALESCE(p.selling_price, 0)) > 0.004 END
      FROM (SELECT 1) one LEFT JOIN public.products p ON p.id = NULLIF(_it->>'product_id','')::uuid;
    END IF;
  END LOOP;

  SELECT COALESCE(sum(quantity * unit_price - discount), 0), COALESCE(sum(tax), 0) INTO _subtotal, _tax
  FROM public.sale_items WHERE sale_id = _sale_id;
  _total := round(_subtotal + _tax - COALESCE(_discount, 0), 2);
  IF _total < 0 THEN RAISE EXCEPTION 'The discount is bigger than the bill.'; END IF;

  UPDATE public.sales SET subtotal = round(_subtotal, 2), tax = round(_tax, 2), discount = COALESCE(_discount, 0), total = _total,
         notes = concat_ws(' | ', NULLIF(notes, ''), 'Edited ' || to_char(now() AT TIME ZONE 'Asia/Dhaka', 'DD Mon HH24:MI')
                 || COALESCE(': ' || NULLIF(trim(_note), ''), ''))
   WHERE id = _sale_id;

  -- Money.
  SELECT COALESCE(sum(amount), 0) INTO _paid FROM public.payments WHERE sale_id = _sale_id;
  _diff := round(_total - _paid, 2);
  IF _diff > 0.004 THEN
    FOR _pay IN SELECT * FROM jsonb_array_elements(COALESCE(_collect, '[]'::jsonb)) LOOP
      _m := _pay->>'method'; _a := round(COALESCE((_pay->>'amount')::numeric, 0), 2);
      CONTINUE WHEN _a <= 0;
      IF _m NOT IN ('cash','bkash','nagad','rocket','card','bank') THEN RAISE EXCEPTION 'Unknown payment method %', _m; END IF;
      IF _collected + _a > _diff + 0.004 THEN RAISE EXCEPTION 'You are taking more than the bill grew (৳%).', _diff; END IF;
      INSERT INTO public.payments(sale_id, method, amount, reference) VALUES (_sale_id, _m::payment_method, _a, 'Edit ' || _sale.invoice_no);
      _collected := _collected + _a;
    END LOOP;
  ELSIF _diff < -0.004 THEN
    _refund := -_diff;
    _m := COALESCE(_refund_method, 'cash');
    IF _m NOT IN ('cash','bkash','nagad','rocket','card','bank','credit') THEN RAISE EXCEPTION 'Unknown refund method %', _m; END IF;
    IF _m = 'credit' AND _sale.owner_id IS NULL THEN RAISE EXCEPTION 'Store credit needs a customer on the bill.'; END IF;
    INSERT INTO public.payments(sale_id, method, amount, reference) VALUES (_sale_id, _m::payment_method, -_refund, 'Edit refund ' || _sale.invoice_no);
  END IF;
  PERFORM public.recalc_sale_totals(_sale_id);

  SELECT jsonb_build_object('discount', COALESCE(_discount, 0), 'total', _total,
           'items', COALESCE(jsonb_agg(jsonb_build_object('id', id, 'product_id', product_id, 'name', name,
             'quantity', quantity, 'unit_price', unit_price, 'discount', discount) ORDER BY id), '[]'))
    INTO _after FROM public.sale_items WHERE sale_id = _sale_id;

  INSERT INTO public.sale_edits(sale_id, edited_by, total_before, total_after, before, after, settlement, note, client_request_id)
  VALUES (_sale_id, _uid, _sale.total, _total, _before, _after,
          jsonb_build_object('paid_before', _paid, 'collected', _collected, 'refund', _refund, 'refund_method', CASE WHEN _refund > 0 THEN _m END,
                             'due_after', (SELECT due FROM public.sales WHERE id = _sale_id)),
          NULLIF(trim(_note), ''), _client_request_id);

  RETURN jsonb_build_object('sale_id', _sale_id, 'invoice_no', _sale.invoice_no, 'total_before', _sale.total, 'total_after', _total,
    'collected', _collected, 'refund', _refund, 'due', (SELECT due FROM public.sales WHERE id = _sale_id), 'duplicate', false);
END; $$;

REVOKE EXECUTE ON FUNCTION public.edit_sale(uuid, jsonb, numeric, jsonb, text, text, uuid) FROM anon, public;
GRANT EXECUTE ON FUNCTION public.edit_sale(uuid, jsonb, numeric, jsonb, text, text, uuid) TO authenticated;
