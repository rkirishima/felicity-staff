'use client'
import { useCallback, useEffect, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { toast } from 'sonner'
import { LOCATION_META } from '@/lib/shift-locations'
import { fmtTime, type StaffRow } from './shiftUtils'

type Props = {
  open: boolean
  onClose: () => void
  onRestored: () => void
  staffList: StaffRow[]
}

type LogRow = {
  id: string
  shift_id: string | null
  action: 'insert' | 'update' | 'delete' | 'publish'
  actor_staff_id: string | null
  before: ShiftSnapshotish | null
  after: ShiftSnapshotish | null
  reason: string | null
  created_at: string
}

type ShiftSnapshotish = {
  staff_id: string | null
  date: string
  start_time: string
  end_time: string
  location: string | null
  note: string | null
  status: string
  is_draft?: boolean
} | null

export default function ChangeHistoryDialog({ open, onClose, onRestored, staffList }: Props) {
  if (!open) return null
  return <Body onClose={onClose} onRestored={onRestored} staffList={staffList} />
}

function Body({ onClose, onRestored, staffList }: Omit<Props, 'open'>) {
  const supabase = createClient()
  const [rows, setRows] = useState<LogRow[]>([])
  const [loading, setLoading] = useState(false)
  const [restoring, setRestoring] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    const { data, error } = await supabase
      .from('shift_change_log')
      .select('id, shift_id, action, actor_staff_id, before, after, reason, created_at')
      .order('created_at', { ascending: false })
      .limit(30)
    setLoading(false)
    if (error) {
      toast.error('履歴取得失敗: ' + error.message)
      return
    }
    setRows((data ?? []) as LogRow[])
  }, [supabase])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load()
  }, [load])

  async function restore(row: LogRow) {
    if (!row.before || !row.shift_id) {
      toast.error('復元する元データがありません')
      return
    }
    if (!confirm('変更前の状態に戻しますか？')) return
    setRestoring(row.id)
    const { error } = await supabase
      .from('shifts')
      .update({
        staff_id: row.before.staff_id,
        date: row.before.date,
        start_time: row.before.start_time,
        end_time: row.before.end_time,
        location: row.before.location,
        note: row.before.note,
        status: row.before.status,
      })
      .eq('id', row.shift_id)
    setRestoring(null)
    if (error) {
      toast.error('復元失敗: ' + error.message)
      return
    }
    toast.success('復元しました')
    onRestored()
    await load()
  }

  const staffMap: Record<string, StaffRow> = {}
  for (const s of staffList) staffMap[s.id] = s

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/40 p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      onClick={onClose}
    >
      <div
        className="w-full sm:max-w-2xl bg-white rounded-t-2xl sm:rounded-2xl shadow-xl p-5 space-y-3 max-h-[92vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
        style={{ color: '#202C2A' }}
      >
        <div className="flex items-center justify-between">
          <h3 className="text-lg font-bold">変更履歴</h3>
          <button onClick={onClose} aria-label="閉じる" className="text-stone-400 text-xl leading-none">×</button>
        </div>
        {loading && <p className="text-xs text-stone-400">読み込み中…</p>}
        {!loading && rows.length === 0 && (
          <p className="text-sm text-stone-500 text-center py-8">まだ履歴がありません</p>
        )}
        {rows.map((r) => {
          const when = new Date(r.created_at)
          const actor = r.actor_staff_id ? staffMap[r.actor_staff_id]?.name ?? '' : ''
          return (
            <div key={r.id} className="border border-stone-100 rounded-xl p-3 text-sm space-y-1">
              <div className="flex items-center gap-2 text-xs text-stone-500 tabular-num">
                <span>{when.getMonth() + 1}/{when.getDate()} {String(when.getHours()).padStart(2, '0')}:{String(when.getMinutes()).padStart(2, '0')}</span>
                <span className="px-1.5 py-0.5 rounded bg-stone-100">{actionLabel(r.action)}</span>
                {actor && <span>{actor}</span>}
                {r.reason && <span className="ml-auto text-[10px]">{r.reason}</span>}
              </div>
              <div className="grid grid-cols-2 gap-2 text-xs">
                <SnapshotCell label="変更前" snap={r.before} staffMap={staffMap} />
                <SnapshotCell label="変更後" snap={r.after} staffMap={staffMap} />
              </div>
              {r.action === 'update' && r.before && r.shift_id && (
                <button
                  onClick={() => restore(r)}
                  disabled={restoring === r.id}
                  className="text-xs px-3 py-1.5 rounded-lg border border-stone-200 text-stone-700 hover:bg-stone-50 disabled:opacity-50"
                >
                  {restoring === r.id ? '復元中…' : 'この状態に戻す'}
                </button>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}

function actionLabel(a: LogRow['action']): string {
  if (a === 'insert') return '追加'
  if (a === 'update') return '更新'
  if (a === 'delete') return '削除'
  return '公開'
}

function SnapshotCell({ label, snap, staffMap }: { label: string; snap: ShiftSnapshotish; staffMap: Record<string, StaffRow> }) {
  if (!snap) {
    return <div className="text-stone-400">{label}: （なし）</div>
  }
  const staffRow = snap.staff_id ? staffMap[snap.staff_id] : null
  const staffName = staffRow?.name ?? snap.staff_id ?? '担当未定'
  const loc = (snap.location ?? 'cafe') as keyof typeof LOCATION_META
  return (
    <div className="text-stone-700">
      <div className="text-[10px] text-stone-400">{label}</div>
      <div className="font-semibold flex items-center gap-1.5">
        <span
          className="inline-block w-2 h-2 rounded-full flex-shrink-0"
          style={{ backgroundColor: `var(--job-${staffRow?.job_type ?? 'unset'}-fg)` }}
          title={staffRow?.job_type === 'barista' ? 'バリスタ' : staffRow?.job_type === 'kitchen' ? 'キッチン' : ''}
        />
        <span>{staffName}</span>
      </div>
      <div className="tabular-num">
        {snap.date} {fmtTime(snap.start_time)}–{fmtTime(snap.end_time)}
      </div>
      <div className="text-[10px]">{LOCATION_META[loc]?.label ?? snap.location}{snap.is_draft ? ' (下書き)' : ''}</div>
    </div>
  )
}
