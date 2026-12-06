'use client'
import { useEffect, useMemo, useRef, useState } from 'react'
import { LOCATION_META, locationOf } from '@/lib/shift-locations'
import { addDays, chipColor, DOW_JA, fmtDate, fmtTime, type ShiftRow, type StaffRow } from './shiftUtils'

type Props = {
  shifts: ShiftRow[]
  staffList: StaffRow[]
  anchorDate: Date
  onChangeAnchor: (d: Date) => void
  onEdit: (shift: ShiftRow) => void
  onAdd: () => void
}

export default function MobileDayList({ shifts, staffList, anchorDate, onChangeAnchor, onEdit, onAdd }: Props) {
  // Walk 21 days from anchor so the user can scroll a bit without reloads.
  const days = useMemo(() => Array.from({ length: 21 }, (_, i) => addDays(anchorDate, i)), [anchorDate])
  const todayStr = fmtDate(new Date())

  const staffMap = useMemo(() => {
    const m: Record<string, StaffRow> = {}
    for (const s of staffList) m[s.id] = s
    return m
  }, [staffList])

  // Group shifts by date.
  const byDate = useMemo(() => {
    const map: Record<string, ShiftRow[]> = {}
    for (const s of shifts) {
      if (!s.staff_id) continue
      if (s.status === 'rejected' || s.status === 'pending') continue
      const arr = map[s.date] ?? (map[s.date] = [])
      arr.push(s)
    }
    for (const d of Object.keys(map)) {
      map[d].sort((a, b) => a.start_time.localeCompare(b.start_time))
    }
    return map
  }, [shifts])

  const todayRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    // On first mount, scroll today's section into view.
    if (todayRef.current) {
      todayRef.current.scrollIntoView({ behavior: 'auto', block: 'start' })
    }
  }, [])

  function jumpToday() {
    const now = new Date()
    now.setHours(0, 0, 0, 0)
    onChangeAnchor(now)
    setTimeout(() => todayRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50)
  }

  return (
    <div className="bg-white rounded-2xl shadow-sm overflow-hidden" style={{ color: 'var(--brand-ink)' }}>
      <div className="flex items-center justify-between px-4 py-3 border-b border-stone-100">
        <div className="text-sm font-semibold">日別リスト</div>
        <button onClick={jumpToday} className="text-xs px-3 py-1.5 border border-stone-200 rounded-lg bg-white">今日</button>
      </div>
      <div className="divide-y divide-stone-100">
        {days.map((d) => {
          const dateStr = fmtDate(d)
          const dayShifts = byDate[dateStr] ?? []
          const isToday = dateStr === todayStr
          return (
            <div key={dateStr} ref={isToday ? todayRef : undefined}>
              <div
                className={`px-4 py-2 text-sm font-semibold ${isToday ? 'bg-[var(--brand-accent-soft)]' : 'bg-stone-50'}`}
              >
                {d.getMonth() + 1}月{d.getDate()}日（{DOW_JA[d.getDay()]}）
              </div>
              {dayShifts.length === 0 ? (
                <div className="px-4 py-3 text-xs text-stone-400">勤務なし</div>
              ) : (
                dayShifts.map((s) => {
                  const loc = locationOf(s)
                  const meta = LOCATION_META[loc]
                  const staff = s.staff_id ? staffMap[s.staff_id] : undefined
                  const { bgVar, fgVar, usesLocation } = chipColor(staff?.job_type, loc)
                  return (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => onEdit(s)}
                      className="w-full flex items-center gap-3 px-4 py-3 text-left hover:bg-stone-50"
                      style={{
                        minHeight: 56,
                        borderLeft: `${usesLocation ? 6 : 4}px solid ${fgVar}`,
                      }}
                    >
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-sm font-semibold truncate">{staff?.name ?? s.staffName ?? '担当未定'}</span>
                          {/* カフェ以外は勤務地バッジを目立たせる */}
                          {usesLocation ? (
                            <span
                              className="text-[10px] px-1.5 py-0.5 rounded font-semibold"
                              style={{
                                backgroundColor: bgVar,
                                color: fgVar,
                              }}
                            >
                              {meta.label}
                            </span>
                          ) : (
                            staff?.job_type && (
                              <span
                                className="text-[10px] px-1.5 py-0.5 rounded font-medium"
                                style={{
                                  backgroundColor: bgVar,
                                  color: fgVar,
                                }}
                              >
                                {staff.job_type === 'barista' ? 'バリスタ' : 'キッチン'}
                              </span>
                            )
                          )}
                          {s.is_draft && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-stone-200 text-stone-600">下書き</span>
                          )}
                        </div>
                        {!usesLocation && (
                          <span className={`inline-block text-[10px] px-1.5 py-0.5 rounded mt-1 loc-${loc}`}>{meta.label}</span>
                        )}
                      </div>
                      <div className="tabular-num text-[17px] font-semibold flex-shrink-0">
                        {fmtTime(s.start_time)}–{fmtTime(s.end_time)}
                      </div>
                      <span className="text-stone-300 text-lg flex-shrink-0" aria-hidden="true">›</span>
                    </button>
                  )
                })
              )}
            </div>
          )
        })}
      </div>
      <button
        onClick={onAdd}
        className="w-full py-3 flex items-center justify-center gap-2 text-white font-semibold"
        style={{ backgroundColor: 'var(--brand-accent)' }}
      >
        <span className="text-base leading-none">＋</span> シフトを追加
      </button>
    </div>
  )
}
