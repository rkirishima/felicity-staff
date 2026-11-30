// 焙煎後の自動補正を DB につなぐ部分。サーバー専用（service role のクライアントを渡す）。
//
// 1. Probat のカーブが焙煎ログに紐づいたら（cron /api/cron/roast-autotune）、その焙煎で使ったレシピを探す
// 2. lib/roast/tuner.ts で「次回はここをこう変える」を計算する
// 3. 変える所があれば、同じ 豆×バッチ×レベル に「自動補正の版」（source='tuned'）を作り、
//    前の自動補正の版は「過去」にする。確定レシピには触らない（新しい版が優先で表示され、確定ボタンで昇格できる）
// 4. 結果は roast_tunings に1カーブ1行で残す（同じカーブを二重に補正しない）
import type { SupabaseClient } from '@supabase/supabase-js'
import type { RoastLevel } from '@/lib/roast-profiles'
import { sendTelegramMessage } from '@/lib/telegram'
import { digestCurve, type CurveRow } from './curve'
import { extractSteps, recordingProblem, watchLine } from './best'
import { activeInGroup, batchBucket, LEVELS, pickRecipe, type Recipe, type RecipeTune } from './recipe'
import { tuneRecipe, type TuneChange } from './tuner'
import { weightLoss } from './data'

export const RECIPE_COLS = 'id, bean_id, batch_kg, roast_level, status, source, source_curve_id, charge_temp_c, drum_pct, steps, targets, watch, why, score, confirmed_by, confirmed_at, updated_at, parent_id, version, tune'

export type AutotuneOutcome = {
  curve_id: string
  status: 'changed' | 'no_change' | 'skipped' | 'already'
  reason: string
  log_id?: string | null
  base_recipe_id?: string | null
  new_recipe_id?: string | null
  changes?: TuneChange[]
}

type CurveWithLog = CurveRow & {
  roast_log_id: string | null
  roasted_at: string
  batch_kg: number | null
  weight_loss_pct: number | null
  roast_logs: { id: string; bean_id: string; green_kg: number; roasted_kg: number | null; roast_level: string | null; profile_id: string | null } | null
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const jstDate = (iso: string) => new Date(new Date(iso).getTime() + 9 * 3600e3).toISOString().slice(0, 10)
const LEVEL_JA: Record<RoastLevel, string> = { light: '浅煎り', city: 'シティ', medium: '中煎り', dark: '深煎り' }

/**
 * カーブ1本を自動補正にかける。
 * baseRecipeId を渡すとその版を土台にする（「改善版を作る」ボタン用）。force は同じカーブの結果を消してやり直す。
 */
export async function autotuneCurve(
  sb: SupabaseClient,
  curveId: string,
  opts: { notify?: boolean; force?: boolean; baseRecipeId?: string } = {},
): Promise<AutotuneOutcome> {
  if (opts.force) await sb.from('roast_tunings').delete().eq('curve_id', curveId)

  // 先に1行入れて「この曲線は処理中」を確保する（cron と手動が同時に走っても二重に版を作らない）
  const { data: claim, error: claimErr } = await sb.from('roast_tunings').insert({ curve_id: curveId, status: 'running' }).select('id').maybeSingle()
  if (claimErr || !claim) {
    return { curve_id: curveId, status: 'already', reason: claimErr?.code === '23505' ? 'この焙煎はもう補正済み' : (claimErr?.message ?? '記録できない') }
  }
  const tuningId = (claim as { id: string }).id
  const finish = async (o: AutotuneOutcome, extra: Record<string, unknown> = {}): Promise<AutotuneOutcome> => {
    await sb.from('roast_tunings').update({
      status: o.status === 'already' ? 'skipped' : o.status,
      reason: o.reason.slice(0, 500),
      roast_log_id: o.log_id ?? null,
      base_recipe_id: o.base_recipe_id ?? null,
      new_recipe_id: o.new_recipe_id ?? null,
      changes: o.changes ?? [],
      updated_at: new Date().toISOString(),
      ...extra,
    }).eq('id', tuningId)
    return o
  }

  const { data: row } = await sb
    .from('roast_curves')
    .select('id, roast_log_id, roasted_at, batch_kg, samples, events, metrics, total_time_s, fc_start_s, weight_loss_pct, roast_logs(id, bean_id, green_kg, roasted_kg, roast_level, profile_id)')
    .eq('id', curveId)
    .maybeSingle()
  const curve = row as unknown as CurveWithLog | null
  if (!curve) return finish({ curve_id: curveId, status: 'skipped', reason: 'カーブが見つからない' })
  const log = curve.roast_logs
  if (!log) return finish({ curve_id: curveId, status: 'skipped', reason: '焙煎ログに紐づいていない' })

  // ── この焙煎で使ったレシピ ──
  const { data: beanRows } = await sb.from('roast_recipes').select(RECIPE_COLS).eq('bean_id', log.bean_id)
  const all = ((beanRows as unknown as Recipe[]) ?? [])
  const level = LEVELS.includes(log.roast_level as RoastLevel) ? (log.roast_level as RoastLevel) : ''
  let used: Recipe | null = null
  if (opts.baseRecipeId) used = all.find((r) => r.id === opts.baseRecipeId) ?? null
  else if (log.profile_id) used = all.find((r) => r.id === log.profile_id) ?? null
  if (!used) {
    const picked = level ? pickRecipe(all, Number(log.green_kg), level) : null
    used = picked?.exact ? picked.recipe : null
  }
  if (!used) return finish({ curve_id: curveId, log_id: log.id, status: 'skipped', reason: 'この豆・バッチ・レベルのレシピが無い（レシピ無しで焼いた）' })

  // その後にレシピが更新されていたら、古い版を直しても意味がない
  const group = all.filter((r) => r.bean_id === used!.bean_id && Number(r.batch_kg) === Number(used!.batch_kg) && r.roast_level === used!.roast_level)
  const active = activeInGroup(group)
  if (!opts.baseRecipeId && active && active.id !== used.id && new Date(active.updated_at).getTime() > new Date(curve.roasted_at).getTime()) {
    return finish({ curve_id: curveId, log_id: log.id, base_recipe_id: used.id, status: 'skipped', reason: 'この焙煎の後にレシピが更新されている' })
  }

  // ── カーブ ──
  const digest = digestCurve(curve)
  const problem = recordingProblem(curve, digest)
  if (problem) return finish({ curve_id: curveId, log_id: log.id, base_recipe_id: used.id, status: 'skipped', reason: `記録が不完全: ${problem}` })

  const actualKg = Number(log.green_kg ?? curve.batch_kg ?? 0)
  const wl = weightLoss(log.green_kg, log.roasted_kg) ?? (curve.weight_loss_pct != null ? Number(curve.weight_loss_pct) : null)
  const res = tuneRecipe({
    steps: used.steps ?? [],
    targets: used.targets ?? {},
    batch_kg: Number(used.batch_kg),
    digest,
    actual_kg: batchBucket(actualKg) === Number(used.batch_kg) ? Number(used.batch_kg) : actualKg,
    weight_loss_pct: wl,
    actual_steps: extractSteps(curve.samples ?? [], digest.drop_s),
    last_changes: used.tune?.changes ?? null,
  })

  const base: AutotuneOutcome = { curve_id: curveId, log_id: log.id, base_recipe_id: used.id, status: res.status, reason: res.reason, changes: res.changes }
  if (res.status !== 'changed') return finish(base, { errors: res.errors })

  // ── 新しい版を作る ──
  const version = (used.version ?? 1) + 1
  const tune: RecipeTune = { from_curve_id: curveId, from_log_id: log.id, roasted_at: curve.roasted_at, base: res.base, changes: res.changes, errors: res.errors }
  const why = `自動補正 v${version}（${jstDate(curve.roasted_at)} の焙煎から）: ${res.changes.map((c) => c.text).join(' / ')}`.slice(0, 600)
  const { data: created, error } = await sb.from('roast_recipes').insert({
    bean_id: used.bean_id,
    batch_kg: used.batch_kg,
    roast_level: used.roast_level,
    status: 'suggested',
    source: 'tuned',
    // グラフは「基準の焙煎」のまま（補正のきっかけになった焙煎は tune.from_curve_id に残す）
    source_curve_id: used.source_curve_id ?? null,
    parent_id: used.id,
    version,
    charge_temp_c: used.charge_temp_c,
    drum_pct: used.drum_pct,
    steps: res.steps,
    targets: res.targets,
    watch: watchLine(res.steps, res.targets),
    why,
    tune,
    score: null,
    updated_at: new Date().toISOString(),
  }).select('id').single()
  if (error || !created) return finish({ ...base, status: 'skipped', reason: `版を保存できない: ${error?.message ?? 'unknown'}` }, { errors: res.errors })
  const newId = (created as { id: string }).id

  // 同じ組の古い自動補正の版は「過去」に（確定・提案・AI試作はそのまま）
  await sb.from('roast_recipes').update({ status: 'archived', updated_at: new Date().toISOString() })
    .eq('bean_id', used.bean_id).eq('batch_kg', used.batch_kg).eq('roast_level', used.roast_level)
    .eq('source', 'tuned').eq('status', 'suggested').neq('id', newId)

  if (opts.notify) {
    const { data: bean } = await sb.from('roast_beans').select('display_name').eq('id', used.bean_id).maybeSingle()
    const name = (bean as { display_name: string } | null)?.display_name ?? used.bean_id
    await sendTelegramMessage({
      text: [
        `🔧 <b>レシピ自動補正</b> ${esc(name)} ${Number(used.batch_kg)}kg ${LEVEL_JA[used.roast_level] ?? used.roast_level}（v${version}）`,
        ...res.changes.map((c) => `・${esc(c.text)}\n  <i>${esc(c.why)}</i>`),
        `${jstDate(curve.roasted_at)} の焙煎から。次回はこの版が表示されます（元に戻す・確定はレシピタブ）`,
      ].join('\n'),
      disablePreview: true,
    })
  }
  return finish({ ...base, new_recipe_id: newId }, { errors: res.errors })
}

/**
 * 「改善版を作る」: 今使われている各レシピを、そのレシピで焼いた最新の焙煎（無ければ元になった焙煎）で見直す。
 * 元になった焙煎で見直す時は時刻の差はゼロなので、主にフリック・クラッシュ・1ハゼ後の勢いが直る。
 */
export async function improveAll(sb: SupabaseClient, beanId?: string): Promise<{ checked: number; outcomes: AutotuneOutcome[] }> {
  let q = sb.from('roast_recipes').select(RECIPE_COLS).neq('status', 'archived')
  if (beanId) q = q.eq('bean_id', beanId)
  const { data } = await q
  const rows = ((data as unknown as Recipe[]) ?? [])
  const groups = new Map<string, Recipe[]>()
  for (const r of rows) {
    const k = `${r.bean_id}|${Number(r.batch_kg)}|${r.roast_level}`
    groups.set(k, [...(groups.get(k) ?? []), r])
  }
  const outcomes: AutotuneOutcome[] = []
  let checked = 0
  for (const g of groups.values()) {
    const active = activeInGroup(g)
    if (!active || active.source === 'tuned' || active.status === 'ai_draft') continue // 既に補正済み / 試作は焼いてから
    const { data: logs } = await sb.from('roast_logs').select('id').eq('profile_id', active.id).order('roasted_at', { ascending: false }).limit(3)
    const logIds = ((logs as { id: string }[]) ?? []).map((l) => l.id)
    let curveId: string | null = null
    if (logIds.length) {
      const { data: c } = await sb.from('roast_curves').select('id, roasted_at').in('roast_log_id', logIds).order('roasted_at', { ascending: false }).limit(1)
      curveId = ((c as { id: string }[]) ?? [])[0]?.id ?? null
    }
    curveId ??= active.source_curve_id
    if (!curveId) continue
    checked++
    outcomes.push(await autotuneCurve(sb, curveId, { force: true, baseRecipeId: active.id }))
  }
  return { checked, outcomes }
}
