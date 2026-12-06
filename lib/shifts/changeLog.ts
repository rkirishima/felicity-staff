import type { SupabaseClient } from '@supabase/supabase-js'

export type ChangeAction = 'insert' | 'update' | 'delete' | 'publish'

export type ShiftSnapshot = {
  staff_id: string | null
  date: string
  start_time: string
  end_time: string
  location: string | null
  note: string | null
  status: string
  is_draft?: boolean
}

export async function logShiftChange(
  supabase: SupabaseClient,
  args: {
    shiftId: string | null
    action: ChangeAction
    actorStaffId?: string | null
    before?: ShiftSnapshot | null
    after?: ShiftSnapshot | null
    reason?: string | null
  },
): Promise<void> {
  const payload = {
    shift_id: args.shiftId,
    action: args.action,
    actor_staff_id: args.actorStaffId ?? null,
    before: args.before ?? null,
    after: args.after ?? null,
    reason: args.reason ?? null,
  }
  const { error } = await supabase.from('shift_change_log').insert(payload)
  if (error) console.warn('[shift change log] insert failed', error.message)
}
