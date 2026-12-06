import type { ShiftRow } from '@/app/admin/shifts/_components/shiftUtils'

export type AttendanceRow = {
  id: string
  staff_id: string
  date: string
  clock_in: string | null
  clock_out: string | null
  shift_id: string | null
}

export type TimeclockComparison = {
  state: 'pending' | 'on_time' | 'late' | 'early' | 'overtime' | 'undertime' | 'absent'
  lateStartMin?: number
  earlyEndMin?: number
  overtimeMin?: number
  undertimeMin?: number
  clockIn?: string
  clockOut?: string
}

function toLocalMinutes(dateStr: string, isoTs: string): number {
  // isoTs is a timestamptz; interpret as JST (+9) for staff clock-in/out.
  const d = new Date(isoTs)
  const jst = new Date(d.getTime() + 9 * 60 * 60 * 1000)
  return jst.getUTCHours() * 60 + jst.getUTCMinutes()
}

function parseHHMM(t: string): number {
  const [h, m] = t.slice(0, 5).split(':').map((x) => parseInt(x, 10))
  return (h || 0) * 60 + (m || 0)
}

/**
 * Compare a scheduled shift against the attendance row(s) for that staff/date.
 * Returns a classification: pending (shift hasn't happened), on-time, late,
 * early, overtime, or absent. Call the result's badge label for the UI.
 */
export function compareShiftToTimeclock(
  shift: ShiftRow,
  attendance: AttendanceRow[],
  nowMsJst: number,
): TimeclockComparison {
  const shiftDate = shift.date
  const shiftEndMin = parseHHMM(shift.end_time)
  const shiftStartMin = parseHHMM(shift.start_time)

  const nowJst = new Date(nowMsJst + 9 * 60 * 60 * 1000)
  const todayJst = nowJst.toISOString().slice(0, 10)
  const nowMin = nowJst.getUTCHours() * 60 + nowJst.getUTCMinutes()

  const isPast = shiftDate < todayJst || (shiftDate === todayJst && nowMin > shiftEndMin + 10)
  const isLive = shiftDate === todayJst && nowMin >= shiftStartMin && nowMin <= shiftEndMin + 10
  if (!isPast && !isLive) return { state: 'pending' }

  const rows = attendance.filter((a) => a.staff_id === shift.staff_id && a.date === shiftDate)
  // Prefer a row explicitly bound to this shift; otherwise take the latest.
  const bound = rows.find((a) => a.shift_id === shift.id)
  const row = bound ?? rows[rows.length - 1]
  if (!row || (!row.clock_in && !row.clock_out)) return isPast ? { state: 'absent' } : { state: 'pending' }

  const result: TimeclockComparison = { state: 'on_time' }
  if (row.clock_in) {
    const inMin = toLocalMinutes(shiftDate, row.clock_in)
    result.clockIn = `${String(Math.floor(inMin / 60)).padStart(2, '0')}:${String(inMin % 60).padStart(2, '0')}`
    const diff = inMin - shiftStartMin
    if (diff > 5) {
      result.state = 'late'
      result.lateStartMin = diff
    }
  }
  if (row.clock_out) {
    const outMin = toLocalMinutes(shiftDate, row.clock_out)
    result.clockOut = `${String(Math.floor(outMin / 60)).padStart(2, '0')}:${String(outMin % 60).padStart(2, '0')}`
    const diff = outMin - shiftEndMin
    if (diff > 10) {
      result.state = 'overtime'
      result.overtimeMin = diff
    } else if (diff < -10) {
      // Clocked out well before scheduled end
      if (result.state === 'on_time') result.state = 'undertime'
      result.undertimeMin = -diff
    }
  } else if (isPast) {
    // Clocked in but never clocked out
    if (result.state === 'on_time') result.state = 'undertime'
  }
  return result
}

export function comparisonBadge(c: TimeclockComparison): { text: string; tone: 'ok' | 'warn' | 'err' | 'muted' } | null {
  switch (c.state) {
    case 'pending':
      return null
    case 'on_time':
      return { text: '打刻OK', tone: 'ok' }
    case 'late':
      return { text: `${c.lateStartMin ?? 0}分遅刻`, tone: 'warn' }
    case 'early':
      return { text: '早入り', tone: 'muted' }
    case 'overtime':
      return { text: `${c.overtimeMin ?? 0}分残業`, tone: 'warn' }
    case 'undertime':
      return { text: '早退/未打刻', tone: 'warn' }
    case 'absent':
      return { text: '未打刻', tone: 'err' }
    default:
      return null
  }
}
