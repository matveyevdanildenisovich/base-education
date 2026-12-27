-- WOODLINE: роль Владельца и разграничение управления пользователями.
-- Владелец закреплён за подтверждённой учётной записью matveyevdanilproduct@gmail.com.

-- Удаляем возможные старые CHECK-ограничения, которые не разрешают роль owner.
DO $$
DECLARE c record;
BEGIN
  FOR c IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.profiles'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%role%'
  LOOP
    EXECUTE format('ALTER TABLE public.profiles DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;

ALTER TABLE public.profiles
  ADD CONSTRAINT profiles_role_allowed_check
  CHECK (role IN ('owner', 'admin', 'employee'));


-- Базовые категории тестирования создаются сразу, даже до импорта моделей.
INSERT INTO public.categories (name, slug, created_at)
SELECT v.name, v.slug, now()
FROM (VALUES
  ('Кровати', 'beds'),
  ('Матрасы', 'mattresses'),
  ('Диваны', 'sofas'),
  ('Обеденные комплекты', 'dining-sets'),
  ('Спальные гарнитуры', 'bedroom-sets'),
  ('ТВ-тумбы и столики', 'tv-stands')
) AS v(name, slug)
WHERE NOT EXISTS (
  SELECT 1 FROM public.categories c WHERE lower(c.name) = lower(v.name)
);

-- Обновляем уже существующий профиль Владельца, если Auth-пользователь создан.
INSERT INTO public.profiles (id, full_name, role, is_active)
SELECT u.id, COALESCE(NULLIF(u.raw_user_meta_data->>'full_name', ''), 'Данил Продукт'), 'owner', true
FROM auth.users u
WHERE lower(u.email) = 'matveyevdanilproduct@gmail.com'
ON CONFLICT (id) DO UPDATE
SET role = 'owner',
    is_active = true,
    full_name = COALESCE(NULLIF(public.profiles.full_name, ''), EXCLUDED.full_name);

-- Администраторские RLS-политики, которые используют is_admin(),
-- должны считать Владельца администратором по доступу к каталогу и тестам.
CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $function$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles p
    WHERE p.id = auth.uid()
      AND p.is_active = true
      AND p.role IN ('admin', 'owner')
  );
$function$;

GRANT EXECUTE ON FUNCTION public.is_admin() TO authenticated;

-- Попытки и ответы остаются серверными: клиентам не выдаём права записи.
ALTER TABLE public.attempt_questions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.attempt_questions FROM anon, authenticated;

-- Edge Function работает с service_role; явно фиксируем нужные табличные привилегии.
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  public.profiles,
  public.categories,
  public.products,
  public.questions,
  public.answer_options,
  public.correct_answers,
  public.test_attempts,
  public.test_answers,
  public.attempt_questions
TO service_role;
