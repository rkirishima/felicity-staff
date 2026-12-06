'use client'
import { useMemo, useRef, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { toast } from 'sonner'
import { LOCATION_META, SHIFT_LOCATION_OPTIONS, locationOf, type ShiftLocation } from '@/lib/shift-locations'
import { DOW_JA, fmtTime, type ShiftRow, type StaffRow } from './shiftUtils'

type Props = {
  open: boolean
  onClose: () => void
  viewMonth: Date
  pending: ShiftRow[]
  shifts: ShiftRow[]
  staffList: StaffRow[]
  selectedDate: string | null
  selectedRequestId: string | null
  onSelectRequest: (req: ShiftRow | null) => void
  onCancelDateFilter: () => void
  onReflected: () => void
}

type Tab = 'open' | 'done'

const TIME_OPTIONS: string[] = []
for (let i = 0; i <= 28; i++) {
  const total = 8 * 60 + i * 30
  const h = String(Math.floor(total / 60)).padStart(2, '0')
  const m = String(total % 60).padStart(2, '0')
  TIME_OPTIONS.push(`${h}:${m}`)
}

export default function RequestsPanel({
  open,
  onClose,
  viewMonth,
  pending,
  shifts,
  staffList,
  selectedDate,
  selectedRequestId,
  onSelectRequest,
  onCancelDateFilter,
  onReflected,
}: Props) {
  const [tab, setTab] = useState<Tab>('open')
  const [reflecting, setReflecting] = useState(false)
  const inflightRef = useRef<Set<string>>(new Set())
  const supabase = createClient()

  const staffMap = useMemo(() => {
    const map: Record<string, StaffRow> = {}
    for (const s of staffList) map[s.id] = s
    return map
  }, [staffList])

  // Mirror the 申請 tab: show every pending/handled request regardless of the
  // month the calendar is currently showing. Each card already carries its
  // own date so the admin can see what month it belongs to.
  const allPending = useMemo(
    () => [...pending].filter((p) => p.status === 'pending').sort((a, b) => a.date.localeCompare(b.date)),
    [pending],
  )
  const allDone = useMemo(
    () => [...pending].filter((p) => p.status !== 'pending').sort((a, b) => a.date.localeCompare(b.date)),
    [pending],
  )

  const activeList = tab === 'open' ? allPending : allDone
  const filteredList = selectedDate ? activeList.filter((r) => r.date === selectedDate) : activeList

  // Still echo the current calendar month in the subtitle so the admin knows
  // which month the "月全体に戻る" affordance applies to.
  const monthLabel = `${viewMonth.getFullYear()}年${viewMonth.getMonth() + 1}月のカレンダー`

  const selected = pending.find((p) => p.id === selectedRequestId) ?? null

  async function reflectToDraft(req: ShiftRow, override?: { start: string; end: string; location: ShiftLocation }) {
    if (!req.staff_id) {
      toast.error('スタッフが未設定の申請です')
      return
    }
    if (inflightRef.current.has(req.id)) return
    inflightRef.current.add(req.id)
    setReflecting(true)

    const start = override?.start ?? req.start_time.slice(0, 5)
    const end = override?.end ?? req.end_time.slice(0, 5)
    const location = override?.location ?? (locationOf(req) as ShiftLocation)

    // Check for exact duplicate draft/approved so retries don't double-insert.
    const { data: dup } = await supabase
      .from('shifts')
      .select('id')
      .eq('staff_id', req.staff_id)
      .eq('date', req.date)
      .eq('start_time', start + ':00')
      .eq('end_time', end + ':00')
      .eq('location', location)
      .neq('status', 'rejected')
      .neq('id', req.id)
      .limit(1)
    if (dup && dup.length > 0) {
      toast.info('同じ勤務が既にあります（スキップ）')
      // Still mark the request done so it leaves the pool.
      const { error: updErr } = await supabase.from('shifts').update({ status: 'approved' }).eq('id', req.id)
      inflightRef.current.delete(req.id)
      setReflecting(false)
      if (updErr) {
        toast.error('申請の更新に失敗しました')
        return
      }
      onReflected()
      return
    }

    const { error: insErr } = await supabase.from('shifts').insert({
      staff_id: req.staff_id,
      date: req.date,
      start_time: start,
      end_time: end,
      status: 'approved',
      location,
      is_draft: true,
      note: req.note ?? null,
    })
    if (insErr) {
      inflightRef.current.delete(req.id)
      setReflecting(false)
      toast.error('下書き作成失敗: ' + insErr.message + ' — 申請は未対応のままです')
      return
    }

    const { error: updErr } = await supabase.from('shifts').update({ status: 'approved' }).eq('id', req.id)
    inflightRef.current.delete(req.id)
    setReflecting(false)
    if (updErr) {
      toast.error('申請の更新失敗: ' + updErr.message)
      return
    }
    toast.success('下書きに反映しました')
    onReflected()
  }

  if (!open) return null

  return (
    <aside
      className="felicity-shifts bg-white rounded-2xl shadow-sm w-full lg:w-[380px] flex-shrink-0 flex flex-col overflow-hidden"
      style={{ color: 'var(--brand-ink)', maxHeight: '85vh', position: 'sticky', top: '12px' }}
      aria-label="申請状況パネル"
    >
      {/* Header */}
      <div className="px-4 pt-4 pb-3 border-b border-stone-100 flex items-start justify-between">
        <div>
          <h3 className="text-base font-bold">申請状況</h3>
          <p className="text-xs text-stone-500 mt-0.5">未対応 {allPending.length}件（{monthLabel}）</p>
        </div>
        <button onClick={onClose} aria-label="パネルを閉じる" className="text-stone-400 text-xl leading-none">×</button>
      </div>

      {/* Tabs */}
      <div className="px-4 pt-3">
        <div className="inline-flex items-center bg-stone-100 rounded-xl p-1 w-full">
          <button
            onClick={() => setTab('open')}
            className={`flex-1 py-1.5 rounded-lg text-sm font-semibold ${tab === 'open' ? 'bg-white shadow-sm' : 'text-stone-500'}`}
            style={tab === 'open' ? { color: 'var(--brand-accent)' } : undefined}
          >
            未対応
            <span className={`ml-1.5 inline-flex items-center justify-center min-w-[20px] h-5 px-1 rounded-full text-xs ${tab === 'open' ? 'text-white' : 'bg-stone-200 text-stone-600'}`} style={tab === 'open' ? { backgroundColor: 'var(--brand-accent)' } : undefined}>
              {allPending.length}
            </span>
          </button>
          <button
            onClick={() => setTab('done')}
            className={`flex-1 py-1.5 rounded-lg text-sm font-semibold ${tab === 'done' ? 'bg-white shadow-sm' : 'text-stone-500'}`}
            style={tab === 'done' ? { color: 'var(--brand-accent)' } : undefined}
          >
            反映済み <span className="text-xs text-stone-400">({allDone.length})</span>
          </button>
        </div>
      </div>

      {/* Date filter indicator */}
      {selectedDate && (
        <div className="px-4 pt-2 flex items-center gap-2 text-xs">
          <span className="text-stone-500">{new Date(selectedDate + 'T12:00:00').getMonth() + 1}/{new Date(selectedDate + 'T12:00:00').getDate()} で絞り込み中</span>
          <button onClick={onCancelDateFilter} className="ml-auto text-xs underline text-stone-500">月全体に戻る</button>
        </div>
      )}

      {/* List */}
      <div className="flex-1 overflow-y-auto px-3 py-3 space-y-2">
        {filteredList.length === 0 && (
          <p className="text-xs text-stone-500 text-center py-6">
            {tab === 'open'
              ? selectedDate
                ? 'この日に該当する未対応の申請はありません'
                : '未対応の申請はありません'
              : '反映済みの申請はありません'}
          </p>
        )}
        {filteredList.map((r) => {
          const staff = r.staff_id ? staffMap[r.staff_id] : null
          const d = new Date(r.date + 'T12:00:00')
          const loc = locationOf(r)
          const active = selectedRequestId === r.id
          const activeStyle: React.CSSProperties = active ? { border: '2px solid var(--brand-accent)', backgroundColor: 'var(--brand-accent-soft)' } : {}
          const conflict = shifts.find(
            (s) => s.staff_id === r.staff_id && s.date === r.date && s.status !== 'rejected' && s.status !== 'pending',
          )
          return (
            <div
              key={r.id}
              role="button"
              tabIndex={0}
              onClick={() => onSelectRequest(active ? null : r)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault()
                  onSelectRequest(active ? null : r)
                }
              }}
              className="w-full text-left border border-stone-200 rounded-xl p-3 hover:bg-stone-50 cursor-pointer"
              style={activeStyle}
            >
              <div className="flex items-center gap-2">
                <span
                  className="inline-block w-2 h-2 rounded-full flex-shrink-0"
                  style={{ backgroundColor: `var(--job-${staff?.job_type ?? 'unset'}-fg)` }}
                  title={staff?.job_type === 'barista' ? 'バリスタ' : staff?.job_type === 'kitchen' ? 'キッチン' : ''}
                />
                <span className="font-semibold text-sm">{staff?.name ?? '不明'}</span>
                {active && <span className="text-[10px] text-stone-400">▼ 選択中</span>}
                <span className="ml-auto text-[10px] text-stone-400">出勤希望</span>
              </div>
              <div className="mt-1 text-xs text-stone-600 tabular-num">
                <span>対象日</span> {d.getFullYear()}年{d.getMonth() + 1}月{d.getDate()}日（{DOW_JA[d.getDay()]}）
              </div>
              <div className="mt-0.5 text-xs text-stone-600 tabular-num">
                <span>希望時間</span> {fmtTime(r.start_time)}–{fmtTime(r.end_time)}
              </div>
              <div className="mt-0.5 text-xs text-stone-600 flex items-center gap-1">
                <span>勤務先</span>
                <span className={`inline-block px-1.5 py-0.5 rounded text-[10px] loc-${loc}`}>{LOCATION_META[loc].label}</span>
              </div>
              {r.note && <div className="mt-1 text-[11px] text-stone-500 truncate">備考: {r.note}</div>}
              {conflict && tab === 'open' && (
                <div className="mt-1 text-[11px] overlap inline-block px-1.5 py-0.5 rounded">
                  重複あり: {fmtTime(conflict.start_time)}–{fmtTime(conflict.end_time)} {LOCATION_META[locationOf(conflict)].label}
                </div>
              )}
              {active && tab === 'open' && (
                <RequestDetailActions
                  req={r}
                  reflecting={reflecting}
                  onReflect={(override) => reflectToDraft(r, override)}
                />
              )}
              {!active && tab === 'open' && (
                <div className="mt-2 text-[10px] text-stone-400">タップして対象日を確認・反映</div>
              )}
            </div>
          )
        })}
      </div>

      {selected && tab === 'open' && (
        <div className="px-4 py-2 border-t border-stone-100 text-[10px] text-stone-500">
          <span className="inline-block w-3 h-2 rounded-sm border-2 border-dashed" style={{ borderColor: 'var(--brand-accent)' }} /> カレンダーで対象日を強調
        </div>
      )}
    </aside>
  )
}

function RequestDetailActions({
  req,
  reflecting,
  onReflect,
}: {
  req: ShiftRow
  reflecting: boolean
  onReflect: (override?: { start: string; end: string; location: ShiftLocation }) => void
}) {
  const [edit, setEdit] = useState(false)
  const [start, setStart] = useState(req.start_time.slice(0, 5))
  const [end, setEnd] = useState(req.end_time.slice(0, 5))
  const [loc, setLoc] = useState<ShiftLocation>(locationOf(req) as ShiftLocation)

  return (
    <div className="mt-3 space-y-2" onClick={(e) => e.stopPropagation()}>
      {edit ? (
        <div className="space-y-2">
          <div className="grid grid-cols-2 gap-2">
            <select value={start} onChange={(e) => setStart(e.target.value)} className="border border-stone-200 rounded-lg px-2 py-1 text-xs bg-white tabular-num">
              {TIME_OPTIONS.map((t) => <option key={t} value={t}>{t}</option>)}
            </select>
            <select value={end} onChange={(e) => setEnd(e.target.value)} className="border border-stone-200 rounded-lg px-2 py-1 text-xs bg-white tabular-num">
              {TIME_OPTIONS.map((t) => <option key={t} value={t}>{t}</option>)}
            </select>
          </div>
          <div className="flex gap-1">
            {SHIFT_LOCATION_OPTIONS.map((l) => (
              <button
                key={l}
                onClick={() => setLoc(l)}
                className={`flex-1 py-1 text-[11px] rounded-lg border ${loc === l ? `loc-${l} border-[color:var(--loc-${l}-fg)]` : 'border-stone-200 text-stone-500 bg-white'}`}
              >
                {LOCATION_META[l].label}
              </button>
            ))}
          </div>
        </div>
      ) : (
        <button onClick={() => setEdit(true)} className="text-[10px] text-stone-500 underline">時間・勤務先を調整</button>
      )}
      <button
        onClick={() => onReflect(edit ? { start, end, location: loc } : undefined)}
        disabled={reflecting || start >= end}
        className="w-full py-2 text-white rounded-lg text-sm font-semibold disabled:opacity-50"
        style={{ backgroundColor: 'var(--brand-accent)' }}
      >
        {reflecting ? '反映中…' : '下書きに反映'}
      </button>
    </div>
  )
}
