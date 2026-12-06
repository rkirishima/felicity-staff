-- Phase 6 bundle: skill-aware required headcount, swap requests, and change log.

-- 6a: required headcount can require a specific skill (e.g. "barista").
alter table public.shift_required_headcount
  add column if not exists required_skill text;

-- 6d: swap requests. Staff asks to drop a shift; admin accepts (which moves it
-- to the open pool) or declines (which keeps the shift as-is).
create table if not exists public.shift_swap_requests (
  id uuid primary key default gen_random_uuid(),
  shift_id uuid not null references public.shifts(id) on delete cascade,
  requester_staff_id uuid not null references public.staff(id) on delete cascade,
  reason text,
  status text not null default 'pending' check (status in ('pending', 'accepted', 'declined')),
  created_at timestamptz not null default now(),
  decided_at timestamptz,
  decided_by_staff_id uuid references public.staff(id) on delete set null
);

create index if not exists shift_swap_requests_status_idx on public.shift_swap_requests(status, created_at desc);
create index if not exists shift_swap_requests_shift_idx on public.shift_swap_requests(shift_id);

alter table public.shift_swap_requests enable row level security;

drop policy if exists "shift_swap_requests select" on public.shift_swap_requests;
create policy "shift_swap_requests select"
  on public.shift_swap_requests for select to authenticated using (true);

drop policy if exists "shift_swap_requests write" on public.shift_swap_requests;
create policy "shift_swap_requests write"
  on public.shift_swap_requests for all to authenticated using (true) with check (true);

-- 6e: change log. Writes come from the admin UI (actor_staff_id provided by
-- the client), plus a trigger to catch anything else.
create table if not exists public.shift_change_log (
  id uuid primary key default gen_random_uuid(),
  shift_id uuid references public.shifts(id) on delete set null,
  action text not null check (action in ('insert', 'update', 'delete', 'publish')),
  actor_staff_id uuid references public.staff(id) on delete set null,
  before jsonb,
  after jsonb,
  reason text,
  created_at timestamptz not null default now()
);

create index if not exists shift_change_log_created_at_idx on public.shift_change_log(created_at desc);
create index if not exists shift_change_log_shift_idx on public.shift_change_log(shift_id);

alter table public.shift_change_log enable row level security;

drop policy if exists "shift_change_log select" on public.shift_change_log;
create policy "shift_change_log select"
  on public.shift_change_log for select to authenticated using (true);

drop policy if exists "shift_change_log write" on public.shift_change_log;
create policy "shift_change_log write"
  on public.shift_change_log for all to authenticated using (true) with check (true);
