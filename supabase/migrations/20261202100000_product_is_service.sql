-- A product can be a service (doctor fee, x-ray, delivery…): billed without stock,
-- left out of stock lists, counts and reports. Existing "Service" category items become services.
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS is_service boolean NOT NULL DEFAULT false;

UPDATE public.products p SET is_service = true
FROM public.product_categories c
WHERE c.id = p.category_id AND c.name = 'Service' AND p.is_service = false;
