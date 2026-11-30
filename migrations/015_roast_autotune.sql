-- 焙煎レシピの自動補正（lib/roast/tuner.ts / lib/roast/autotune.ts）
--
-- 焙煎のたびに、使ったレシピと実際の Probat カーブを比べて、次回用の「自動補正の版」を作る。
-- 版は roast_recipes に source='tuned' / status='suggested' で入り、parent_id で前の版をたどれる。
-- 既存の行・列には触れない（列の追加と、source の許容値の追加だけ）。

alter table public.roast_recipes drop constraint if exists roast_recipes_source_check;
alter table public.roast_recipes add constraint roast_recipes_source_check
  check (source = any (array['best_roast'::text, 'ai'::text, 'manual'::text, 'tuned'::text]));

alter table public.roast_recipes
  add column if not exists parent_id uuid references public.roast_recipes(id) on delete set null,
  add column if not exists version integer not null default 1,
  add column if not exists tune jsonb;

-- 1カーブにつき1回だけ補正する（cron と手動の二重実行を curve_id の一意制約で防ぐ）
create table if not exists public.roast_tunings (
  id uuid primary key default gen_random_uuid(),
  curve_id uuid not null unique references public.roast_curves(id) on delete cascade,
  roast_log_id uuid references public.roast_logs(id) on delete set null,
  base_recipe_id uuid references public.roast_recipes(id) on delete set null,
  new_recipe_id uuid references public.roast_recipes(id) on delete set null,
  status text not null default 'running' check (status in ('running', 'changed', 'no_change', 'skipped')),
  reason text,
  errors jsonb,
  changes jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists roast_tunings_log_idx on public.roast_tunings (roast_log_id);

-- サーバー（service role）からだけ読む。anon / authenticated には見せない
alter table public.roast_tunings enable row level security;
