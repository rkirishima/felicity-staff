// シフトの最低スタッフィング要件を判定する:
// - バリスタ: 営業時間を完全カバー必須（穴があると danger）
// - 基本 2 名以上（1 バリスタ + 1 キッチン、または 2 バリスタ）
//   キッチンは数時間だけでも OK
//   「バリスタ限定」日（Wed/Thu 等テンプレ名に「バリスタ限定」を含む）は 2 名ルールを免除
//
// 営業時間は shift_templates から導出（day_type の templates の union）。
// 日付別テンプレートがない日は営業日ではないと判断し判定しない。

export type DayAlert = {
  severity: 'warning' | 'danger'
  code: 'no_barista' | 'barista_gap' | 'no_kitchen_single_barista'
  message: string
}

export type ShiftLike = {
  staff_id: string | null
  date: string
  start_time: string
  end_time: string
  status: string
}

export type TemplateLike = {
  day_type: string
  name: string
  start_time: string
  end_time: string
}

export type StaffJobMap = Record<string, 'barista' | 'kitchen' | null | undefined>

function parseTime(t: string): number {
  const [h, m] = t.slice(0, 5).split(':').map((x) => parseInt(x, 10))
  return (h || 0) * 60 + (m || 0)
}

function fmtTime(min: number): string {
  const h = Math.floor(min / 60)
  const m = min % 60
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
}

function mergeIntervals(intervals: Array<[number, number]>): Array<[number, number]> {
  if (intervals.length === 0) return []
  const sorted = [...intervals].sort((a, b) => a[0] - b[0])
  const out: Array<[number, number]> = [[sorted[0][0], sorted[0][1]]]
  for (let i = 1; i < sorted.length; i++) {
    const last = out[out.length - 1]
    const [s, e] = sorted[i]
    if (s <= last[1]) last[1] = Math.max(last[1], e)
    else out.push([s, e])
  }
  return out
}

function computeGaps(covered: Array<[number, number]>, start: number, end: number): Array<[number, number]> {
  const gaps: Array<[number, number]> = []
  let cursor = start
  for (const [s, e] of covered) {
    if (s > cursor) gaps.push([cursor, Math.min(s, end)])
    cursor = Math.max(cursor, e)
    if (cursor >= end) break
  }
  if (cursor < end) gaps.push([cursor, end])
  return gaps.filter(([s, e]) => e > s)
}

/** 'YYYY-MM-DD' からテンプレートの day_type を導出。 */
export function dayTypeOf(
  dateStr: string,
  holidays: Record<string, string>,
  specialDays: string[],
): string {
  const d = new Date(dateStr + 'T12:00:00')
  const dow = d.getDay()
  if (dow === 0 || dow === 6 || holidays[dateStr] || specialDays.includes(dateStr)) {
    return 'weekend'
  }
  return ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'][dow]
}

export function detectStaffingAlerts(
  dateStr: string,
  shifts: ShiftLike[],
  templates: TemplateLike[],
  staffJobMap: StaffJobMap,
  holidays: Record<string, string>,
  specialDays: string[],
): DayAlert[] {
  const dayType = dayTypeOf(dateStr, holidays, specialDays)
  const dayTemplates = templates.filter((t) => t.day_type === dayType)
  if (dayTemplates.length === 0) return [] // 営業日ではない（テンプレ無し）

  // 営業時間 = テンプレートの union
  const templateIntervals: Array<[number, number]> = dayTemplates.map((t) => [parseTime(t.start_time), parseTime(t.end_time)])
  const merged = mergeIntervals(templateIntervals)
  const windowStart = Math.min(...merged.map(([s]) => s))
  const windowEnd = Math.max(...merged.map(([, e]) => e))

  // 「バリスタ限定」日: 2 人ルールを免除
  const baristaOnly = dayTemplates.every((t) => /バリスタ限定/.test(t.name))

  // 承認済み・担当付きシフトのみ対象（下書き・pending・募集中は確定扱いしない）
  const approved = shifts.filter(
    (s) => s.date === dateStr && s.status === 'approved' && s.staff_id,
  )
  const baristaShifts = approved.filter((s) => staffJobMap[s.staff_id!] === 'barista')
  const kitchenShifts = approved.filter((s) => staffJobMap[s.staff_id!] === 'kitchen')

  const alerts: DayAlert[] = []

  // バリスタ カバレッジ
  if (baristaShifts.length === 0) {
    alerts.push({ severity: 'danger', code: 'no_barista', message: 'バリスタ 0 名' })
  } else {
    const covered = mergeIntervals(baristaShifts.map((s) => [parseTime(s.start_time), parseTime(s.end_time)]))
    const gaps = computeGaps(covered, windowStart, windowEnd)
    if (gaps.length > 0) {
      const gapStr = gaps.map(([s, e]) => `${fmtTime(s)}〜${fmtTime(e)}`).join(', ')
      alerts.push({ severity: 'danger', code: 'barista_gap', message: `バリスタ時間空き ${gapStr}` })
    }
  }

  // 「2 人以上」ルール（バリスタ限定日は免除）
  if (!baristaOnly) {
    if (kitchenShifts.length === 0 && baristaShifts.length < 2) {
      alerts.push({
        severity: 'warning',
        code: 'no_kitchen_single_barista',
        message: 'キッチン 0 名 (バリスタ 1 名のみ・2 人体制未達)',
      })
    }
  }

  return alerts
}

/** バッジ表示用のサマリ: 最も重い severity とアイコン。 */
export function alertBadge(alerts: DayAlert[]): { icon: string; severity: 'warning' | 'danger'; title: string } | null {
  if (alerts.length === 0) return null
  const danger = alerts.find((a) => a.severity === 'danger')
  const target = danger ?? alerts[0]
  return {
    icon: target.severity === 'danger' ? '🚨' : '⚠️',
    severity: target.severity,
    title: alerts.map((a) => a.message).join(' / '),
  }
}
