import { NextResponse } from 'next/server'
import { isAuthorizedCron } from '@/lib/cronAuth'
import { createAdminClient } from '@/lib/supabase/admin'
import { autotuneCurve, type AutotuneOutcome } from '@/lib/roast/autotune'

export const runtime = 'nodejs'
export const maxDuration = 60

// 焙煎後のレシピ自動補正。10分ごと。
// 直近3日の、焙煎ログに紐づいたカーブのうち、まだ補正にかけていないものを処理する。
// 焙煎後の重さ（重量減）が入るのを最大2時間待つ（重量減でドロップ温度も直すため）。
const LOOKBACK_MS = 3 * 24 * 3600e3
const WAIT_WEIGHT_MS = 2 * 3600e3
const PER_RUN = 5

export async function GET(request: Request) {
  if (!isAuthorizedCron(request)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const sb = createAdminClient()
  const since = new Date(Date.now() - LOOKBACK_MS).toISOString()
  const { data: curves, error } = await sb
    .from('roast_curves')
    .select('id, roasted_at, roast_logs(roasted_kg)')
    .not('roast_log_id', 'is', null)
    .gte('roasted_at', since)
    .order('roasted_at', { ascending: true })
  if (error) return NextResponse.json({ ok: false, error: error.message }, { status: 500 })
  const rows = (curves as unknown as { id: string; roasted_at: string; roast_logs: { roasted_kg: number | null } | null }[]) ?? []
  if (!rows.length) return NextResponse.json({ ok: true, processed: 0 })

  const { data: done } = await sb.from('roast_tunings').select('curve_id').in('curve_id', rows.map((r) => r.id))
  const seen = new Set(((done as { curve_id: string }[]) ?? []).map((d) => d.curve_id))
  const now = Date.now()
  const ready = rows.filter((r) => !seen.has(r.id) && (r.roast_logs?.roasted_kg != null || now - new Date(r.roasted_at).getTime() > WAIT_WEIGHT_MS))

  const results: AutotuneOutcome[] = []
  for (const r of ready.slice(0, PER_RUN)) {
    try {
      results.push(await autotuneCurve(sb, r.id, { notify: true }))
    } catch (e) {
      console.error('roast autotune failed', r.id, e)
      results.push({ curve_id: r.id, status: 'skipped', reason: e instanceof Error ? e.message : String(e) })
    }
  }
  return NextResponse.json({ ok: true, processed: results.length, waiting: ready.length - results.length, results: results.map((x) => ({ curve: x.curve_id, status: x.status, reason: x.reason })) })
}
