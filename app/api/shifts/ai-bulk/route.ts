import { requireAdmin } from '@/lib/auth/server'
import { aiParseBulkShiftInstruction, type AiBulkInput } from '@/lib/shifts/aiBulk'

export const runtime = 'nodejs'
export const maxDuration = 60

export async function POST(request: Request) {
  const _denied = await requireAdmin()
  if (_denied) return _denied
  if (!process.env.ANTHROPIC_API_KEY) {
    return Response.json({ ok: false, error: 'ANTHROPIC_API_KEY not set' }, { status: 500 })
  }
  try {
    const body = (await request.json()) as Partial<AiBulkInput>
    const input: AiBulkInput = {
      today: typeof body.today === 'string' ? body.today : new Date(Date.now() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10),
      staff: Array.isArray(body.staff) ? body.staff : [],
      instruction: typeof body.instruction === 'string' ? body.instruction : '',
    }
    if (!input.instruction.trim()) {
      return Response.json({ ok: false, error: '指示文が空です' }, { status: 400 })
    }
    const result = await aiParseBulkShiftInstruction(input)
    if (!result) {
      return Response.json({ ok: false, error: 'AI解析に失敗しました' }, { status: 502 })
    }
    return Response.json({ ok: true, result })
  } catch (e) {
    return Response.json({ ok: false, error: (e as Error).message }, { status: 400 })
  }
}
