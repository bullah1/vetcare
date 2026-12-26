-- Daily reconciliation (read-only). One place that shows how a day's sales,
-- returns, cancellations, due, collections, expenses and cash drawer fit together.
-- Net sales = gross valid bills − goods returns (cancellations are not sales).
-- Returns reduce the due of the OLD bill they belong to, not today's bills.

CREATE OR REPLACE FUNCTION public.daily_reconciliation(_day date DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _d date := COALESCE(_day, (now() AT TIME ZONE 'Asia/Dhaka')::date);
  _gross numeric; _bills int; _due_new numeric;
  _goods_ret numeric; _goods_due_red numeric; _cancel_amt numeric; _cancel_count int;
  _paid_today jsonb; _old_due jsonb;
  _refund_cash numeric; _exp_total numeric; _exp_cash numeric;
  _old_due_total numeric; _cash_today numeric; _cash_old numeric; _cash_expected numeric;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_staff(auth.uid()) THEN RAISE EXCEPTION 'not authorized'; END IF;

  SELECT COALESCE(sum(total),0), count(*), COALESCE(sum(due),0)
    INTO _gross, _bills, _due_new
  FROM public.sales s
  WHERE s.status <> 'void' AND (s.created_at AT TIME ZONE 'Asia/Dhaka')::date = _d;

  SELECT COALESCE(sum(refund_amount),0), COALESCE(sum(due_reduction),0)
    INTO _goods_ret, _goods_due_red
  FROM public.sale_returns r
  WHERE r.return_type <> 'cancel' AND (r.created_at AT TIME ZONE 'Asia/Dhaka')::date = _d;

  SELECT COALESCE(sum(refund_amount),0), count(*)
    INTO _cancel_amt, _cancel_count
  FROM public.sale_returns r
  WHERE r.return_type = 'cancel' AND (r.created_at AT TIME ZONE 'Asia/Dhaka')::date = _d;

  -- Money received on today's bills, by method (excludes due, store credit and refunds)
  SELECT COALESCE(jsonb_object_agg(method, amt), '{}'::jsonb) INTO _paid_today FROM (
    SELECT p.method::text AS method, round(sum(p.amount),2) AS amt
    FROM public.payments p JOIN public.sales s ON s.id = p.sale_id
    WHERE p.return_id IS NULL AND p.method::text NOT IN ('due','credit')
      AND (s.created_at AT TIME ZONE 'Asia/Dhaka')::date = _d
      AND (p.received_at AT TIME ZONE 'Asia/Dhaka')::date = _d
    GROUP BY p.method) x;

  -- Old due collected today (bills from earlier days), by method
  SELECT COALESCE(jsonb_object_agg(method, amt), '{}'::jsonb) INTO _old_due FROM (
    SELECT p.method::text AS method, round(sum(p.amount),2) AS amt
    FROM public.payments p JOIN public.sales s ON s.id = p.sale_id
    WHERE p.return_id IS NULL AND p.method::text NOT IN ('due','credit')
      AND (s.created_at AT TIME ZONE 'Asia/Dhaka')::date < _d
      AND (p.received_at AT TIME ZONE 'Asia/Dhaka')::date = _d
    GROUP BY p.method) x;

  SELECT COALESCE(sum(p.amount),0) INTO _refund_cash
  FROM public.payments p
  WHERE p.return_id IS NOT NULL AND p.method::text = 'cash'
    AND (p.received_at AT TIME ZONE 'Asia/Dhaka')::date = _d;

  SELECT COALESCE(sum(amount),0), COALESCE(sum(amount) FILTER (WHERE method = 'cash'),0)
    INTO _exp_total, _exp_cash
  FROM public.expenses WHERE expense_date = _d;

  SELECT COALESCE(sum(amt),0) INTO _old_due_total FROM (
    SELECT sum(p.amount) AS amt FROM public.payments p JOIN public.sales s ON s.id = p.sale_id
    WHERE p.return_id IS NULL AND p.method::text NOT IN ('due','credit')
      AND (s.created_at AT TIME ZONE 'Asia/Dhaka')::date < _d
      AND (p.received_at AT TIME ZONE 'Asia/Dhaka')::date = _d) x;

  _cash_today := COALESCE((_paid_today->>'cash')::numeric, 0);
  _cash_old := COALESCE((_old_due->>'cash')::numeric, 0);
  _cash_expected := _cash_today + _cash_old + _refund_cash - _exp_cash;

  RETURN jsonb_build_object(
    'day', _d,
    'bills', _bills,
    'gross_sales', round(_gross,2),
    'goods_returns', round(_goods_ret,2),
    'net_sales', round(_gross - _goods_ret,2),
    'cancellations', jsonb_build_object('count', _cancel_count, 'amount', round(_cancel_amt,2),
      'note', 'Cancelled bills are not sales. Their value is removed from the day they were cancelled.'),
    'new_due_on_todays_bills', round(_due_new,2),
    'due_reduced_by_returns', round(_goods_due_red,2),
    'old_due_collected', round(_old_due_total,2),
    'old_due_collected_by_method', _old_due,
    'paid_on_todays_bills_by_method', _paid_today,
    'refunds_paid_in_cash', round(_refund_cash,2),
    'expenses', jsonb_build_object('total', round(_exp_total,2), 'cash', round(_exp_cash,2)),
    'cash_drawer_expected', round(_cash_expected,2),
    'outstanding_due_change', round(_due_new - _goods_due_red - _old_due_total,2)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.daily_reconciliation(date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.daily_reconciliation(date) TO authenticated;
NOTIFY pgrst, 'reload schema';
