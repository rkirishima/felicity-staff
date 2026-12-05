'use server'

import { revalidatePath } from 'next/cache'
import { getSession } from '@/lib/auth/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { sendTelegramMessage } from '@/lib/telegram'

// 業販の銀行振込注文に入金確認を付ける。これで取引先の注文履歴に領収書が出る
// （felicity-web の /wholesale/orders は status='paid' の注文にだけ領収書を出す）。
//
// wholesale_orders は RLS で anon から読めないので、読み書きはサーバーで行う。
export async function markWholesaleOrderPaid(
  orderId: string,
  paidDate: string,
): Promise<{ ok: boolean; error?: string }> {
  const session = await getSession()
  if (!session || (session.role !== 'admin' && session.role !== 'accountant')) {
    return { ok: false, error: '権限がありません' }
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(paidDate)) return { ok: false, error: '入金日を入力してください' }

  // 入金日は JST の日付。領収書の発行日にそのまま使われる。
  const paidAt = new Date(`${paidDate}T12:00:00+09:00`).toISOString()

  const sb = createAdminClient()
  const { data, error } = await sb
    .from('wholesale_orders')
    .update({ status: 'paid', paid_at: paidAt })
    .eq('id', orderId)
    .eq('status', 'pending_bank_transfer')
    .select('id, company, amount, subtotal, total_kg')
  if (error) return { ok: false, error: error.message }
  if (!data || data.length === 0) return { ok: false, error: '入金待ちの注文ではありません' }

  // 銀行振込の売上は、ここで入金を確かめた時点で確定する。注文時の通知は
  // 「入金待ち」なので、売上としての通知はここで出す（カードは felicity-web 側）。
  const o = data[0]
  const tg = await sendTelegramMessage({
    text: [
      '💰 業販 入金確認（🏦 銀行振込）',
      '',
      `取引先: ${esc(o.company)}`,
      `注文番号: ${esc(o.id)}`,
      `金額: ¥${Number(o.amount).toLocaleString('ja-JP')}（税抜 ¥${Number(o.subtotal).toLocaleString('ja-JP')}・${o.total_kg}kg）`,
      `入金日: ${paidDate}`,
    ].join('\n'),
  })
  if (!tg.ok) console.error('[wholesale] paid notification failed:', tg.error)

  revalidatePath('/admin/keiri/wholesale')
  return { ok: true }
}

// sendTelegramMessage は HTML モードで送るので、取引先名などはエスケープする。
function esc(v: unknown): string {
  return String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}
