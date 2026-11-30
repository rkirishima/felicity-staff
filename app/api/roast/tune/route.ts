import { requireRole } from '@/lib/auth/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { autotuneCurve, improveAll } from '@/lib/roast/autotune'

export const runtime = 'nodejs'
export const maxDuration = 60

// 自動補正を手で動かす（管理者のみ）。
//   { logId, force? }       → その焙煎のカーブで補正（force でやり直し）
//   { action: 'improve', bean? } → 今使っている各レシピを、それで焼いた最新の焙煎で見直して改善版を作る
export async function POST(request: Request) {
  const denied = await requireRole(['admin']); if (denied) return denied
  const b = (await request.json().catch(() => ({}))) as { logId?: string; force?: boolean; action?: string; bean?: string }
  const sb = createAdminClient()

  if (b.action === 'improve') {
    const { checked, outcomes } = await improveAll(sb, b.bean)
    return Response.json({
      ok: true,
      checked,
      changed: outcomes.filter((o) => o.status === 'changed').length,
      outcomes: outcomes.map((o) => ({ status: o.status, reason: o.reason, new_recipe_id: o.new_recipe_id ?? null })),
    })
  }

  if (!b.logId) return Response.json({ ok: false, error: 'logId required' }, { status: 400 })
  const { data: curve } = await sb.from('roast_curves').select('id').eq('roast_log_id', b.logId).maybeSingle()
  if (!curve) return Response.json({ ok: false, error: 'この焙煎にはまだ Probat のカーブがありません' }, { status: 404 })
  const out = await autotuneCurve(sb, (curve as { id: string }).id, { force: !!b.force })
  return Response.json({ ok: true, ...out })
}
