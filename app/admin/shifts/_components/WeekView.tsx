'use client'
import { useMemo } from 'react'
import { LOCATION_META, locationOf } from '@/lib/shift-locations'
import { addDays, chipColor, DOW_JA, fmtDate, fmtTime, type ShiftRow, type StaffRow, weekRangeLabel } from './shiftUtils'
import { alertBadge, detectStaffingAlerts, type TemplateLike } from '@/lib/shifts/staffingRules'

type Props = {
  weekAnchor: Date
  onChangeWeek: (next: Date) => void
  staffList: StaffRow[]
  shifts: ShiftRow[]
  templates?: TemplateLike[]
  holidays?: Record<string, string>
  specialBusinessDays?: string[]
  onAddAt: (staffId: string, date: string) => void
  onEdit: (shift: ShiftRow) => void
  onClonePrevWeek?: () => void
  cafeClosedDow?: number // 0=Sun..6=Sat; defaults to Friday (5)
  selectedDate: string | null
  onSelectDate: (d: string | null) => void
}

export default function WeekView({
  weekAnchor,
  onChangeWeek,
  staffList,
  shifts,
  templates = [],
  holidays = {},
  specialBusinessDays = [],
  onAddAt,
  onEdit,
  onClonePrevWeek,
  cafeClosedDow = 5,
  selectedDate,
  onSelectDate,
}: Props) {
  const days = useMemo(() => Array.from({ length: 7 }, (_, i) => addDays(weekAnchor, i)), [weekAnchor])
  const today = fmtDate(new Date())

  // staff_id -> date -> ShiftRow[]
  const byStaffDate = useMemo(() => {
    const map: Record<string, Record<string, ShiftRow[]>> = {}
    for (const s of shifts) {
      if (!s.staff_id) continue
      if (s.status === 'rejected') continue
      const perStaff = map[s.staff_id] ?? (map[s.staff_id] = {})
      const arr = perStaff[s.date] ?? (perStaff[s.date] = [])
      arr.push(s)
    }
    for (const sid of Object.keys(map)) {
      for (const d of Object.keys(map[sid])) {
        map[sid][d].sort((a, b) => a.start_time.localeCompare(b.start_time))
      }
    }
    return map
  }, [shifts])

  // Only show staff who either have shifts in this week or are flagged as active
  const visibleStaff = useMemo(() => {
    const haveShifts = new Set<string>()
    for (const d of days) {
      const dateStr = fmtDate(d)
      for (const s of shifts) {
        if (s.date === dateStr && s.staff_id) haveShifts.add(s.staff_id)
      }
    }
    return staffList.filter((s) => s.role !== 'accountant' && (haveShifts.has(s.id) || s.role === 'admin' || true))
  }, [staffList, shifts, days])

  return (
    <div className="bg-white rounded-2xl shadow-sm p-4 space-y-4" style={{ color: 'var(--brand-ink)' }}>
      {/* Navigation row */}
      <div className="flex items-center gap-2 flex-wrap">
        <h2 className="text-lg font-bold mr-2">週間シフト</h2>
        <button
          onClick={() => onChangeWeek(addDays(weekAnchor, -7))}
          className="w-9 h-9 rounded-xl border border-stone-200 bg-white text-stone-600 hover:bg-stone-50"
          aria-label="前の週"
        >
          ‹
        </button>
        <div className="px-3 py-1.5 rounded-xl border border-stone-200 bg-white text-sm tabular-num font-medium">
          {weekRangeLabel(weekAnchor)}
        </div>
        <button
          onClick={() => onChangeWeek(addDays(weekAnchor, 7))}
          className="w-9 h-9 rounded-xl border border-stone-200 bg-white text-stone-600 hover:bg-stone-50"
          aria-label="次の週"
        >
          ›
        </button>
        <button
          onClick={() => {
            const s = new Date()
            s.setHours(0, 0, 0, 0)
            const dow = s.getDay()
            const diff = dow === 0 ? -6 : 1 - dow
            s.setDate(s.getDate() + diff)
            onChangeWeek(s)
          }}
          className="px-3 h-9 rounded-xl border border-stone-200 bg-white text-stone-700 text-sm hover:bg-stone-50"
        >
          今日
        </button>
        {onClonePrevWeek && (
          <button
            onClick={onClonePrevWeek}
            className="ml-auto px-3 h-9 rounded-xl border border-stone-200 bg-white text-stone-700 text-sm hover:bg-stone-50"
            title="先週の勤務を下書きとして今週にコピー"
          >
            前週をコピー
          </button>
        )}
      </div>

      {/* Scroll container */}
      <div className="overflow-auto max-h-[72vh] border border-[var(--border-soft)] rounded-xl">
        <div className="week-grid min-w-[760px]">
          {/* Header row */}
          <div className="cell corner">
            <div className="text-xs text-stone-500 text-left px-1">スタッフ</div>
          </div>
          {days.map((d) => {
            const isCafeOff = d.getDay() === cafeClosedDow
            const isToday = fmtDate(d) === today
            const isWeekend = d.getDay() === 0 || d.getDay() === 6
            const dateStr = fmtDate(d)
            const isSelected = selectedDate === dateStr
            const cafeShifts = shifts.filter((s) => s.date === dateStr && (s.location === 'cafe' || s.location == null))
            const staffJobMap: Record<string, 'barista' | 'kitchen' | null | undefined> = {}
            for (const st of staffList) staffJobMap[st.id] = st.job_type ?? null
            const alerts = isCafeOff ? [] : detectStaffingAlerts(dateStr, cafeShifts, templates, staffJobMap, holidays, specialBusinessDays)
            const badge = alertBadge(alerts)
            return (
              <button
                key={dateStr}
                type="button"
                onClick={() => onSelectDate(isSelected ? null : dateStr)}
                className={`cell header text-left ${isSelected ? 'selected' : ''} ${isWeekend ? '' : ''}`}
                aria-pressed={isSelected}
              >
                <div className="flex flex-col items-center">
                  <span className={`text-sm tabular-num ${isToday ? 'font-bold' : ''}`}>
                    {d.getMonth() + 1}/{d.getDate()}（{DOW_JA[d.getDay()]}）
                    {badge && (
                      <span className="ml-1 cursor-help" title={badge.title} aria-label={badge.title}>{badge.icon}</span>
                    )}
                  </span>
                  {isCafeOff && <span className="text-[10px] text-stone-500 mt-0.5">カフェ定休</span>}
                </div>
              </button>
            )
          })}

          {/* Staff rows */}
          {visibleStaff.map((staff) => (
            <StaffRowCells
              key={staff.id}
              staff={staff}
              days={days}
              byDate={byStaffDate[staff.id] ?? {}}
              cafeClosedDow={cafeClosedDow}
              selectedDate={selectedDate}
              onAddAt={onAddAt}
              onEdit={onEdit}
            />
          ))}
        </div>
      </div>

      {/* Legend */}
      <div className="flex items-center gap-x-3 gap-y-1 flex-wrap text-xs text-stone-500">
        <JobSwatch jobKey="barista" label="バリスタ" />
        <JobSwatch jobKey="kitchen" label="キッチン" />
        <LocFillSwatch locKey="kitchen_car" label="キッチンカー" />
        <LocFillSwatch locKey="event" label="イベント" />
        <span className="text-[10px] text-stone-400">※キッチンカー・イベントは勤務地色で優先表示</span>
        <span className="ml-auto">空欄をクリックして勤務を追加</span>
      </div>
    </div>
  )
}

function StaffRowCells({
  staff,
  days,
  byDate,
  cafeClosedDow,
  selectedDate,
  onAddAt,
  onEdit,
}: {
  staff: StaffRow
  days: Date[]
  byDate: Record<string, ShiftRow[]>
  cafeClosedDow: number
  selectedDate: string | null
  onAddAt: (staffId: string, date: string) => void
  onEdit: (shift: ShiftRow) => void
}) {
  return (
    <>
      <div
        className="cell name text-sm"
        style={{
          borderLeft: `4px solid var(--job-${staff.job_type ?? 'unset'}-fg)`,
        }}
      >
        {staff.name}
      </div>
      {days.map((d) => {
        const dateStr = fmtDate(d)
        const shifts = byDate[dateStr] ?? []
        const isSelected = selectedDate === dateStr
        const isCafeOff = d.getDay() === cafeClosedDow
        const hasNonCafe = shifts.some((s) => locationOf(s) !== 'cafe')
        // If cafe is closed and staff has no non-cafe work scheduled, mark cell as off-day (but still clickable).
        const showOff = isCafeOff && shifts.length === 0
        return (
          <div
            key={dateStr}
            className={`cell ${isSelected ? 'selected' : ''} ${showOff ? 'off' : ''}`}
          >
            {shifts.length === 0 ? (
              <button
                type="button"
                onClick={() => onAddAt(staff.id, dateStr)}
                aria-label={`${staff.name} ${dateStr} に勤務を追加`}
                className="w-full h-full min-h-[60px] text-xs text-stone-300 hover:text-stone-500 hover:bg-stone-50 rounded-md"
              >
                {isCafeOff && !hasNonCafe ? '' : '+'}
              </button>
            ) : (
              <div className="flex flex-col gap-1">
                {shifts.map((s) => {
                  const loc = locationOf(s)
                  const meta = LOCATION_META[loc]
                  const { bgVar, fgVar, usesLocation } = chipColor(staff.job_type, loc)
                  return (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => onEdit(s)}
                      className={`text-left px-1.5 py-1 rounded-md border-l-4 transition-colors hover:brightness-95`}
                      style={{
                        backgroundColor: bgVar,
                        color: fgVar,
                        borderLeftColor: fgVar,
                        boxShadow: usesLocation ? `inset 0 0 0 1px ${fgVar}` : undefined,
                        fontWeight: usesLocation ? 600 : undefined,
                      }}
                    >
                      <div className="text-xs font-semibold tabular-num">
                        {fmtTime(s.start_time)}–{fmtTime(s.end_time)}
                      </div>
                      <div className="text-[10px] font-medium opacity-90">
                        {meta.label}
                        {s.is_draft && <span className="ml-1 opacity-70">（下書き）</span>}
                      </div>
                    </button>
                  )
                })}
                <button
                  type="button"
                  onClick={() => onAddAt(staff.id, dateStr)}
                  aria-label={`${staff.name} ${dateStr} にもう1件追加`}
                  className="text-[10px] text-stone-400 hover:text-stone-600"
                >
                  + 追加
                </button>
              </div>
            )}
          </div>
        )
      })}
    </>
  )
}

function LocFillSwatch({ locKey, label }: { locKey: 'kitchen_car' | 'event'; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span
        className="inline-block w-3 h-3 rounded-sm border"
        style={{ backgroundColor: `var(--loc-${locKey}-bg)`, borderColor: `var(--loc-${locKey}-fg)` }}
      />
      {label}
    </span>
  )
}

function JobSwatch({ jobKey, label }: { jobKey: 'barista' | 'kitchen'; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span
        className="inline-block w-3 h-3 rounded-sm border"
        style={{ backgroundColor: `var(--job-${jobKey}-bg)`, borderColor: `var(--job-${jobKey}-fg)` }}
      />
      {label}
    </span>
  )
}
