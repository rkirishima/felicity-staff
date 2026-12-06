import type { SupabaseClient } from '@supabase/supabase-js'

export type CloneSourceShift = {
  id: string
  staff_id: string | null
  date: string
  start_time: string
  end_time: string
  location: string | null
  note: string | null
  status: string
  is_draft: boolean
}

export type ClonePlanRow = {
  source: CloneSourceShift
  targetDate: string
  willSkip: boolean
  skipReason: string | null
  conflict?: CloneSourceShift
}

function addDaysLocal(d: Date, n: number): Date {
  const x = new Date(d)
  x.setDate(x.getDate() + n)
  return x
}

function toDateStr(d: Date): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${dd}`
}

/**
 * Compute the clone plan without touching the DB. Each source shift targets
 * the same day-of-week one week later; if a non-draft shift already exists
 * for that (staff, date, time, location) it is skipped so the admin can
 * see where previous decisions diverge.
 */
export function planWeekClone(
  sourceShifts: CloneSourceShift[],
  targetWeekStart: Date,
  existingTargetShifts: CloneSourceShift[],
): ClonePlanRow[] {
  const sourceByKey = new Map<string, CloneSourceShift>()
  for (const s of sourceShifts) sourceByKey.set(s.id, s)

  const targetWeekDates: string[] = []
  for (let i = 0; i < 7; i++) targetWeekDates.push(toDateStr(addDaysLocal(targetWeekStart, i)))

  const plan: ClonePlanRow[] = []
  for (const src of sourceShifts) {
    if (!src.staff_id) continue
    if (src.status === 'rejected' || src.status === 'pending') continue
    if (src.is_draft) continue // only clone from the already-published week

    const srcDate = new Date(src.date + 'T12:00:00')
    const dow = srcDate.getDay()
    const target = addDaysLocal(targetWeekStart, (dow + 6) % 7) // Monday-indexed
    const targetDate = toDateStr(target)

    const conflict = existingTargetShifts.find(
      (e) =>
        e.staff_id === src.staff_id &&
        e.date === targetDate &&
        e.start_time.slice(0, 5) === src.start_time.slice(0, 5) &&
        e.end_time.slice(0, 5) === src.end_time.slice(0, 5) &&
        (e.location ?? 'cafe') === (src.location ?? 'cafe'),
    )
    plan.push({
      source: src,
      targetDate,
      willSkip: !!conflict,
      skipReason: conflict ? '同じ時間に既存の勤務あり' : null,
      conflict,
    })
  }
  return plan
}

export async function executeWeekClone(
  supabase: SupabaseClient,
  plan: ClonePlanRow[],
): Promise<{ inserted: string[]; skipped: number; error?: string }> {
  const rows = plan
    .filter((p) => !p.willSkip)
    .map((p) => ({
      staff_id: p.source.staff_id,
      date: p.targetDate,
      start_time: p.source.start_time,
      end_time: p.source.end_time,
      location: p.source.location,
      note: p.source.note,
      status: 'approved' as const,
      is_draft: true,
    }))
  if (rows.length === 0) {
    return { inserted: [], skipped: plan.length }
  }
  const { data, error } = await supabase.from('shifts').insert(rows).select('id')
  if (error) return { inserted: [], skipped: plan.length, error: error.message }
  return {
    inserted: (data ?? []).map((r: { id: string }) => r.id),
    skipped: plan.filter((p) => p.willSkip).length,
  }
}
