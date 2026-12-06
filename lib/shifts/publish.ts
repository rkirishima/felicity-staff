import type { SupabaseClient } from '@supabase/supabase-js'
import { logShiftChange } from './changeLog'

export type DraftShift = {
  id: string
  staff_id: string | null
  date: string
  start_time: string
  end_time: string
  location: string | null
  note: string | null
  is_draft: boolean
  supersedes_shift_id: string | null
}

export type PublishDiff = {
  draftId: string
  staffId: string
  staffName: string
  date: string
  kind: 'new' | 'update' | 'delete' // delete not yet supported; reserved
  before?: { start_time: string; end_time: string; location: string | null }
  after: { start_time: string; end_time: string; location: string | null }
}

/**
 * Apply every provided draft row to the live schedule:
 * - draft with supersedes_shift_id → overwrite original with draft values, delete draft
 * - new draft (no supersedes) → flip is_draft to false
 * Returns the list of (affected staff, change summary) so the caller can
 * notify them. Does not wrap in a transaction (Supabase's postgrest client
 * doesn't offer one), so publishing many at once is best-effort per row.
 */
export async function publishDrafts(
  supabase: SupabaseClient,
  drafts: DraftShift[],
  actorStaffId: string | null = null,
): Promise<{ succeeded: number; failed: Array<{ id: string; error: string }> }> {
  let succeeded = 0
  const failed: Array<{ id: string; error: string }> = []
  for (const d of drafts) {
    try {
      if (d.supersedes_shift_id) {
        // Read the current published state first so we can record "before".
        const { data: origData } = await supabase
          .from('shifts')
          .select('staff_id, date, start_time, end_time, location, note, status, is_draft')
          .eq('id', d.supersedes_shift_id)
          .single()
        const upd = await supabase
          .from('shifts')
          .update({
            start_time: d.start_time,
            end_time: d.end_time,
            location: d.location,
            note: d.note,
          })
          .eq('id', d.supersedes_shift_id)
        if (upd.error) throw upd.error
        const del = await supabase.from('shifts').delete().eq('id', d.id)
        if (del.error) throw del.error
        await logShiftChange(supabase, {
          shiftId: d.supersedes_shift_id,
          action: 'publish',
          actorStaffId,
          before: origData as never,
          after: {
            staff_id: d.staff_id,
            date: d.date,
            start_time: d.start_time,
            end_time: d.end_time,
            location: d.location,
            note: d.note,
            status: 'approved',
            is_draft: false,
          },
        })
      } else {
        const upd = await supabase.from('shifts').update({ is_draft: false }).eq('id', d.id)
        if (upd.error) throw upd.error
        await logShiftChange(supabase, {
          shiftId: d.id,
          action: 'publish',
          actorStaffId,
          after: {
            staff_id: d.staff_id,
            date: d.date,
            start_time: d.start_time,
            end_time: d.end_time,
            location: d.location,
            note: d.note,
            status: 'approved',
            is_draft: false,
          },
        })
      }
      succeeded += 1
    } catch (e) {
      failed.push({ id: d.id, error: (e as Error).message })
    }
  }
  return { succeeded, failed }
}
