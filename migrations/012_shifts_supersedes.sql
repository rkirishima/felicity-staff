-- supersedes_shift_id lets a draft (is_draft=true) refer back to the published
-- shift it is proposing changes for. Publishing a superseding draft rewrites
-- the original with the draft's values and deletes the draft row. A draft
-- without a supersedes link is a brand-new proposed shift.
alter table public.shifts
  add column if not exists supersedes_shift_id uuid references public.shifts(id) on delete cascade;

create index if not exists shifts_supersedes_idx on public.shifts(supersedes_shift_id)
  where supersedes_shift_id is not null;
