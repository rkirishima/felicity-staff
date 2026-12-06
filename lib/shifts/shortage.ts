import { getHolidaysOf } from 'japanese-holidays'
import type { ShiftRow, StaffRow } from '@/app/admin/shifts/_components/shiftUtils'

export type RequiredHeadcountRow = {
  id: string
  location: string
  day_type: 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun' | 'weekend' | 'holiday' | null
  override_date: string | null
  start_time: string
  end_time: string
  required_count: number
  required_skill?: string | null
  note?: string | null
}

// Staff skill is stored as comma/space-separated keywords (e.g. "barista,kitchen").
// A rule requires a skill if its required_skill is a substring of the staff skill.
function staffHasSkill(staffSkill: string | null | undefined, requiredSkill: string | null | undefined): boolean {
  if (!requiredSkill) return true
  if (!staffSkill) return false
  const normalize = (v: string) => v.toLowerCase().replace(/\s+/g, ',')
  const required = normalize(requiredSkill)
  const owned = normalize(staffSkill)
  if (required.includes(',')) {
    return required.split(',').some((r) => r && owned.includes(r))
  }
  return owned.includes(required)
}

const DOW_CODES = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const

function parseTimeToMin(t: string): number {
  if (!t) return 0
  const [h, m] = t.slice(0, 5).split(':').map((x) => parseInt(x, 10))
  return (h || 0) * 60 + (m || 0)
}

function minToTime(mins: number): string {
  const h = Math.floor(mins / 60)
  const m = mins % 60
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
}

/**
 * Resolve the applicable required-count rules for a date + location.
 * Override rows (override_date = date) replace day_type rows for that date.
 * When no override exists, rows whose day_type matches the date's classification apply.
 * Classification order: holiday > weekend (Sat/Sun) > dow code (mon..fri).
 */
export function rulesForDate(
  rules: RequiredHeadcountRow[],
  location: string,
  dateStr: string,
  specialBusinessDays: Set<string> = new Set(),
): RequiredHeadcountRow[] {
  const inLoc = rules.filter((r) => r.location === location)
  const overrides = inLoc.filter((r) => r.override_date === dateStr)
  if (overrides.length > 0) return overrides

  const d = new Date(dateStr + 'T12:00:00')
  const dow = d.getDay()
  const y = d.getFullYear()
  const holidays = getHolidaysOf(y) ?? []
  const isHoliday = holidays.some((h: { month: number; date: number }) => {
    const m = String(h.month).padStart(2, '0')
    const dd = String(h.date).padStart(2, '0')
    return `${y}-${m}-${dd}` === dateStr
  })
  const isWeekend = dow === 0 || dow === 6 || specialBusinessDays.has(dateStr)
  const dowCode = DOW_CODES[dow]

  const candidates: string[] = []
  if (isHoliday) candidates.push('holiday')
  if (isWeekend) candidates.push('weekend')
  candidates.push(dowCode)

  for (const dt of candidates) {
    const matched = inLoc.filter((r) => r.day_type === dt && r.override_date === null)
    if (matched.length > 0) return matched
  }
  return []
}

export type ShortageInterval = {
  location: string
  startMin: number
  endMin: number
  startTime: string
  endTime: string
  required: number
  actual: number
  shortBy: number
  requiredSkill?: string | null
}

/**
 * For a date + location, compute the intervals during which actual < required.
 * Works on 30-minute slot resolution. Only non-rejected shifts at the given
 * location are counted. Multiple shifts for the same staff are collapsed.
 */
export function computeShortages(
  date: string,
  location: string,
  rules: RequiredHeadcountRow[],
  shifts: ShiftRow[],
  specialBusinessDays: Set<string> = new Set(),
  staffSkills: Record<string, string | null | undefined> = {},
): ShortageInterval[] {
  const dayRules = rulesForDate(rules, location, date, specialBusinessDays)
  if (dayRules.length === 0) return []

  const dayShifts = shifts.filter(
    (s) =>
      s.date === date &&
      s.staff_id &&
      s.status !== 'rejected' &&
      s.status !== 'pending' &&
      (s.location ?? 'cafe') === location,
  )

  const SLOT = 30
  const slots: ShortageInterval[] = []
  const startMin = Math.min(...dayRules.map((r) => parseTimeToMin(r.start_time)))
  const endMin = Math.max(...dayRules.map((r) => parseTimeToMin(r.end_time)))

  for (let t = startMin; t < endMin; t += SLOT) {
    const slotEnd = t + SLOT
    const active = dayRules.filter(
      (r) => parseTimeToMin(r.start_time) <= t && parseTimeToMin(r.end_time) >= slotEnd,
    )
    if (active.length === 0) continue
    // Pick the strictest (highest required_count) rule for this slot. If any
    // active rule carries a required_skill, carry it over so the UI can show it.
    const required = Math.max(...active.map((r) => r.required_count))
    const requiredSkill = active.find((r) => r.required_skill)?.required_skill ?? null

    const staffHere = new Set<string>()
    for (const s of dayShifts) {
      const ss = parseTimeToMin(s.start_time)
      const se = parseTimeToMin(s.end_time)
      if (!(ss < slotEnd && se > t)) continue
      if (requiredSkill && !staffHasSkill(staffSkills[s.staff_id!], requiredSkill)) continue
      staffHere.add(s.staff_id!)
    }
    const actual = staffHere.size
    if (actual < required) {
      const last = slots[slots.length - 1]
      if (last && last.endMin === t && last.required === required && last.actual === actual && last.requiredSkill === requiredSkill) {
        last.endMin = slotEnd
        last.endTime = minToTime(slotEnd)
      } else {
        slots.push({
          location,
          startMin: t,
          endMin: slotEnd,
          startTime: minToTime(t),
          endTime: minToTime(slotEnd),
          required,
          actual,
          shortBy: required - actual,
          requiredSkill,
        })
      }
    }
  }
  return slots
}

export type CandidateStatus =
  | 'hope_covers' // 希望時間内
  | 'hope_overlaps' // 希望が一部重なる
  | 'available' // 他の勤務なし
  | 'free_window' // 他の勤務あるが、この時間帯は空いている
  | 'conflict' // 他会場で勤務中 / 重なる承認済み勤務あり
  | 'declined' // 希望未提出 or 勤務不可の申し出

export type Candidate = {
  staff: StaffRow
  status: CandidateStatus
  hopeInterval?: { start: string; end: string }
  conflictInterval?: { start: string; end: string; location: string }
  canAddAsDraft: boolean
  suggestedStart: string
  suggestedEnd: string
}

/**
 * For a gap (date, location, start-end), find who can fill it.
 * - approved shifts on that date whose interval overlaps the gap → conflict
 * - pending shifts (希望) whose interval covers the gap → hope_covers
 * - otherwise → available / free_window / declined
 */
export function findCandidates(
  date: string,
  gapLocation: string,
  gapStart: string,
  gapEnd: string,
  staffList: StaffRow[],
  allShiftsOnDate: ShiftRow[],
  requestShiftsOnDate: ShiftRow[],
  requiredSkill: string | null = null,
): Candidate[] {
  const gs = parseTimeToMin(gapStart)
  const ge = parseTimeToMin(gapEnd)
  const out: Candidate[] = []
  for (const staff of staffList) {
    if (staff.role === 'accountant') continue
    // If the gap requires a skill, filter out staff who don't have it.
    if (requiredSkill && !staffHasSkill(staff.skill, requiredSkill)) continue
    const myApproved = allShiftsOnDate.filter((s) => s.staff_id === staff.id && s.status !== 'rejected' && s.status !== 'pending')
    const myPending = requestShiftsOnDate.filter((s) => s.staff_id === staff.id && s.status === 'pending')

    const overlapping = myApproved.find((s) => {
      const ss = parseTimeToMin(s.start_time)
      const se = parseTimeToMin(s.end_time)
      return ss < ge && se > gs
    })

    if (overlapping) {
      const conflictLocation = overlapping.location ?? 'cafe'
      // Same-location overlap means this staff is already counted in `actual`.
      // They are not a candidate to fill the gap, so skip them entirely.
      if (conflictLocation === gapLocation) continue
      out.push({
        staff,
        status: 'conflict',
        conflictInterval: {
          start: overlapping.start_time.slice(0, 5),
          end: overlapping.end_time.slice(0, 5),
          location: conflictLocation,
        },
        canAddAsDraft: false,
        suggestedStart: gapStart,
        suggestedEnd: gapEnd,
      })
      continue
    }

    const hopeCovers = myPending.find((s) => {
      const ss = parseTimeToMin(s.start_time)
      const se = parseTimeToMin(s.end_time)
      return ss <= gs && se >= ge
    })
    if (hopeCovers) {
      out.push({
        staff,
        status: 'hope_covers',
        hopeInterval: { start: hopeCovers.start_time.slice(0, 5), end: hopeCovers.end_time.slice(0, 5) },
        canAddAsDraft: true,
        suggestedStart: gapStart,
        suggestedEnd: gapEnd,
      })
      continue
    }

    const hopeOverlap = myPending.find((s) => {
      const ss = parseTimeToMin(s.start_time)
      const se = parseTimeToMin(s.end_time)
      return ss < ge && se > gs
    })
    if (hopeOverlap) {
      out.push({
        staff,
        status: 'hope_overlaps',
        hopeInterval: { start: hopeOverlap.start_time.slice(0, 5), end: hopeOverlap.end_time.slice(0, 5) },
        canAddAsDraft: true,
        suggestedStart: minToTime(Math.max(gs, parseTimeToMin(hopeOverlap.start_time))),
        suggestedEnd: minToTime(Math.min(ge, parseTimeToMin(hopeOverlap.end_time))),
      })
      continue
    }

    if (myPending.length === 0) {
      // 希望未提出だが承認済みも重ならない → 可能だが本人意向不明
      out.push({
        staff,
        status: myApproved.length > 0 ? 'free_window' : 'available',
        canAddAsDraft: true,
        suggestedStart: gapStart,
        suggestedEnd: gapEnd,
      })
      continue
    }

    // 希望はあるが対象時間と重ならない
    out.push({
      staff,
      status: 'declined',
      hopeInterval: {
        start: myPending[0].start_time.slice(0, 5),
        end: myPending[0].end_time.slice(0, 5),
      },
      canAddAsDraft: false,
      suggestedStart: gapStart,
      suggestedEnd: gapEnd,
    })
  }

  // Sort: hope_covers > available > free_window > hope_overlaps > declined > conflict
  const order: Record<CandidateStatus, number> = {
    hope_covers: 0,
    available: 1,
    free_window: 2,
    hope_overlaps: 3,
    declined: 4,
    conflict: 5,
  }
  out.sort((a, b) => order[a.status] - order[b.status])
  return out
}
