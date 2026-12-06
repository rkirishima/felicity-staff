'use client'
import { useMemo } from 'react'
import { LOCATION_META, locationOf, type ShiftLocation } from '@/lib/shift-locations'
import { chipColor, fmtDate, fmtTime, type ShiftRow, type StaffRow } from './shiftUtils'
import { computeShortages, type RequiredHeadcountRow } from '@/lib/shifts/shortage'
import { alertBadge, detectStaffingAlerts, type TemplateLike } from '@/lib/shifts/staffingRules'

type Props = {
  viewMonth: Date
  shifts: ShiftRow[]
  staffList: StaffRow[]
  rules: RequiredHeadcountRow[]
  templates: TemplateLike[]
  specialBusinessDays: string[]
  holidays: Record<string, string>
  cafeClosedDow?: number // defaults to Friday (5)
  locationFilter: 'all' | ShiftLocation
  staffFilter: 'all' | string
  selectedDate: string | null
  highlightedRequest?: ShiftRow | null
  onSelectDate: (d: string | null) => void
  onEditShift: (shift: ShiftRow) => void
  onAddAt: (date: string) => void
  maxCellRows?: number
}

const DOW_HEADER = ['日', '月', '火', '水', '木', '金', '土'] as const

export default function MonthView({
  viewMonth,
  shifts,
  staffList,
  rules,
  templates,
  specialBusinessDays,
  holidays,
  cafeClosedDow = 5,
  locationFilter,
  staffFilter,
  selectedDate,
  highlightedRequest,
  onSelectDate,
  onEditShift,
  onAddAt,
  maxCellRows = 4,
}: Props) {
  const y = viewMonth.getFullYear()
  const m = viewMonth.getMonth()
  const todayStr = fmtDate(new Date())

  // Build 6×7 grid starting from the Sunday on or before the 1st, then trim
  // to as few rows as the month needs (4–6).
  const cells = useMemo(() => {
    const first = new Date(y, m, 1)
    const startDow = first.getDay() // 0=Sun
    const gridStart = new Date(y, m, 1 - startDow)
    const rows = 6
    const list: { date: Date; isCurrentMonth: boolean }[] = []
    for (let i = 0; i < rows * 7; i++) {
      const d = new Date(gridStart)
      d.setDate(gridStart.getDate() + i)
      list.push({ date: d, isCurrentMonth: d.getMonth() === m })
    }
    // Trim trailing rows that are entirely in the next month.
    while (list.length > 7 * 4) {
      const lastWeek = list.slice(-7)
      if (lastWeek.every((c) => !c.isCurrentMonth)) list.splice(-7)
      else break
    }
    return list
  }, [y, m])

  const staffSkills = useMemo(() => {
    const map: Record<string, string | null | undefined> = {}
    for (const s of staffList) map[s.id] = s.skill
    return map
  }, [staffList])
  const staffJobMap = useMemo(() => {
    const map: Record<string, 'barista' | 'kitchen' | null | undefined> = {}
    for (const s of staffList) map[s.id] = s.job_type ?? null
    return map
  }, [staffList])
  const specialSet = useMemo(() => new Set(specialBusinessDays), [specialBusinessDays])
  const staffMap = useMemo(() => {
    const m2: Record<string, StaffRow> = {}
    for (const s of staffList) m2[s.id] = s
    return m2
  }, [staffList])

  // Pre-build per-date data: shifts (filtered by display filters), shortages,
  // and the full unfiltered shift count so the overflow chip is accurate.
  const byDate = useMemo(() => {
    const result: Record<
      string,
      {
        displayed: ShiftRow[]
        totalCount: number
        shortages: Array<{ locationLabel: string; startTime: string; endTime: string; shortBy: number }>
        staffingBadge: ReturnType<typeof alertBadge>
      }
    > = {}
    const specialArr = Array.from(specialSet)
    for (const c of cells) {
      const dateStr = fmtDate(c.date)
      const dayShifts = shifts.filter(
        (s) =>
          s.date === dateStr &&
          s.staff_id &&
          s.status !== 'rejected' &&
          s.status !== 'pending',
      )
      const displayed = dayShifts
        .filter((s) => (locationFilter === 'all' ? true : locationOf(s) === locationFilter))
        .filter((s) => (staffFilter === 'all' ? true : s.staff_id === staffFilter))
        .sort((a, b) => a.start_time.localeCompare(b.start_time))

      const shortages: Array<{ locationLabel: string; startTime: string; endTime: string; shortBy: number }> = []
      // Always compute shortage against the full set (filters never hide a gap).
      for (const loc of ['cafe', 'kitchen_car', 'event'] as const) {
        if (locationFilter !== 'all' && locationFilter !== loc) continue
        const result = computeShortages(dateStr, loc, rules, shifts, specialSet, staffSkills)
        for (const sh of result) {
          shortages.push({ locationLabel: LOCATION_META[loc].label, startTime: sh.startTime, endTime: sh.endTime, shortBy: sh.shortBy })
        }
      }
      // 「バリスタ常駐 + 2名体制」ルールの不足検知。cafe シフトのみ対象。
      const cafeShifts = shifts.filter((s) => s.date === dateStr && (s.location === 'cafe' || s.location == null))
      const alerts = detectStaffingAlerts(dateStr, cafeShifts, templates, staffJobMap, holidays, specialArr)
      const staffingBadge = alertBadge(alerts)
      result[dateStr] = { displayed, totalCount: dayShifts.length, shortages, staffingBadge }
    }
    return result
  }, [cells, shifts, locationFilter, staffFilter, rules, specialSet, staffSkills, templates, staffJobMap, holidays])

  const weeks = useMemo(() => {
    const out: typeof cells[] = []
    for (let i = 0; i < cells.length; i += 7) out.push(cells.slice(i, i + 7))
    return out
  }, [cells])

  return (
    <div className="bg-white rounded-2xl shadow-sm" style={{ color: 'var(--brand-ink)' }}>
      {/* Day-of-week header (sticky under the top controls) */}
      <div className="grid grid-cols-7 border-b border-[var(--border-soft)] sticky top-0 bg-white z-10 rounded-t-2xl">
        {DOW_HEADER.map((d, i) => (
          <div
            key={d}
            className={`text-center text-xs font-semibold py-2 ${i === 0 ? 'text-rose-500' : i === 6 ? 'text-sky-600' : 'text-stone-500'}`}
          >
            {d}
          </div>
        ))}
      </div>
      <div className="grid grid-cols-7 auto-rows-fr">
        {weeks.map((week, wi) => week.map((cell, ci) => {
          const dateStr = fmtDate(cell.date)
          const isToday = dateStr === todayStr
          const isSelected = selectedDate === dateStr
          const isCurrentMonth = cell.isCurrentMonth
          const dow = cell.date.getDay()
          const isSpecialBusiness = specialSet.has(dateStr)
          const isCafeOff = dow === cafeClosedDow && !isSpecialBusiness
          const isHoliday = !!holidays[dateStr]
          const data = byDate[dateStr] ?? { displayed: [], totalCount: 0, shortages: [], staffingBadge: null }
          const visibleShifts = data.displayed.slice(0, maxCellRows)
          const overflow = data.displayed.length - visibleShifts.length
          const highlightHere = highlightedRequest && highlightedRequest.date === dateStr ? highlightedRequest : null
          const highlightStaff = highlightHere && highlightHere.staff_id ? staffMap[highlightHere.staff_id] : null
          const dayNumColor = !isCurrentMonth
            ? 'text-stone-300'
            : isHoliday || dow === 0
            ? 'text-rose-500'
            : dow === 6
            ? 'text-sky-600'
            : 'text-stone-700'
          return (
            <button
              key={`${wi}-${ci}`}
              type="button"
              onClick={() => onSelectDate(isSelected ? null : dateStr)}
              className={`text-left align-top border-r border-b border-[var(--border-soft)] p-1.5 min-h-[112px] transition-colors
                ${!isCurrentMonth ? 'bg-stone-50/70' : ''}
                ${isCafeOff ? 'bg-stone-100' : ''}
                ${isSelected ? 'ring-2 ring-[var(--brand-accent)] ring-inset relative z-10' : ''}
              `}
              aria-pressed={isSelected}
              aria-label={`${cell.date.getMonth() + 1}月${cell.date.getDate()}日 ${data.displayed.length}件`}
            >
              <div className="flex items-start gap-1">
                <span
                  className={`inline-flex items-center justify-center tabular-num text-[13px] sm:text-[15px] font-semibold ${
                    isToday ? 'text-white bg-[var(--brand-accent)] rounded-full w-6 h-6' : `${dayNumColor} w-6 h-6`
                  }`}
                >
                  {cell.date.getDate()}
                </span>
                {data.staffingBadge && isCurrentMonth && !isCafeOff && (
                  <span
                    className="text-[11px] mt-0.5 cursor-help"
                    title={data.staffingBadge.title}
                    aria-label={data.staffingBadge.title}
                  >
                    {data.staffingBadge.icon}
                  </span>
                )}
                {isCafeOff && isCurrentMonth && (
                  <span className="text-[10px] text-stone-500 mt-0.5">カフェ定休</span>
                )}
                {isHoliday && isCurrentMonth && (
                  <span className="text-[9px] text-rose-500 truncate ml-auto mt-1" title={holidays[dateStr]}>{holidays[dateStr]}</span>
                )}
              </div>
              {isCurrentMonth && (
                <div className="mt-1 space-y-[2px]">
                  {visibleShifts.map((s) => {
                    const loc = locationOf(s)
                    const staff = s.staff_id ? staffMap[s.staff_id] : undefined
                    const name = staff?.name.split(' ')[0] ?? (s.staffName ?? '')
                    const { bgVar, fgVar, usesLocation } = chipColor(staff?.job_type, loc)
                    return (
                      <div
                        key={s.id}
                        onClick={(e) => { e.stopPropagation(); onEditShift(s) }}
                        className={`cursor-pointer rounded-sm pl-1.5 pr-1 py-[1px] text-[11px] leading-tight border-l-[3px] ${usesLocation ? 'font-bold' : ''}`}
                        style={{
                          backgroundColor: bgVar,
                          color: fgVar,
                          borderLeftColor: fgVar,
                          boxShadow: usesLocation ? `inset 0 0 0 1px ${fgVar}` : undefined,
                          opacity: s.is_draft ? 0.7 : 1,
                        }}
                        title={`${staff?.name ?? name} ${fmtTime(s.start_time)}–${fmtTime(s.end_time)} ${LOCATION_META[loc].label}${staff?.job_type ? ` / ${staff.job_type === 'barista' ? 'バリスタ' : 'キッチン'}` : ''}`}
                      >
                        {usesLocation && (
                          <span className="text-[9px] opacity-80 mr-1">[{LOCATION_META[loc].label}]</span>
                        )}
                        <span className="font-semibold mr-1 truncate">{name}</span>
                        <span className="tabular-num">{fmtTime(s.start_time)}–{fmtTime(s.end_time)}</span>
                      </div>
                    )
                  })}
                  {overflow > 0 && (
                    <div
                      onClick={(e) => { e.stopPropagation(); onSelectDate(dateStr) }}
                      className="text-[10px] text-stone-500 pl-1 cursor-pointer hover:text-stone-700"
                    >
                      +{overflow}件
                    </div>
                  )}
                  {highlightHere && (() => {
                    const hiLoc = locationOf(highlightHere)
                    const { fgVar } = chipColor(highlightStaff?.job_type, hiLoc)
                    return (
                      <div
                        className="rounded-sm pl-1.5 pr-1 py-[1px] text-[11px] leading-tight border-2 border-dashed"
                        style={{
                          borderColor: fgVar,
                          color: fgVar,
                        }}
                        title={`${highlightStaff?.name ?? ''} 希望 ${fmtTime(highlightHere.start_time)}–${fmtTime(highlightHere.end_time)} ${LOCATION_META[hiLoc].label}`}
                      >
                        <span className="font-semibold mr-1">{highlightStaff?.name.split(' ')[0] ?? ''}</span>
                        <span className="text-[9px] opacity-70">希望</span>
                        <span className="tabular-num ml-1">{fmtTime(highlightHere.start_time)}–{fmtTime(highlightHere.end_time)}</span>
                      </div>
                    )
                  })()}
                  {data.shortages.length > 0 && (
                    <div
                      onClick={(e) => { e.stopPropagation(); onSelectDate(dateStr) }}
                      className="shortage rounded-sm text-[10px] px-1 py-0.5 font-semibold cursor-pointer mt-1"
                    >
                      {data.shortages.length === 1
                        ? `${data.shortages[0].startTime}から${data.shortages[0].shortBy}人不足`
                        : `不足${data.shortages.length}件`}
                    </div>
                  )}
                </div>
              )}
              {isCurrentMonth && data.displayed.length === 0 && !isCafeOff && (
                <div
                  onClick={(e) => { e.stopPropagation(); onAddAt(dateStr) }}
                  className="mt-1 text-[10px] text-stone-400 hover:text-stone-600 cursor-pointer"
                >
                  未配置 +
                </div>
              )}
            </button>
          )
        }))}
      </div>
    </div>
  )
}
