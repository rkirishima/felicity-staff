'use client'
import { useCallback, useEffect, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { toast } from 'sonner'
import { LOCATION_META, locationOf, type ShiftLocation } from '@/lib/shift-locations'
import { DOW_JA, fmtTime, type StaffRow } from './shiftUtils'
import { publishDrafts, type DraftShift } from '@/lib/shifts/publish'
import { getAdminSession } from '@/lib/session'

type Props = {
  open: boolean
  onClose: () => void
  onPublished: () => void
  staffList: StaffRow[]
}

type Row = {
  draft: DraftShift
  original: DraftShift | null
  staff: StaffRow | null
}

export default function PublishReviewDialog({ open, onClose, onPublished, staffList }: Props) {
  if (!open) return null
  return <Body onClose={onClose} onPublished={onPublished} staffList={staffList} />
}

function Body({ onClose, onPublished, staffList }: Omit<Props, 'open'>) {
  const supabase = createClient()
  const [rows, setRows] = useState<Row[]>([])
  const [loading, setLoading] = useState(false)
  const [publishing, setPublishing] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    const todayJST = new Date(Date.now() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10)
    const { data: drafts, error } = await supabase
      .from('shifts')
      .select('id, staff_id, date, start_time, end_time, location, note, is_draft, supersedes_shift_id')
      .eq('is_draft', true)
      .gte('date', todayJST)
      .order('date')
    setLoading(false)
    if (error) {
      toast.error('下書き取得失敗: ' + error.message)
      return
    }
    const supersedesIds = Array.from(
      new Set(((drafts ?? []) as DraftShift[]).map((d) => d.supersedes_shift_id).filter((v): v is string => !!v)),
    )
    let originals: DraftShift[] = []
    if (supersedesIds.length > 0) {
      const { data: origData } = await supabase
        .from('shifts')
        .select('id, staff_id, date, start_time, end_time, location, note, is_draft, supersedes_shift_id')
        .in('id', supersedesIds)
      originals = (origData ?? []) as DraftShift[]
    }
    const origMap: Record<string, DraftShift> = {}
    for (const o of originals) origMap[o.id] = o
    const byStaff: Record<string, StaffRow> = {}
    for (const s of staffList) byStaff[s.id] = s
    const built: Row[] = ((drafts ?? []) as DraftShift[]).map((d) => ({
      draft: d,
      original: d.supersedes_shift_id ? origMap[d.supersedes_shift_id] ?? null : null,
      staff: d.staff_id ? byStaff[d.staff_id] ?? null : null,
    }))
    setRows(built)
  }, [supabase, staffList])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load()
  }, [load])

  async function doPublish() {
    if (rows.length === 0) return
    setPublishing(true)
    const actorId = getAdminSession()?.staffId ?? null
    const res = await publishDrafts(supabase, rows.map((r) => r.draft), actorId)
    setPublishing(false)
    if (res.failed.length > 0) {
      toast.error(`${res.failed.length}件の公開に失敗しました`)
    }
    if (res.succeeded > 0) {
      toast.success(`${res.succeeded}件を公開しました`)
      const summary = buildNotifySummary(rows)
      try {
        await fetch('/api/shifts/publish', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ summary }),
        })
      } catch {
        // notification failures shouldn't block the publish
      }
      onPublished()
      onClose()
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/40 p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      onClick={onClose}
    >
      <div
        className="w-full sm:max-w-2xl bg-white rounded-t-2xl sm:rounded-2xl shadow-xl p-5 space-y-4 max-h-[92vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
        style={{ color: '#202C2A' }}
      >
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-lg font-bold">公開前の確認</h3>
            <p className="text-xs text-stone-500">変更 {rows.length}件</p>
          </div>
          <button onClick={onClose} aria-label="閉じる" className="text-stone-400 text-xl leading-none">×</button>
        </div>

        {loading && <p className="text-xs text-stone-400">読み込み中…</p>}
        {!loading && rows.length === 0 && (
          <p className="text-sm text-stone-500 text-center py-8">公開待ちの下書きはありません</p>
        )}

        {rows.map(({ draft, original, staff }) => {
          const d = new Date(draft.date + 'T12:00:00')
          const dateLabel = `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日（${DOW_JA[d.getDay()]}）`
          const kind = original ? '変更' : '新規'
          const loc = (draft.location ?? 'cafe') as ShiftLocation
          return (
            <div key={draft.id} className="border border-stone-200 rounded-xl p-3 text-sm space-y-2">
              <div className="flex items-center gap-2">
                <span className="text-xs text-stone-500">{dateLabel}</span>
                <span className="text-[10px] px-1.5 py-0.5 rounded bg-stone-100 text-stone-700">{kind}</span>
                {staff && (
                  <span className="font-semibold ml-1 inline-flex items-center gap-1.5">
                    <span
                      className="inline-block w-2 h-2 rounded-full flex-shrink-0"
                      style={{ backgroundColor: `var(--job-${staff.job_type ?? 'unset'}-fg)` }}
                      title={staff.job_type === 'barista' ? 'バリスタ' : staff.job_type === 'kitchen' ? 'キッチン' : ''}
                    />
                    {staff.name}
                  </span>
                )}
                <span className={`text-[10px] px-1.5 py-0.5 rounded loc-${loc}`}>{LOCATION_META[loc].label}</span>
              </div>
              {original ? (
                <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2">
                  <div className="text-xs">
                    <div className="text-stone-400">変更前</div>
                    <div className="tabular-num font-semibold line-through text-stone-400">
                      {fmtTime(original.start_time)}–{fmtTime(original.end_time)}
                    </div>
                    <div className="text-[10px] text-stone-500">{LOCATION_META[locationOf(original)].label}</div>
                  </div>
                  <div className="text-stone-400">→</div>
                  <div className="text-xs">
                    <div className="text-stone-400">変更後</div>
                    <div
                      className="tabular-num font-semibold"
                      style={{ color: `var(--loc-${loc}-fg)` }}
                    >
                      {fmtTime(draft.start_time)}–{fmtTime(draft.end_time)}
                    </div>
                    <div className="text-[10px] text-stone-500">{LOCATION_META[loc].label}</div>
                  </div>
                </div>
              ) : (
                <div className="tabular-num font-semibold" style={{ color: `var(--loc-${loc}-fg)` }}>
                  {fmtTime(draft.start_time)}–{fmtTime(draft.end_time)}
                </div>
              )}
            </div>
          )
        })}

        {rows.length > 0 && (
          <div className="flex gap-2 pt-2 sticky bottom-0 bg-white">
            <button onClick={onClose} className="flex-1 py-3 bg-white border-2 border-stone-200 text-stone-700 rounded-xl text-sm font-medium">
              編集に戻る
            </button>
            <button
              onClick={doPublish}
              disabled={publishing}
              className="flex-1 py-3 text-white rounded-xl text-sm font-semibold disabled:opacity-50"
              style={{ backgroundColor: 'var(--brand-accent)' }}
            >
              {publishing ? '公開中…' : `${rows.length}件を公開`}
            </button>
          </div>
        )}
      </div>
    </div>
  )
}

function buildNotifySummary(rows: Row[]): string {
  const lines: string[] = ['📢 シフトが公開されました']
  for (const r of rows) {
    const who = r.staff?.name ?? '担当未定'
    const d = new Date(r.draft.date + 'T12:00:00')
    const date = `${d.getMonth() + 1}/${d.getDate()}(${DOW_JA[d.getDay()]})`
    const loc = LOCATION_META[(r.draft.location ?? 'cafe') as ShiftLocation].label
    if (r.original) {
      lines.push(
        `・${date} ${who} ${loc} ${fmtTime(r.original.start_time)}–${fmtTime(r.original.end_time)} → ${fmtTime(r.draft.start_time)}–${fmtTime(r.draft.end_time)}`,
      )
    } else {
      lines.push(`・${date} ${who} ${loc} ${fmtTime(r.draft.start_time)}–${fmtTime(r.draft.end_time)} (新規)`)
    }
  }
  return lines.join('\n')
}
