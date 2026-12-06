'use client'
import { useCallback, useEffect, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { toast } from 'sonner'
import { LOCATION_META, locationOf } from '@/lib/shift-locations'
import { DOW_JA, fmtTime, type StaffRow } from './shiftUtils'

type SwapRow = {
  id: string
  shift_id: string
  requester_staff_id: string
  reason: string | null
  status: 'pending' | 'accepted' | 'declined'
  created_at: string
  shift: {
    id: string
    staff_id: string | null
    date: string
    start_time: string
    end_time: string
    location: string | null
  } | null
}

type Props = {
  staffList: StaffRow[]
  onChanged: () => void
}

export default function SwapRequestsPanel({ staffList, onChanged }: Props) {
  const supabase = createClient()
  const [rows, setRows] = useState<SwapRow[]>([])
  const [loading, setLoading] = useState(false)
  const [acting, setActing] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    const { data, error } = await supabase
      .from('shift_swap_requests')
      .select('id, shift_id, requester_staff_id, reason, status, created_at, shift:shifts(id, staff_id, date, start_time, end_time, location)')
      .eq('status', 'pending')
      .order('created_at', { ascending: true })
    setLoading(false)
    if (error) {
      toast.error('交代依頼取得失敗: ' + error.message)
      return
    }
    setRows((data ?? []) as unknown as SwapRow[])
  }, [supabase])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load()
  }, [load])

  async function decide(row: SwapRow, decision: 'accepted' | 'declined') {
    setActing(row.id)
    if (decision === 'accepted' && row.shift) {
      // Accepting a swap frees the shift slot: clear the staff_id so the shift
      // appears in the recruiting pool for other staff to pick up.
      const { error: shiftErr } = await supabase.from('shifts').update({ staff_id: null }).eq('id', row.shift.id)
      if (shiftErr) {
        setActing(null)
        toast.error('シフト開放失敗: ' + shiftErr.message)
        return
      }
    }
    const { error } = await supabase
      .from('shift_swap_requests')
      .update({ status: decision, decided_at: new Date().toISOString() })
      .eq('id', row.id)
    setActing(null)
    if (error) {
      toast.error('更新失敗: ' + error.message)
      return
    }
    toast.success(decision === 'accepted' ? '承認して募集中にしました' : '却下しました')
    await load()
    onChanged()
  }

  const staffMap: Record<string, StaffRow> = {}
  for (const s of staffList) staffMap[s.id] = s

  return (
    <div className="bg-white rounded-2xl shadow-sm p-4" style={{ color: 'var(--brand-ink)' }}>
      <div className="flex items-center justify-between mb-2">
        <h3 className="text-sm font-semibold">🔁 交代依頼</h3>
        <span className="text-[10px] text-stone-400">{rows.length}件</span>
      </div>
      {loading && <p className="text-xs text-stone-400">読み込み中…</p>}
      {!loading && rows.length === 0 && <p className="text-xs text-stone-400">保留中の依頼はありません</p>}
      <div className="space-y-2">
        {rows.map((r) => {
          const requesterStaff = staffMap[r.requester_staff_id]
          const requester = requesterStaff?.name ?? '不明'
          const shift = r.shift
          const d = shift ? new Date(shift.date + 'T12:00:00') : null
          const loc = shift ? locationOf(shift) : 'cafe'
          return (
            <div key={r.id} className="border border-stone-100 rounded-xl p-3 text-sm">
              <div className="flex items-center gap-2">
                <span
                  className="inline-block w-2 h-2 rounded-full flex-shrink-0"
                  style={{ backgroundColor: `var(--job-${requesterStaff?.job_type ?? 'unset'}-fg)` }}
                  title={requesterStaff?.job_type === 'barista' ? 'バリスタ' : requesterStaff?.job_type === 'kitchen' ? 'キッチン' : ''}
                />
                <span className="font-semibold">{requester}</span>
                <span className="text-[10px] text-stone-400">さんが交代を希望</span>
              </div>
              {shift && d && (
                <div className="text-xs text-stone-500 tabular-num mt-1">
                  {d.getMonth() + 1}/{d.getDate()}（{DOW_JA[d.getDay()]}） {fmtTime(shift.start_time)}–{fmtTime(shift.end_time)}
                  <span className={`ml-2 text-[10px] px-1.5 py-0.5 rounded loc-${loc}`}>{LOCATION_META[loc].label}</span>
                </div>
              )}
              {r.reason && <div className="text-xs text-stone-500 mt-1">理由: {r.reason}</div>}
              <div className="flex gap-2 mt-2">
                <button
                  onClick={() => decide(r, 'accepted')}
                  disabled={acting === r.id}
                  className="flex-1 py-2 text-white rounded-lg text-xs font-semibold disabled:opacity-50"
                  style={{ backgroundColor: 'var(--brand-accent)' }}
                >
                  承認して募集中にする
                </button>
                <button
                  onClick={() => decide(r, 'declined')}
                  disabled={acting === r.id}
                  className="flex-1 py-2 bg-stone-100 text-stone-700 rounded-lg text-xs font-semibold disabled:opacity-50"
                >
                  却下
                </button>
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}
