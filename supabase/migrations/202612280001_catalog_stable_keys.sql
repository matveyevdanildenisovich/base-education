-- Стабильная связь карточек статического каталога с товарами Supabase.
-- Ключ основан на исходной категории и названии и не меняется при переименовании.
ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS catalog_key text,
  ADD COLUMN IF NOT EXISTS image_url text;

UPDATE public.products p
SET catalog_key = c.slug || ':' || lower(btrim(COALESCE(NULLIF(p.name, ''), p.model, '')))
FROM public.categories c
WHERE c.id = p.category_id
  AND (p.catalog_key IS NULL OR p.catalog_key = '');

CREATE INDEX IF NOT EXISTS products_catalog_key_idx
  ON public.products (catalog_key)
  WHERE catalog_key IS NOT NULL;


-- Убеждаемся, что публичное хранилище фотографий создано и ограничено нужными типами.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('woodline-products', 'woodline-products', true, 8388608, ARRAY['image/jpeg','image/png','image/webp'])
ON CONFLICT (id) DO UPDATE SET
  public = EXCLUDED.public,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

DROP POLICY IF EXISTS "Woodline product photos public read" ON storage.objects;
CREATE POLICY "Woodline product photos public read"
ON storage.objects FOR SELECT
USING (bucket_id = 'woodline-products');

DROP POLICY IF EXISTS "Woodline admins upload product photos" ON storage.objects;
CREATE POLICY "Woodline admins upload product photos"
ON storage.objects FOR INSERT TO authenticated
WITH CHECK (bucket_id = 'woodline-products' AND public.is_admin());

DROP POLICY IF EXISTS "Woodline admins update product photos" ON storage.objects;
CREATE POLICY "Woodline admins update product photos"
ON storage.objects FOR UPDATE TO authenticated
USING (bucket_id = 'woodline-products' AND public.is_admin())
WITH CHECK (bucket_id = 'woodline-products' AND public.is_admin());

DROP POLICY IF EXISTS "Woodline admins delete product photos" ON storage.objects;
CREATE POLICY "Woodline admins delete product photos"
ON storage.objects FOR DELETE TO authenticated
USING (bucket_id = 'woodline-products' AND public.is_admin());
