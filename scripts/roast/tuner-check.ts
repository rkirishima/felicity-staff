// 自動補正（lib/roast/tuner.ts）の動作確認。DB は使わない。
//   npx tsx scripts/roast/tuner-check.ts
import assert from 'node:assert/strict'
import { tuneRecipe, valueAt, type TuneInput } from '../../lib/roast/tuner'
import type { CurveDigest, RoastFlag } from '../../lib/roast/curve'
import type { RecipeStep, RecipeTargets } from '../../lib/roast/recipe'

// 3.6kg シティの例（PNG 25/26 の確定レシピに近い形）
const steps: RecipeStep[] = [
  { t: 0, bt: null, gas: 30, fan: 30, drum: 62 },
  { t: 65, bt: 95, gas: 60, fan: null },
  { t: 120, bt: 110, gas: 75, fan: null },
  { t: 200, bt: 130, gas: 85, fan: null },
  { t: 300, bt: 152, gas: 90, fan: 50 },
  { t: 450, bt: 185, gas: 80, fan: null },
  { t: 490, bt: 192, gas: 70, fan: null },
  { t: 520, bt: 200, gas: 60, fan: 70 },
  { t: 580, bt: 208, gas: 50, fan: null },
]
const targets: RecipeTargets = { tp_s: 65, yellow_s: 300, fc_s: 520, fc_c: 200, drop_s: 640, drop_c: 216, dev_s: 120, dtr_pct: 18.8, wl_lo: 14.5, wl_hi: 15.5 }
const flag = (code: RoastFlag['code'], severity: RoastFlag['severity']): RoastFlag => ({ code, severity, message: code })
const digest = (over: Partial<CurveDigest>): CurveDigest => ({
  tp_s: 65, tp_c: 80, dry_end_s: 300, t175_s: 410, fc_s: 520, fc_c: 200, drop_s: 640, drop_c: 216, dev_s: 120, dtr_pct: 18.8,
  maillard_s: 220, ror_at: [], ror_peak: 18, ror_at_fc: 11, ror_at_drop: 7, controls: [], flags: [], ...over,
})
const base = (over: Partial<TuneInput>): TuneInput => ({ steps, targets, batch_kg: 3.6, digest: digest({}), actual_kg: 3.6, weight_loss_pct: 15, actual_steps: steps, ...over })

// 1. 目標どおり → 変更なし
{
  const r = tuneRecipe(base({}))
  assert.equal(r.status, 'no_change', r.reason)
}

// 2. フリック（強）→ 1ハゼ前の段を -5%、後ろの段は超えない
{
  const r = tuneRecipe(base({ digest: digest({ flags: [flag('flick_before_drop', 'bad')] }) }))
  assert.equal(r.status, 'changed')
  const c = r.changes.find((x) => x.knob === 'precrack_gas')!
  assert.ok(c, 'precrack change')
  assert.equal(c.to, (c.from as number) - 5)
  for (const s of r.steps) if (s.t > (c.t as number) && s.gas != null) assert.ok(s.gas <= (c.to as number), `gas after cut ${s.t}:${s.gas}`)
  assert.equal(valueAt(r.steps, 0, 'gas'), 30, 'charge gas untouched')
  console.log('flick →', r.changes.map((x) => x.text).join(' / '))
}

// 3. 1ハゼが40秒遅い（150°C は目標どおり）→ メイラードのガス +5（上限）
{
  const r = tuneRecipe(base({ digest: digest({ fc_s: 560, drop_s: 680, dev_s: 120 }) }))
  const c = r.changes.find((x) => x.knob === 'ramp_gas')!
  assert.ok(c, r.reason)
  assert.equal((c.to as number) - (c.from as number), 5)
  console.log('fc late →', c.text)
}

// 4. 150°C が30秒遅い → 乾燥のガス +5、1ハゼ側は同じ回に触らない
{
  const r = tuneRecipe(base({ digest: digest({ dry_end_s: 330, fc_s: 545, drop_s: 665 }) }))
  assert.ok(r.changes.some((x) => x.knob === 'dry_gas'))
  assert.ok(!r.changes.some((x) => x.knob === 'ramp_gas'))
  console.log('dry slow →', r.changes.find((x) => x.knob === 'dry_gas')!.text)
}

// 5. 重量減が帯より1%多い → ドロップを約2.7°C下げる
{
  const r = tuneRecipe(base({ weight_loss_pct: 16.5 }))
  const c = r.changes.find((x) => x.knob === 'drop_c')!
  assert.ok(c, r.reason)
  assert.ok((c.to as number) < 216 && (c.to as number) > 212.5, `drop ${c.to}`)
  console.log('wl high →', c.text, '|', c.why)
}

// 6. レシピどおりに焼いていない（ガスが平均20%違う）→ 実際の操作を土台に
{
  const actual = steps.map((s) => ({ ...s, gas: s.gas != null ? Math.max(15, s.gas - 20) : null }))
  const r = tuneRecipe(base({ actual_steps: actual }))
  assert.equal(r.base, 'actual')
  assert.ok(r.changes.some((x) => x.knob === 'rebase'))
}

// 7. 前回 +5 → 今回 −5 になる時は半分に
{
  const r = tuneRecipe(base({
    digest: digest({ flags: [flag('flick_before_drop', 'bad')] }),
    last_changes: [{ knob: 'precrack_gas', t: 490, from: 65, to: 70, text: '', why: '' }],
  }))
  const c = r.changes.find((x) => x.knob === 'precrack_gas')!
  assert.equal((c.from as number) - (c.to as number), 3)
}

// 8. バッチ違い・大きくずれた焙煎は補正しない
assert.equal(tuneRecipe(base({ actual_kg: 2 })).status, 'skipped')
assert.equal(tuneRecipe(base({ digest: digest({ fc_s: 700, drop_s: 820 }) })).status, 'skipped')

// 9. 1ハゼ後の勢いが強すぎる（上げ幅 +20°C / 目標 +16°C）→ 1ハゼ前の段を下げる
{
  const r = tuneRecipe(base({ digest: digest({ drop_c: 220, ror_at_drop: 11, flags: [flag('high_ror_at_drop', 'warn')] }) }))
  const c = r.changes.find((x) => x.knob === 'precrack_gas')!
  assert.ok(c && (c.to as number) < (c.from as number), r.reason)
  console.log('too hot after FC →', c.text, '|', c.why)
}

// 10. 1ハゼ温度が大きくずれた（取り方のずれ）→ ドロップ目標は追従しない
{
  const r = tuneRecipe(base({ digest: digest({ fc_c: 193, drop_c: 209 }) }))
  assert.ok(!r.changes.some((x) => x.knob === 'drop_c'), r.reason)
}

console.log('tuner-check: all passed')
