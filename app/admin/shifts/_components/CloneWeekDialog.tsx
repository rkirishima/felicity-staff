'use client'
import { useCallback, useEffect, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { toast } from 'sonner'
import { getHolidaysOf } from 'japanese-holidays'
import { LOCATION_META, locationOf } from '@/lib/shift-locations'
import { addDays, DOW_JA, fmtDate, fmtTime, startOfWeek, type StaffRow } from './shiftUtils'
import {
  executeWeekClone,
  planWeekClone,
  type ClonePlanRow,
  type CloneSourceShift,
} from '@/lib/shifts/cloneWeek'

type Props = {
  open: boolean
  onClose: () => void
  onDone: () => void
  targetWeekStart: Date
  staffList: StaffRow[]
}

export default function CloneWeekDialog({ open, onClose, onDone, targetWeekStart, staffList }: Props) {
  if (!open) return null
  return <Body onClose={onClose} onDone={onDone} targetWeekStart={targetWeekStart} staffList={staffList} />
}

function Body({ onClose, onDone, targetWeekStart, staffList }: Omit<Props, 'open'>) {
  const supabase = createClient()
  const [loading, setLoading] = useState(false)
  const [plan, setPlan] = useState<ClonePlanRow[]>([])
  const [holidays, setHolidays] = useState<Record<string, string>>({})
  const [committing, setCommitting] = useState(false)
  const [skipIds, setSkipIds] = useState<Set<string>>(new Set())

  const load = useCallback(async () => {
    setLoading(true)
    const sourceStart = addDays(targetWeekStart, -7)
    const targetEnd = addDays(targetWeekStart, 6)
    // Load one query covering both the source week and the target week.
    const { data, error } = await supabase
      .from('shifts')
      .select('id, staff_id, date, start_time, end_time, location, note, status, is_draft')
      .gte('date', fmtDate(sourceStart))
      .lte('date', fmtDate(targetEnd))
    setLoading(false)
    if (error) {
      toast.error('読み込み失敗: ' + error.message)
      return
    }
    const rows = (data ?? []) as CloneSourceShift[]
    const sourceEnd = addDays(targetWeekStart, -1)
    const source = rows.filter((r) => r.date >= fmtDate(sourceStart) && r.date <= fmtDate(sourceEnd))
    const existingTarget = rows.filter((r) => r.date >= fmtDate(targetWeekStart) && r.date <= fmtDate(targetEnd))
    const computed = planWeekClone(source, targetWeekStart, existingTarget)
    setPlan(computed)
    // Precompute holidays spanning both the source and target years.
    const years = new Set<number>()
    for (let i = 0; i < 7; i++) years.add(addDays(targetWeekStart, i).getFullYear())
    const map: Record<string, string> = {}
    for (const y of years) {
      for (const h of getHolidaysOf(y) ?? []) {
        const key = `${y}-${String(h.month).padStart(2, '0')}-${String(h.date).padStart(2, '0')}`
        map[key] = h.name
      }
    }
    setHolidays(map)
  }, [supabase, targetWeekStart])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load()
  }, [load])

  function toggleSkip(id: string) {
    const next = new Set(skipIds)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    setSkipIds(next)
  }

  async function doClone() {
    const active = plan.map((p) =>
      skipIds.has(p.source.id) ? { ...p, willSkip: true, skipReason: p.skipReason ?? '除外' } : p,
    )
    setCommitting(true)
    const res = await executeWeekClone(supabase, active)
    setCommitting(false)
    if (res.error) {
      toast.error('コピー失敗: ' + res.error)
      return
    }
    toast.success(
      `${res.inserted.length}件を下書きに追加しました` +
        (res.skipped > 0 ? `（${res.skipped}件はスキップ）` : ''),
      {
        action: res.inserted.length > 0
          ? {
              label: 'まとめて取り消す',
              onClick: async () => {
                const { error: delErr } = await supabase.from('shifts').delete().in('id', res.inserted)
                if (delErr) {
                  toast.error('取り消し失敗: ' + delErr.message)
                  return
                }
                toast.success(`${res.inserted.length}件を取り消しました`)
                onDone()
              },
            }
          : undefined,
        duration: 10000,
      },
    )
    onDone()
    onClose()
  }

  const staffMap: Record<string, StaffRow> = {}
  for (const s of staffList) staffMap[s.id] = s
  const insertable = plan.filter((p) => !p.willSkip && !skipIds.has(p.source.id)).length
  const weekLabelStart = targetWeekStart
  const weekLabelEnd = addDays(targetWeekStart, 6)
  const holidayDates = Array.from({ length: 7 }, (_, i) => fmtDate(addDays(targetWeekStart, i))).filter((d) => holidays[d])

  // Group plan by target date for display.
  const byDate: Record<string, ClonePlanRow[]> = {}
  for (const p of plan) {
    const arr = byDate[p.targetDate] ?? (byDate[p.targetDate] = [])
    arr.push(p)
  }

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
          <div>
            <h3 className="text-lg font-bold">前週をコピー</h3>
            <p className="text-xs text-stone-500 tabular-num">
              {weekLabelStart.getFullYear()}年{weekLabelStart.getMonth() + 1}月{weekLabelStart.getDate()}日 –{' '}
              {weekLabelEnd.getMonth() + 1}月{weekLabelEnd.getDate()}日 を対象に下書きを作成
            </p>
          </div>
          <button onClick={onClose} aria-label="閉じる" className="text-stone-400 text-xl leading-none">×</button>
        </div>

        {loading && <p className="text-xs text-stone-400">読み込み中…</p>}

        {holidayDates.length > 0 && (
          <div className="text-xs bg-amber-50 border border-amber-200 rounded-lg p-2 space-y-0.5">
            {holidayDates.map((d) => (
              <div key={d}><span className="tabular-num">{d}</span> は祝日（{holidays[d]}）— そのまま入れるか確認してください</div>
            ))}
          </div>
        )}

        {!loading && plan.length === 0 && (
          <p className="text-sm text-stone-500 text-center py-8">前週に公開済みの勤務がありません</p>
        )}

        {Object.entries(byDate).map(([date, rows]) => {
          const d = new Date(date + 'T12:00:00')
          const isHoliday = !!holidays[date]
          return (
            <div key={date} className="border border-stone-200 rounded-xl overflow-hidden">
              <div className={`px-3 py-2 text-sm font-semibold ${isHoliday ? 'bg-amber-50' : 'bg-stone-50'}`}>
                {d.getMonth() + 1}/{d.getDate()}（{DOW_JA[d.getDay()]}）
                {isHoliday && <span className="ml-2 text-xs text-amber-700">{holidays[date]}</span>}
              </div>
              <div className="divide-y divide-stone-100">
                {rows.map((p) => {
                  const loc = locationOf(p.source)
                  const staff = staffMap[p.source.staff_id!]
                  const skipped = p.willSkip || skipIds.has(p.source.id)
                  return (
                    <label
                      key={p.source.id}
                      className={`flex items-center gap-3 px-3 py-2 text-sm ${skipped ? 'opacity-60 bg-stone-50' : ''}`}
                    >
                      <input
                        type="checkbox"
                        checked={!skipped}
                        disabled={p.willSkip}
                        onChange={() => toggleSkip(p.source.id)}
                        className="w-4 h-4"
                      />
                      <div className="text-sm flex-1 min-w-0">
                        <div className="font-semibold truncate flex items-center gap-1.5">
                          <span
                            className="inline-block w-2 h-2 rounded-full flex-shrink-0"
                            style={{ backgroundColor: `var(--job-${staff?.job_type ?? 'unset'}-fg)` }}
                            title={staff?.job_type === 'barista' ? 'バリスタ' : staff?.job_type === 'kitchen' ? 'キッチン' : ''}
                          />
                          <span className="truncate">{staff?.name ?? '担当未定'}</span>
                        </div>
                        <div className="text-xs tabular-num">
                          {fmtTime(p.source.start_time)}–{fmtTime(p.source.end_time)}
                        </div>
                      </div>
                      <span className={`text-[10px] px-1.5 py-0.5 rounded loc-${loc}`}>{LOCATION_META[loc].label}</span>
                      {p.willSkip && (
                        <span className="text-[10px] text-stone-500">{p.skipReason}</span>
                      )}
                    </label>
                  )
                })}
              </div>
            </div>
          )
        })}

        {plan.length > 0 && (
          <div className="flex gap-2 pt-2 sticky bottom-0 bg-white">
            <button onClick={onClose} className="flex-1 py-3 bg-white border-2 border-stone-200 text-stone-700 rounded-xl text-sm font-medium">
              戻る
            </button>
            <button
              onClick={doClone}
              disabled={committing || insertable === 0}
              className="flex-1 py-3 text-white rounded-xl text-sm font-semibold disabled:opacity-50"
              style={{ backgroundColor: 'var(--brand-accent)' }}
            >
              {committing ? 'コピー中…' : `${insertable}件を下書きに追加`}
            </button>
          </div>
        )}
      </div>
    </div>
  )
}

// Keep startOfWeek re-export for callers that want to compute the target week.
export { startOfWeek }
