import type { ShiftLocation } from '@/lib/shift-locations'

export type ShiftRow = {
  id: string
  staff_id: string | null
  date: string
  start_time: string
  end_time: string
  status: string
  location: string | null
  note?: string | null
  template_id?: string | null
  is_draft?: boolean | null
  staffName?: string
  isOpen?: boolean
}

export type JobType = 'barista' | 'kitchen'

export type StaffRow = {
  id: string
  name: string
  role: string
  hourly_rate?: number | null
  skill?: string | null
  job_type?: JobType | null
}

export const LOCATION_LABEL: Record<ShiftLocation, string> = {
  cafe: 'カフェ',
  kitchen_car: 'キッチンカー',
  event: 'イベント',
}

export const DOW_JA = ['日', '月', '火', '水', '木', '金', '土']

export function startOfWeek(d: Date): Date {
  const n = new Date(d)
  n.setHours(0, 0, 0, 0)
  const dow = n.getDay()
  const diff = dow === 0 ? -6 : 1 - dow
  n.setDate(n.getDate() + diff)
  return n
}

export function addDays(d: Date, n: number): Date {
  const x = new Date(d)
  x.setDate(x.getDate() + n)
  return x
}

export function fmtDate(d: Date): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${dd}`
}

export function fmtTime(t: string | null | undefined): string {
  return (t ?? '').slice(0, 5)
}

export function parseTimeToMin(t: string): number {
  if (!t) return 0
  const [h, m] = t.slice(0, 5).split(':').map((x) => parseInt(x, 10))
  return (h || 0) * 60 + (m || 0)
}

export function weekRangeLabel(start: Date): string {
  const end = addDays(start, 6)
  const y = start.getFullYear()
  const sm = start.getMonth() + 1
  const sd = start.getDate()
  const em = end.getMonth() + 1
  const ed = end.getDate()
  return `${y}年${sm}月${sd}日-${em}月${ed}日`
}

/**
 * シフトチップの背景/文字色を決定する。
 * - 勤務地が cafe 以外(kitchen_car / event)の場合は **勤務地色を優先** で表示する
 *   （カフェ以外の役割が一目でわかるように）
 * - cafe の場合はスタッフの職種(barista / kitchen) 色を使う
 * - いずれも該当しない場合は未設定カラーにフォールバック
 */
export function chipColor(
  staff: StaffRow | undefined | null,
  location: ShiftLocation,
): { bgVar: string; fgVar: string; usesLocation: boolean } {
  if (location !== 'cafe') {
    return {
      bgVar: `var(--loc-${location}-bg)`,
      fgVar: `var(--loc-${location}-fg)`,
      usesLocation: true,
    }
  }
  const job = staff?.job_type ?? 'unset'
  return {
    bgVar: `var(--job-${job}-bg)`,
    fgVar: `var(--job-${job}-fg)`,
    usesLocation: false,
  }
}
