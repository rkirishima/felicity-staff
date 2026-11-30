// 焙煎後の自動補正（オートチューニング）。サーバー/画面共用の純粋関数で、DB は触らない。
//
// 使ったレシピ（操作表＋目標）と、実際の Probat カーブの要約を比べて、次回のレシピを少しだけ直す。
// 直すのは「ガスの段」「ガスを下げる時刻」「ファン」「ドロップ温度」だけ。ドラムは焙煎中に変えない。
// 実機の操作はしない（提案するだけ）。焙煎担当は表示されたレシピのとおりに焼く。
//
// 効き目（ゲイン）は、この窯の 279 本のカーブから「同じ豆・同じバッチの中のばらつき」で推定（2026-11-30）:
//   - 150°C 到達: 乾燥中の平均ガス +1% → 約 1.0 秒早い（投入温度 +1°C → 約 0.5 秒）
//   - 1ハゼ時刻: 1ハゼ前の平均ガス +1% → 約 2.3 秒早い
//   - 1ハゼ後の RoR: メイラード中の平均ガス +1% → +0.09°C/分
//     （1ハゼ後のガスはほぼ効かない。勢いは1ハゼ前から持ち越すので、直すのは1ハゼ前の段）
//   - 重量減: 1ハゼ→ドロップの温度上昇 +1°C → +0.22%
//   - フリック: 3kg 以上でフリックした焙煎は、1ハゼ45秒前のガスが中央値で 10% 高かった（70% vs 60%）
// 1回に直すのは「前半1つ＋後半1つ＋ドロップ温度」まで。量は計算値の6割、上限はガス ±5%・時刻 ±20秒・
// ドロップ ±3°C。前回と逆向きの補正になったら量を半分にする（行ったり来たりを防ぐ）。

import type { CurveDigest } from './curve'
import type { RecipeStep, RecipeTargets } from './recipe'
import { fmtSec } from './profile'

export const TUNE_GAIN = {
  dryPerGas: 1.0, // 秒 / ガス1%（150°C 到達）
  fcPerGas: 2.3, // 秒 / ガス1%（1ハゼ時刻）
  rorPostPerGas: 0.09, // °C/分 / ガス1%（1ハゼ後の平均RoR）
  wlPerDt: 0.22, // 重量減% / 1°C（1ハゼ→ドロップの上げ幅）
} as const

const DAMP = 0.6
const MAX_GAS = 5
const MAX_SHIFT = 20
const MAX_DROP_C = 3
const MIN_GAS = 15
const BAND = { dry: 15, fc: 15, dT: 1.5, ror: 0.8, wl: 0.3 } as const
// レシピと実際のガス操作の平均差（%）。これを超えたら「レシピどおりに焼いていない」とみなし、
// 今回の実際の操作を土台にして直す（結果が出ているのは実際の操作の方なので）
const FOLLOW_GAP_MAX = 12

export type TuneKnob = 'rebase' | 'dry_gas' | 'ramp_gas' | 'precrack_gas' | 'precrack_time' | 'fan' | 'drop_c'

export type TuneChange = {
  knob: TuneKnob
  t: number | null // 対象の操作の時刻（drop_c / rebase は null）
  from: number | null
  to: number | null
  text: string // 人が読む1行（例「6:40 のガス 75%→70%」）
  why: string
}

export type TuneErrors = {
  dry_s: number | null // 150°C 到達: 実際 − 目標（+ = 遅い）
  fc_s: number | null // 1ハゼ: 実際 − 目標
  dT: number | null // 1ハゼ→ドロップの温度上昇: 実際 − 目標
  dev_s: number | null
  ror_post: number | null // 1ハゼ後の平均RoR: 実際 − 目標（°C/分）
  wl: number | null // 重量減が目標帯からはみ出た量（帯内は 0）
  flick: 'warn' | 'bad' | null
  crash: 'warn' | 'bad' | null
  rise_into_fc: boolean
  high_ror_at_drop: boolean
  follow_gap: number | null // レシピと実際のガスの平均差（%）
}

export type TuneResult = {
  status: 'changed' | 'no_change' | 'skipped'
  reason: string
  base: 'recipe' | 'actual'
  errors: TuneErrors
  changes: TuneChange[]
  steps: RecipeStep[]
  targets: RecipeTargets
}

export type TuneInput = {
  steps: RecipeStep[]
  targets: RecipeTargets
  batch_kg: number
  digest: CurveDigest
  actual_kg: number
  weight_loss_pct: number | null
  /** 今回の実際の操作（lib/roast/best.ts の extractSteps）。レシピと大きく違う時の土台 */
  actual_steps?: RecipeStep[] | null
  /** 前回の自動補正の変更点（逆向きなら量を半分に） */
  last_changes?: TuneChange[] | null
}

const r1 = (n: number) => Math.round(n * 10) / 10
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))
const signed = (n: number) => `${n > 0 ? '+' : n < 0 ? '−' : '±'}${Math.abs(n)}`

function sortSteps(steps: RecipeStep[]): RecipeStep[] {
  return [...(steps ?? [])].map((s) => ({ ...s })).sort((a, b) => a.t - b.t)
}

/** その時刻に効いているガス（またはファン）。操作表は「変えた時だけ値がある」形 */
export function valueAt(steps: RecipeStep[], t: number, key: 'gas' | 'fan'): number | null {
  let v: number | null = null
  for (const s of steps) {
    if (s.t > t) break
    const x = s[key]
    if (x != null) v = x
  }
  return v
}

/** レシピと実際の操作の、投入〜1ハゼのガスの平均差（15秒ごとに比較） */
export function followGap(recipe: RecipeStep[], actual: RecipeStep[], until: number): number | null {
  const a = sortSteps(recipe)
  const b = sortSteps(actual)
  const diffs: number[] = []
  for (let t = 30; t <= until; t += 15) {
    const x = valueAt(a, t, 'gas')
    const y = valueAt(b, t, 'gas')
    if (x != null && y != null) diffs.push(Math.abs(x - y))
  }
  return diffs.length >= 5 ? r1(diffs.reduce((s, v) => s + v, 0) / diffs.length) : null
}

/** 前回と逆向きの補正なら量を半分に（最低2） */
function damped(knob: TuneKnob, delta: number, last: TuneChange[] | null | undefined): number {
  const prev = last?.find((c) => c.knob === knob)
  if (!prev || prev.from == null || prev.to == null || delta === 0) return delta
  const prevSign = Math.sign(prev.to - prev.from)
  if (prevSign !== 0 && Math.sign(delta) === -prevSign) {
    return Math.sign(delta) * Math.min(Math.abs(delta), Math.max(2, Math.round(Math.abs(delta) / 2)))
  }
  return delta
}

/** 1ハゼ前の「下げ」の段: 1ハゼの150秒前〜1ハゼの間で最後にガスを変えた行 */
function precrackIndex(steps: RecipeStep[], fcT: number): number {
  let k = -1
  steps.forEach((s, i) => {
    if (s.gas != null && s.t > 0 && s.t <= fcT && s.t >= fcT - 150) k = i
  })
  return k
}

/** 1ハゼ前の下げの段が無ければ、1ハゼ60秒前に今のガスのまま1行足す（その後で値を直す） */
function ensurePrecrack(steps: RecipeStep[], fcT: number): { steps: RecipeStep[]; k: number } {
  const k = precrackIndex(steps, fcT)
  if (k >= 0) return { steps, k }
  const t = Math.max(60, fcT - 60)
  const gas = valueAt(steps, t, 'gas')
  if (gas == null) return { steps, k: -1 }
  const next = sortSteps([...steps, { t, bt: null, gas, fan: null, drum: null, note: '1ハゼ前の下げ' }])
  return { steps: next, k: next.findIndex((s) => s.t === t && s.note === '1ハゼ前の下げ') }
}

/**
 * 1ハゼ前後の窓（1ハゼの120秒前〜窓の終わり）にあるガスの段をまとめて delta% 動かす。
 * 1ハゼ45秒前に効いている段が窓より前に設定されている時は、1ハゼ60秒前に1行足して窓に入れる。
 * 戻り値: 動かした段の「時刻 前→後」と、1ハゼ45秒前に効くガスの前後
 */
function shiftWindow(steps: RecipeStep[], fcT: number, endT: number, delta: number): { steps: RecipeStep[]; parts: string[]; at45: { from: number; to: number } | null } {
  let next = sortSteps(steps)
  const startT = fcT - 120
  const before45 = valueAt(next, fcT - 45, 'gas')
  const setAt = [...next].reverse().find((x) => x.t <= fcT - 45 && x.gas != null)?.t ?? null
  if (before45 != null && (setAt == null || setAt < startT)) {
    next = sortSteps([...next, { t: Math.max(60, fcT - 60), bt: null, gas: before45, fan: null, drum: null, note: '1ハゼ前の下げ' }])
  }
  const parts: string[] = []
  for (const x of next) {
    if (x.gas == null || x.t <= 0 || x.t < startT || x.t > endT) continue
    const from = x.gas
    const to = clamp(from + delta, MIN_GAS, 100)
    if (to === from) continue
    x.gas = to
    parts.push(`${fmtSec(x.t)} ${from}→${to}%`)
  }
  const after45 = valueAt(next, fcT - 45, 'gas')
  if (delta < 0) {
    const lastIn = [...next].reverse().find((x) => x.gas != null && x.t >= startT && x.t <= endT)
    if (lastIn) capAfter(next, lastIn.t, lastIn.gas as number)
  }
  return { steps: next, parts, at45: before45 != null && after45 != null ? { from: before45, to: after45 } : null }
}

/** 下げた段より後のガスが、その段より高くならないようにする */
function capAfter(steps: RecipeStep[], fromT: number, max: number) {
  for (const s of steps) if (s.t > fromT && s.gas != null && s.gas > max) s.gas = max
}

export function tuneRecipe(input: TuneInput): TuneResult {
  const d = input.digest
  const tg: RecipeTargets = { ...(input.targets ?? {}) }
  const recipeSteps = sortSteps(input.steps)
  const changes: TuneChange[] = []
  const last = input.last_changes ?? null

  const dTt = tg.drop_c != null && tg.fc_c != null ? r1(tg.drop_c - tg.fc_c) : null
  const dTa = d.drop_c != null && d.fc_c != null ? r1(d.drop_c - d.fc_c) : null
  const devT = tg.dev_s ?? (tg.drop_s != null && tg.fc_s != null ? tg.drop_s - tg.fc_s : null)
  const rorT = dTt != null && devT ? dTt / devT * 60 : null
  const rorA = dTa != null && d.dev_s ? dTa / d.dev_s * 60 : null
  const wl = input.weight_loss_pct
  const flag = (code: string) => d.flags?.find((f) => f.code === code) ?? null
  const sev = (code: string): 'warn' | 'bad' | null => {
    const f = flag(code)
    return f ? (f.severity === 'bad' ? 'bad' : 'warn') : null
  }
  const actual = input.actual_steps?.length ? sortSteps(input.actual_steps) : null
  const gap = actual && d.fc_s != null && tg.fc_s != null ? followGap(recipeSteps, actual, Math.min(d.fc_s, tg.fc_s)) : null

  const errors: TuneErrors = {
    dry_s: d.dry_end_s != null && tg.yellow_s != null ? d.dry_end_s - tg.yellow_s : null,
    fc_s: d.fc_s != null && tg.fc_s != null ? d.fc_s - tg.fc_s : null,
    dT: dTa != null && dTt != null ? r1(dTa - dTt) : null,
    dev_s: d.dev_s != null && devT != null ? d.dev_s - devT : null,
    ror_post: rorA != null && rorT != null ? r1(rorA - rorT) : null,
    wl: wl != null && tg.wl_lo != null && tg.wl_hi != null
      ? (wl > tg.wl_hi ? r1(wl - tg.wl_hi) : wl < tg.wl_lo ? r1(wl - tg.wl_lo) : 0)
      : null,
    flick: sev('flick_before_drop'),
    crash: sev('crash_after_fc'),
    rise_into_fc: !!flag('ror_rise_into_fc'),
    high_ror_at_drop: !!flag('high_ror_at_drop'),
    follow_gap: gap,
  }

  const result = (status: TuneResult['status'], reason: string, base: TuneResult['base'], steps: RecipeStep[], targets: RecipeTargets): TuneResult =>
    ({ status, reason, base, errors, changes, steps, targets })
  const skip = (reason: string) => result('skipped', reason, 'recipe', recipeSteps, input.targets ?? {})

  // ── 補正してよい焙煎か ──
  if (Math.abs(input.actual_kg - input.batch_kg) > 0.3) return skip(`バッチが違う（レシピ ${input.batch_kg}kg / 今回 ${input.actual_kg}kg）`)
  if (d.fc_s == null || d.fc_c == null || d.drop_s == null || d.drop_c == null) return skip('1ハゼかドロップが記録されていない')
  if (tg.fc_s == null) return skip('レシピに1ハゼの目標が無い')
  if (!recipeSteps.some((s) => s.gas != null)) return skip('レシピにガスの操作が無い')
  const fcT = tg.fc_s
  if (errors.fc_s != null && Math.abs(errors.fc_s) > 120) {
    return skip(`1ハゼが目標から ${signed(errors.fc_s)}秒ずれている（別の焼き方とみなして補正しない）`)
  }

  // ── 土台: 基本はレシピ。レシピと実際の操作が大きく違う時は、今回の実際の操作 ──
  const base: TuneResult['base'] = gap != null && gap > FOLLOW_GAP_MAX && actual ? 'actual' : 'recipe'
  let steps = base === 'actual' ? sortSteps(actual!) : recipeSteps
  if (base === 'actual') {
    changes.push({
      knob: 'rebase', t: null, from: null, to: null,
      text: '操作表を今回の実際の操作に置き換え',
      why: `レシピとガス操作が平均 ${gap}% 違ったので、結果が出ている実際の操作を土台にした`,
    })
  }

  // ── 後半（1つだけ）: フリック → クラッシュ/1ハゼ前のRoR上昇 → 1ハゼ後の勢い ──
  let backDone = false
  if (errors.flick) {
    // 3kg 以上のフリック焙煎は、1ハゼ前後のガスが中央値で約10%高かった → 窓ごと下げる（1回 −5%、警告は −3%）。
    // クラッシュやドロップ時の高いRoRも出ている時は、勢いの持ち込みがはっきりしているので −5%
    const strong = errors.flick === 'bad' || !!errors.crash || errors.high_ror_at_drop
    const delta = -Math.abs(damped('precrack_gas', strong ? -MAX_GAS : -3, last))
    const w = shiftWindow(steps, fcT, fcT + 30, delta)
    if (w.parts.length) {
      steps = w.steps
      changes.push({
        knob: 'precrack_gas', t: fcT - 45, from: w.at45?.from ?? null, to: w.at45?.to ?? null,
        text: `1ハゼ前後のガス ${signed(delta)}%（${w.parts.join('、')}）`,
        why: '1ハゼ後にRoRが再上昇（フリック）。1ハゼ前に熱を持ち込みすぎ',
      })
      // ガスがもう低いのにフリックが強い → 排気を少し開けて釜の熱を逃がす
      const atFc = valueAt(steps, fcT, 'gas')
      const fan = valueAt(steps, fcT, 'fan')
      const k = precrackIndex(steps, fcT)
      if (errors.flick === 'bad' && atFc != null && atFc <= 35 && fan != null && fan < 85 && k >= 0) {
        const fanTo = Math.min(85, fan + 5)
        steps[k].fan = fanTo
        changes.push({ knob: 'fan', t: steps[k].t, from: fan, to: fanTo, text: `${fmtSec(steps[k].t)} のファン ${fan}→${fanTo}`, why: 'ガスを下げてもフリックが強いので、排気で釜の熱を逃がす' })
      }
      backDone = true
    }
  } else if (errors.crash || errors.rise_into_fc) {
    const k = precrackIndex(steps, fcT)
    const why = errors.crash ? '1ハゼ直後にRoRが急落（クラッシュ）。下げるのが遅い' : '1ハゼ前にRoRが上昇。勢いをつけたまま1ハゼに入っている'
    if (k >= 0 && steps[k].t > fcT - 75) {
      const s = steps[k]
      const oldT = s.t
      const newT = Math.max(fcT - 75, oldT - MAX_SHIFT)
      s.t = newT
      s.bt = null
      changes.push({ knob: 'precrack_time', t: newT, from: oldT, to: newT, text: `${fmtSec(oldT)} のガス下げ（${s.gas}%）を ${fmtSec(newT)} に前倒し`, why })
      backDone = true
    } else if (k >= 0 && errors.crash) {
      // もう早めに下げているのにクラッシュ → 下げ幅を小さく（その前の段との間を取る）
      const s = steps[k]
      const prev = valueAt(steps.filter((x) => x.t < s.t), s.t, 'gas')
      const from = s.gas as number
      if (prev != null && prev > from) {
        const to = Math.min(prev, from + 3)
        s.gas = to
        changes.push({ knob: 'precrack_gas', t: s.t, from, to, text: `${fmtSec(s.t)} のガス ${from}%→${to}%（下げ幅を小さく）`, why })
        backDone = true
      }
    } else if (errors.rise_into_fc) {
      const e = ensurePrecrack(steps, fcT)
      steps = e.steps
      if (e.k >= 0) {
        const s = steps[e.k]
        const from = s.gas as number
        const to = Math.max(MIN_GAS, from - 3)
        s.gas = to
        capAfter(steps, s.t, to)
        changes.push({ knob: 'precrack_gas', t: s.t, from, to, text: `${fmtSec(s.t)} のガス ${from}%→${to}%`, why })
        backDone = true
      }
    }
  }
  if (!backDone && errors.ror_post != null && rorT != null && rorA != null
    && (Math.abs(errors.ror_post) > BAND.ror || errors.high_ror_at_drop)
    && ((errors.dT != null && Math.abs(errors.dT) > BAND.dT) || errors.high_ror_at_drop)) {
    // 1ハゼ後の勢いはメイラード後半のガスで決まる（1ハゼ後のガスはほぼ効かない）→ 1ハゼ前120秒の段を動かす
    let delta = Math.round(clamp(DAMP * (rorT - rorA) / TUNE_GAIN.rorPostPerGas, -MAX_GAS, MAX_GAS))
    delta = damped('precrack_gas', delta, last)
    if (delta !== 0) {
      const w = shiftWindow(steps, fcT, fcT, delta)
      if (w.parts.length) {
        steps = w.steps
        changes.push({
          knob: 'precrack_gas', t: fcT - 45, from: w.at45?.from ?? null, to: w.at45?.to ?? null,
          text: `1ハゼ前のガス ${signed(delta)}%（${w.parts.join('、')}）`,
          why: `1ハゼ後の上げ幅 ${dTa}°C（目標 ${dTt}°C）。1ハゼ後のRoR ${r1(rorA)}→${r1(rorT)}°C/分を狙う`,
        })
        backDone = true
      }
    }
  }

  // ── 前半（1つだけ）: 150°C 到達 → 1ハゼ時刻 ──
  const yellowT = tg.yellow_s ?? null
  if (errors.dry_s != null && Math.abs(errors.dry_s) > BAND.dry) {
    let delta = Math.round(clamp(DAMP * errors.dry_s / TUNE_GAIN.dryPerGas, -MAX_GAS, MAX_GAS)) // + = 遅いので上げる
    delta = damped('dry_gas', delta, last)
    const end = yellowT ?? 270
    let idx = steps.map((s, i) => (s.gas != null && s.t > 0 && s.t < end ? i : -1)).filter((i) => i >= 0)
    if (!idx.length) idx = steps.map((s, i) => (s.gas != null && s.t === 0 ? i : -1)).filter((i) => i >= 0)
    if (idx.length && delta !== 0) {
      const parts: string[] = []
      let first: { from: number; to: number; t: number } | null = null
      for (const i of idx) {
        const s = steps[i]
        const from = s.gas as number
        const to = clamp(from + delta, MIN_GAS, 100)
        s.gas = to
        first ??= { from, to, t: s.t }
        parts.push(`${s.t === 0 ? '投入' : fmtSec(s.t)} ${from}→${to}%`)
      }
      changes.push({
        knob: 'dry_gas', t: first!.t, from: first!.from, to: first!.to,
        text: `乾燥（〜150°C）のガス ${signed(delta)}%（${parts.join('、')}）`,
        why: `150°C 到達が目標より ${Math.abs(errors.dry_s)}秒${errors.dry_s > 0 ? '遅い' : '早い'}`,
      })
    }
  } else if (errors.fc_s != null && Math.abs(errors.fc_s) > BAND.fc) {
    let delta = Math.round(clamp(DAMP * errors.fc_s / TUNE_GAIN.fcPerGas, -MAX_GAS, MAX_GAS)) // + = 遅いので上げる
    delta = damped('ramp_gas', delta, last)
    // フリック/勢いの対策で1ハゼ前を下げた回は、ここでガスを足して打ち消さない
    if (!(backDone && delta > 0) && delta !== 0) {
      // メイラード（150°C の少し前〜1ハゼ120秒前）の段。1ハゼ直前は後半の窓なので触らない
      const start = (yellowT ?? 240) - 30
      const idx = steps.map((s, i) => (s.gas != null && s.t > 0 && s.t >= start && s.t < fcT - 120 ? i : -1)).filter((i) => i >= 0)
      if (idx.length) {
        const parts: string[] = []
        let first: { from: number; to: number; t: number } | null = null
        for (const i of idx) {
          const s = steps[i]
          const from = s.gas as number
          const to = clamp(from + delta, MIN_GAS, 100)
          s.gas = to
          first ??= { from, to, t: s.t }
          parts.push(`${fmtSec(s.t)} ${from}→${to}%`)
        }
        changes.push({
          knob: 'ramp_gas', t: first!.t, from: first!.from, to: first!.to,
          text: `150°C〜1ハゼ前のガス ${signed(delta)}%（${parts.join('、')}）`,
          why: `1ハゼが目標より ${Math.abs(errors.fc_s)}秒${errors.fc_s > 0 ? '遅い' : '早い'}`,
        })
      }
    }
  }

  // ── ドロップ温度: 1ハゼ温度のずれに追従し、重量減が帯から外れたら上げ幅を直す ──
  // 1ハゼ温度は豆・窯でほぼ一定（実測 200.6 ± 3°C）。4°C 以上ずれた時は1ハゼの取り方のずれとみなして追従しない
  const fcDrift = tg.fc_c != null ? d.fc_c - tg.fc_c : 0
  const fcC = tg.fc_c == null ? d.fc_c : Math.abs(fcDrift) <= 4 ? r1(tg.fc_c * 0.7 + d.fc_c * 0.3) : tg.fc_c
  let dTnew = dTt ?? dTa
  let wlWhy: string | null = null
  if (errors.wl != null && Math.abs(errors.wl) >= BAND.wl && dTnew != null) {
    const adj = r1(clamp(-DAMP * errors.wl / TUNE_GAIN.wlPerDt, -MAX_DROP_C, MAX_DROP_C))
    if (adj !== 0) {
      dTnew = r1(dTnew + adj)
      wlWhy = `重量減 ${wl}%（目標 ${tg.wl_lo}〜${tg.wl_hi}%）。1ハゼからの上げ幅を ${dTt ?? dTa}→${dTnew}°C に`
    }
  }
  if (dTnew != null) {
    let dropNew = r1(fcC + dTnew)
    // 重量減での補正でない時（1ハゼ温度への追従だけ）は、1回 ±1.5°C まで
    if (!wlWhy && tg.drop_c != null) dropNew = r1(clamp(dropNew, tg.drop_c - 1.5, tg.drop_c + 1.5))
    if (tg.drop_c == null || Math.abs(dropNew - tg.drop_c) >= 0.5) {
      changes.push({
        knob: 'drop_c', t: null, from: tg.drop_c ?? null, to: dropNew,
        text: `ドロップ ${tg.drop_c ?? '—'}°C→${dropNew}°C`,
        why: wlWhy ?? `1ハゼが ${d.fc_c}°C（目標 ${tg.fc_c ?? '—'}°C）だったので、1ハゼからの上げ幅 ${dTnew}°C を保つ`,
      })
      tg.drop_c = dropNew
    }
    tg.fc_c = fcC
  }

  // ── 仕上げ ──
  steps = sortSteps(steps).map((s) => ({ ...s, gas: s.gas != null ? Math.round(clamp(s.gas, 0, 100)) : s.gas, fan: s.fan != null ? Math.round(clamp(s.fan, 0, 100)) : s.fan }))
  if (tg.fc_s != null && devT != null) {
    tg.dev_s = devT
    tg.drop_s = tg.fc_s + devT
    tg.dtr_pct = r1((devT / tg.drop_s) * 100)
  }

  if (!changes.length) {
    return result('no_change', '目標どおり（150°C・1ハゼ ±15秒、上げ幅 ±1.5°C、フリック・クラッシュなし）', base, recipeSteps, input.targets ?? {})
  }
  return result('changed', changes.map((c) => c.text).join(' / '), base, steps, tg)
}
