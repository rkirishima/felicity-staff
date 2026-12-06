-- Separate the admin's working draft from the published schedule staff see.
-- Defaults to false so every existing shift stays visible (no behavior change
-- for the staff view until Phase 4 switches the staff filter to hide drafts).
alter table public.shifts
  add column if not exists is_draft boolean not null default false;

create index if not exists shifts_is_draft_idx on public.shifts(is_draft, date);
