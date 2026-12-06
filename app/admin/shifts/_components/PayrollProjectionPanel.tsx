'use client'
import { useMemo } from 'react'
import { addDays, fmtDate, parseTimeToMin, type ShiftRow, type StaffRow } from './shiftUtils'

type Props = {
  weekAnchor: Date
  staffList: StaffRow[]
  shifts: ShiftRow[]
}

function fmtYen(n: number): string {
  return '¥' + Math.round(n).toLocaleString('ja-JP')
}

export default function PayrollProjectionPanel({ weekAnchor, staffList, shifts }: Props) {
  const weekDates = useMemo(() => {
    const s = new Set<string>()
    for (let i = 0; i < 7; i++) s.add(fmtDate(addDays(weekAnchor, i)))
    return s
  }, [weekAnchor])

  const rows = useMemo(() => {
    const totals: Record<string, { hours: number; count: number }> = {}
    for (const sh of shifts) {
      if (!sh.staff_id) continue
      if (sh.status === 'rejected' || sh.status === 'pending') continue
      if (!weekDates.has(sh.date)) continue
      const mins = parseTimeToMin(sh.end_time) - parseTimeToMin(sh.start_time)
      if (mins <= 0) continue
      const cur = totals[sh.staff_id] ?? { hours: 0, count: 0 }
      cur.hours += mins / 60
      cur.count += 1
      totals[sh.staff_id] = cur
    }
    return staffList
      .filter((s) => s.role !== 'accountant' && totals[s.id])
      .map((s) => {
        const t = totals[s.id]
        const rate = s.hourly_rate ?? 0
        return {
          staff: s,
          hours: Math.round(t.hours * 10) / 10,
          wage: t.hours * rate,
          shiftCount: t.count,
        }
      })
      .sort((a, b) => b.hours - a.hours)
  }, [staffList, shifts, weekDates])

  const totalHours = rows.reduce((acc, r) => acc + r.hours, 0)
  const totalWage = rows.reduce((acc, r) => acc + r.wage, 0)

  if (rows.length === 0) return null

  return (
    <section className="bg-white rounded-2xl shadow-sm p-4" style={{ color: 'var(--brand-ink)' }}>
      <div className="flex items-center justify-between mb-3">
        <h2 className="text-base font-bold">今週の予定人件費</h2>
        <div className="text-xs text-stone-500">時給 × 予定時間（下書き含む）</div>
      </div>
      <div className="grid grid-cols-[1fr_auto_auto_auto] gap-x-3 gap-y-1 text-sm">
        <div className="text-[10px] text-stone-400 font-medium">スタッフ</div>
        <div className="text-[10px] text-stone-400 font-medium text-right tabular-num">本数</div>
        <div className="text-[10px] text-stone-400 font-medium text-right tabular-num">予定時間</div>
        <div className="text-[10px] text-stone-400 font-medium text-right tabular-num">予定金額</div>
        {rows.map((r) => (
          <div key={r.staff.id} className="contents">
            <div className="font-semibold truncate flex items-center gap-1.5">
              <span
                className="inline-block w-2 h-2 rounded-full flex-shrink-0"
                style={{ backgroundColor: `var(--job-${r.staff.job_type ?? 'unset'}-fg)` }}
                title={r.staff.job_type === 'barista' ? 'バリスタ' : r.staff.job_type === 'kitchen' ? 'キッチン' : ''}
              />
              <span className="truncate">{r.staff.name}</span>
            </div>
            <div className="text-right tabular-num">{r.shiftCount}</div>
            <div className="text-right tabular-num">{r.hours}h</div>
            <div className="text-right tabular-num">
              {r.staff.hourly_rate ? fmtYen(r.wage) : <span className="text-stone-400">時給未設定</span>}
            </div>
          </div>
        ))}
        <div className="border-t border-stone-100 col-span-4 my-1" />
        <div className="font-semibold">合計</div>
        <div className="text-right tabular-num">{rows.reduce((a, r) => a + r.shiftCount, 0)}</div>
        <div className="text-right tabular-num">{Math.round(totalHours * 10) / 10}h</div>
        <div className="text-right tabular-num font-semibold">{fmtYen(totalWage)}</div>
      </div>
    </section>
  )
}
