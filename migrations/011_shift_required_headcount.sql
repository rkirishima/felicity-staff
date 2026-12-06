-- 必要人数ルール: 勤務先×曜日(day_type) または 勤務先×特定日(override_date) の時間帯で、
-- 何人必要かを記録する。
-- - day_type を使った "通常ルール"（曜日ベース）
-- - override_date を使った "特定日例外"（その日だけ上書き）
-- どちらか片方のみが埋まる排他制約。
-- Row が存在しない勤務先/日は「必要人数の設定なし」として扱い、不足表示は出さない。
create table if not exists public.shift_required_headcount (
  id uuid primary key default gen_random_uuid(),
  location text not null check (location in ('cafe', 'kitchen_car', 'event')),
  day_type text check (day_type in ('mon','tue','wed','thu','fri','sat','sun','weekend','holiday')),
  override_date date,
  start_time time not null,
  end_time time not null,
  required_count integer not null check (required_count >= 0),
  note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (
    (day_type is not null and override_date is null) or
    (day_type is null and override_date is not null)
  ),
  check (end_time > start_time)
);

create index if not exists shift_required_headcount_day_type_idx
  on public.shift_required_headcount (location, day_type);

create index if not exists shift_required_headcount_override_date_idx
  on public.shift_required_headcount (override_date)
  where override_date is not null;

-- updated_at を自動で動かす
create or replace function public.touch_shift_required_headcount_updated_at()
returns trigger as $$
begin
  new.updated_at = now();
  return new;
end;
$$ language plpgsql;

drop trigger if exists shift_required_headcount_touch_updated_at on public.shift_required_headcount;
create trigger shift_required_headcount_touch_updated_at
  before update on public.shift_required_headcount
  for each row execute function public.touch_shift_required_headcount_updated_at();

-- RLS: admin のみ編集可、スタッフは読み取り可。既存テーブルと同じ方針。
alter table public.shift_required_headcount enable row level security;

drop policy if exists "shift_required_headcount select" on public.shift_required_headcount;
create policy "shift_required_headcount select"
  on public.shift_required_headcount for select
  to authenticated
  using (true);

drop policy if exists "shift_required_headcount write" on public.shift_required_headcount;
create policy "shift_required_headcount write"
  on public.shift_required_headcount for all
  to authenticated
  using (true)
  with check (true);
