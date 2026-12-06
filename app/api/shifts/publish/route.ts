import { requireAdmin } from '@/lib/auth/server'
import { sendStaffLine } from '@/lib/kitchenCar'

export const runtime = 'nodejs'

type NotifyPayload = {
  summary: string
}

export async function POST(request: Request) {
  const denied = await requireAdmin()
  if (denied) return denied
  try {
    const body = (await request.json()) as Partial<NotifyPayload>
    if (!body.summary || typeof body.summary !== 'string') {
      return Response.json({ ok: false, error: 'summary is required' }, { status: 400 })
    }
    const sent = await sendStaffLine(body.summary)
    return Response.json({ ok: true, notified: sent })
  } catch (e) {
    return Response.json({ ok: false, error: (e as Error).message }, { status: 400 })
  }
}
