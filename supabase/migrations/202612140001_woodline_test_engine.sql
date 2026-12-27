-- WOODLINE: связка вопросов с конкретной попыткой тестирования.
-- Edge Function использует service_role и обходит RLS; клиентам таблица недоступна.
create table if not exists public.attempt_questions (
  id uuid primary key default gen_random_uuid(),
  attempt_id uuid not null references public.test_attempts(id) on delete cascade,
  question_id uuid not null references public.questions(id) on delete cascade,
  created_at timestamptz not null default now(),
  constraint attempt_questions_unique unique (attempt_id, question_id)
);

alter table public.attempt_questions enable row level security;
revoke all on table public.attempt_questions from anon, authenticated;

-- Администратор может читать правильные ответы из панели (RLS correct_answers_admin_only
-- оставляет доступ только активной роли admin). Сотрудникам SELECT запрещён политикой.
grant select on table public.correct_answers to authenticated;

-- Все операции записи, проверка ответов и управление Auth-пользователями выполняются
-- только через Supabase Edge Function woodline-api. Не выдавайте service_role браузеру.
