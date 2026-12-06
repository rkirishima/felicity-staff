import type { ShiftLocation } from '@/lib/shift-locations'

/**
 * シフトの表示色を決定する。
 * - 勤務地が cafe 以外 (kitchen_car / event) の場合は **勤務地色を優先** して表示
 * - cafe の場合はスタッフの職種 (barista / kitchen) 色を使う
 * - 職種未設定の場合はニュートラルカラーにフォールバック
 *
 * 管理画面・スタッフ画面共通で利用するため lib 配下に配置している。
 */
export function chipColor(
  staffJobType: string | null | undefined,
  location: ShiftLocation,
): { bgVar: string; fgVar: string; usesLocation: boolean } {
  if (location !== 'cafe') {
    return {
      bgVar: `var(--loc-${location}-bg)`,
      fgVar: `var(--loc-${location}-fg)`,
      usesLocation: true,
    }
  }
  const job = staffJobType ?? 'unset'
  return {
    bgVar: `var(--job-${job}-bg)`,
    fgVar: `var(--job-${job}-fg)`,
    usesLocation: false,
  }
}

export const JOB_LABEL: Record<'barista' | 'kitchen', string> = {
  barista: 'バリスタ',
  kitchen: 'キッチン',
}
