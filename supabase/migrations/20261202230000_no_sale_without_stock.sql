-- Stock may not go below zero for products (services are exempt). This is the last guard
-- behind the POS check, so two counters selling the last item at once cannot oversell.
CREATE OR REPLACE FUNCTION public.trg_products_no_negative_stock()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF NEW.stock_quantity < 0
     AND NEW.stock_quantity < COALESCE(OLD.stock_quantity, 0)
     AND NOT COALESCE(NEW.is_service, false)
     AND NOT COALESCE(NEW.no_stock, false) THEN
    RAISE EXCEPTION 'Not enough stock: % — only % left', trim(NEW.name), GREATEST(COALESCE(OLD.stock_quantity, 0), 0)
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS products_no_negative_stock ON public.products;
CREATE TRIGGER products_no_negative_stock
  BEFORE UPDATE OF stock_quantity ON public.products
  FOR EACH ROW EXECUTE FUNCTION public.trg_products_no_negative_stock();

-- Cash drawer figures only for signed-in staff.
REVOKE EXECUTE ON FUNCTION public.cash_shift_method_summary(uuid) FROM anon, public;
GRANT EXECUTE ON FUNCTION public.cash_shift_method_summary(uuid) TO authenticated;
