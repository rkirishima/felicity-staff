'use client'
import { useMemo, useRef, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { toast } from 'sonner'
import { LOCATION_META, SHIFT_LOCATION_OPTIONS, type ShiftLocation } from '@/lib/shift-locations'
import { DOW_JA, fmtDate, type ShiftRow, type StaffRow } from './shiftUtils'
import type { AiBulkResult } from '@/lib/shifts/aiBulk'

const TIME_OPTIONS: string[] = []
for (let i = 0; i <= 28; i++) {
  const total = 8 * 60 + i * 30
  const h = String(Math.floor(total / 60)).padStart(2, '0')
  const m = String(total % 60).padStart(2, '0')
  TIME_OPTIONS.push(`${h}:${m}`)
}

type Props = {
  open: boolean
  onClose: () => void
  onSaved: () => void
  staffList: StaffRow[]
  existingShifts: ShiftRow[]
  defaultDate?: string
}

type Tab = 'manual' | 'ai'

export default function AiBulkDialog({ open, onClose, onSaved, staffList, existingShifts, defaultDate }: Props) {
  if (!open) return null
  return (
    <DialogBody
      onClose={onClose}
      onSaved={onSaved}
      staffList={staffList}
      existingShifts={existingShifts}
      defaultDate={defaultDate}
    />
  )
}

function DialogBody({ onClose, onSaved, staffList, existingShifts, defaultDate }: Omit<Props, 'open'>) {
  const supabase = createClient()
  const [tab, setTab] = useState<Tab>('ai')

  // ---- Manual tab state
  const [mStaff, setMStaff] = useState('')
  const [mDate, setMDate] = useState(defaultDate ?? fmtDate(new Date()))
  const [mStart, setMStart] = useState('11:00')
  const [mEnd, setMEnd] = useState('16:00')
  const [mLocation, setMLocation] = useState<ShiftLocation>('cafe')
  const [mSaving, setMSaving] = useState(false)

  async function submitManual(asDraft: boolean) {
    if (!mStaff || !mDate) {
      toast.error('スタッフと日付は必須です')
      return
    }
    if (mStart >= mEnd) {
      toast.error('退勤は出勤より後にしてください')
      return
    }
    setMSaving(true)
    const { error } = await supabase.from('shifts').insert({
      staff_id: mStaff,
      date: mDate,
      start_time: mStart,
      end_time: mEnd,
      status: 'approved',
      location: mLocation,
      is_draft: asDraft,
    })
    setMSaving(false)
    if (error) {
      toast.error('追加失敗: ' + error.message)
      return
    }
    toast.success(asDraft ? '下書きに保存しました' : '勤務を追加しました')
    onSaved()
    onClose()
  }

  // ---- AI tab state
  const [instruction, setInstruction] = useState('')
  const [aiLoading, setAiLoading] = useState(false)
  const [aiResult, setAiResult] = useState<AiBulkResult | null>(null)
  const [picked, setPicked] = useState<string>('') // staff id user picked (when multiple candidates)
  const [overrideStart, setOverrideStart] = useState<string>('')
  const [overrideEnd, setOverrideEnd] = useState<string>('')
  const [overrideLocation, setOverrideLocation] = useState<ShiftLocation | ''>('')
  const [skipDates, setSkipDates] = useState<Set<string>>(new Set())
  const [confirmStep, setConfirmStep] = useState(false)
  const [committing, setCommitting] = useState(false)
  const [lastInsertedIds, setLastInsertedIds] = useState<string[]>([])
  const committingRef = useRef(false)

  async function runAi() {
    if (!instruction.trim()) {
      toast.error('指示を入力してください')
      return
    }
    setAiLoading(true)
    setAiResult(null)
    setPicked('')
    setSkipDates(new Set())
    setConfirmStep(false)
    try {
      const res = await fetch('/api/shifts/ai-bulk', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          today: fmtDate(new Date()),
          staff: staffList.map((s) => ({ id: s.id, name: s.name })),
          instruction,
        }),
      })
      const json = await res.json()
      if (!json.ok) {
        toast.error(json.error || 'AI解析に失敗しました')
        return
      }
      const result = json.result as AiBulkResult
      setAiResult(result)
      // auto-select if a single high-confidence candidate
      if (result.staffCandidates.length === 1) setPicked(result.staffCandidates[0].id)
      if (result.startTime) setOverrideStart(result.startTime)
      if (result.endTime) setOverrideEnd(result.endTime)
      if (result.location) setOverrideLocation(result.location)
    } finally {
      setAiLoading(false)
    }
  }

  const effectiveStart = overrideStart || aiResult?.startTime || ''
  const effectiveEnd = overrideEnd || aiResult?.endTime || ''
  const effectiveLocation: ShiftLocation = (overrideLocation || aiResult?.location || 'cafe') as ShiftLocation
  const effectiveStaff = picked || (aiResult?.staffCandidates[0]?.id ?? '')
  const effectiveStaffName = staffList.find((s) => s.id === effectiveStaff)?.name ?? ''

  const activeDates = useMemo(() => (aiResult?.dates ?? []).filter((d) => !skipDates.has(d)), [aiResult, skipDates])

  const conflictMap = useMemo(() => {
    const map: Record<string, ShiftRow[]> = {}
    if (!effectiveStaff || !aiResult) return map
    for (const d of aiResult.dates) {
      const arr = existingShifts.filter((s) => s.date === d && s.staff_id === effectiveStaff && s.status !== 'rejected')
      if (arr.length > 0) map[d] = arr
    }
    return map
  }, [effectiveStaff, aiResult, existingShifts])

  function toggleSkip(date: string) {
    const next = new Set(skipDates)
    if (next.has(date)) next.delete(date)
    else next.add(date)
    setSkipDates(next)
  }

  function parseTimeToMin(t: string) {
    if (!t) return 0
    const [h, m] = t.slice(0, 5).split(':').map((x) => parseInt(x, 10))
    return (h || 0) * 60 + (m || 0)
  }

  // Return dates we would actually insert (no exact dup, but allow non-exact overlap — just surface it).
  const insertablePlans = useMemo(() => {
    if (!aiResult || !effectiveStaff || !effectiveStart || !effectiveEnd) return []
    const startMin = parseTimeToMin(effectiveStart)
    const endMin = parseTimeToMin(effectiveEnd)
    return activeDates
      .filter((d) => {
        const dups = conflictMap[d] ?? []
        const exactDup = dups.find(
          (s) =>
            parseTimeToMin(s.start_time) === startMin &&
            parseTimeToMin(s.end_time) === endMin &&
            (s.location ?? 'cafe') === effectiveLocation,
        )
        return !exactDup
      })
      .map((d) => ({
        staff_id: effectiveStaff,
        date: d,
        start_time: effectiveStart,
        end_time: effectiveEnd,
        location: effectiveLocation,
        status: 'approved' as const,
        is_draft: true,
      }))
  }, [aiResult, activeDates, effectiveStaff, effectiveStart, effectiveEnd, effectiveLocation, conflictMap])

  async function commit() {
    if (committingRef.current) return
    committingRef.current = true
    setCommitting(true)
    if (insertablePlans.length === 0) {
      toast.error('追加できる日がありません')
      committingRef.current = false
      setCommitting(false)
      return
    }
    const { data, error } = await supabase.from('shifts').insert(insertablePlans).select('id')
    setCommitting(false)
    committingRef.current = false
    if (error) {
      toast.error('一括追加失敗: ' + error.message)
      return
    }
    const ids = (data ?? []).map((r: { id: string }) => r.id)
    setLastInsertedIds(ids)
    toast.success(`${ids.length}件を下書きに追加しました`, {
      action: {
        label: 'まとめて取り消す',
        onClick: async () => {
          if (ids.length === 0) return
          const { error: delErr } = await supabase.from('shifts').delete().in('id', ids)
          if (delErr) {
            toast.error('取り消し失敗: ' + delErr.message)
            return
          }
          toast.success(`${ids.length}件を取り消しました`)
          setLastInsertedIds([])
          onSaved()
        },
      },
      duration: 10000,
    })
    onSaved()
    onClose()
  }

  // ---- Render
  const yearMonthLabel = aiResult?.year && aiResult?.month ? `${aiResult.year}年${aiResult.month}月` : ''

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
          <h3 className="text-lg font-bold">シフトを追加</h3>
          <button onClick={onClose} aria-label="閉じる" className="text-stone-400 text-xl leading-none">×</button>
        </div>

        {/* Tab switch */}
        <div className="grid grid-cols-2 bg-stone-100 rounded-xl p-1">
          <button
            onClick={() => setTab('manual')}
            className={`py-2 rounded-lg text-sm font-semibold ${tab === 'manual' ? 'bg-white shadow-sm' : 'text-stone-500'}`}
            style={tab === 'manual' ? { color: 'var(--brand-accent)' } : undefined}
          >
            手入力
          </button>
          <button
            onClick={() => setTab('ai')}
            className={`py-2 rounded-lg text-sm font-semibold ${tab === 'ai' ? 'bg-white shadow-sm' : 'text-stone-500'}`}
            style={tab === 'ai' ? { color: 'var(--brand-accent)' } : undefined}
          >
            AIに指示
          </button>
        </div>

        {tab === 'manual' && (
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-xs text-stone-500">スタッフ</label>
                <select value={mStaff} onChange={(e) => setMStaff(e.target.value)} className="w-full border border-stone-200 rounded-xl px-3 py-2 text-sm bg-white">
                  <option value="">選択</option>
                  {staffList.filter((s) => s.role !== 'accountant').map((s) => (
                    <option key={s.id} value={s.id}>{s.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-xs text-stone-500">日付</label>
                <input type="date" value={mDate} onChange={(e) => setMDate(e.target.value)} className="w-full border border-stone-200 rounded-xl px-3 py-2 text-sm bg-white" />
              </div>
              <div>
                <label className="text-xs text-stone-500">出勤</label>
                <select value={mStart} onChange={(e) => setMStart(e.target.value)} className="w-full border border-stone-200 rounded-xl px-3 py-2 text-sm bg-white tabular-num">
                  {TIME_OPTIONS.map((t) => <option key={t} value={t}>{t}</option>)}
                </select>
              </div>
              <div>
                <label className="text-xs text-stone-500">退勤</label>
                <select value={mEnd} onChange={(e) => setMEnd(e.target.value)} className="w-full border border-stone-200 rounded-xl px-3 py-2 text-sm bg-white tabular-num">
                  {TIME_OPTIONS.map((t) => <option key={t} value={t}>{t}</option>)}
                </select>
              </div>
            </div>
            <div>
              <label className="text-xs text-stone-500">勤務先</label>
              <div className="grid grid-cols-3 gap-2 mt-1">
                {SHIFT_LOCATION_OPTIONS.map((loc) => {
                  const meta = LOCATION_META[loc]
                  const active = mLocation === loc
                  return (
                    <button
                      key={loc}
                      type="button"
                      onClick={() => setMLocation(loc)}
                      className={`py-2 rounded-xl text-xs font-medium border-2 transition-all ${active ? `loc-${loc} ${meta.border}` : 'bg-white border-transparent text-stone-500'}`}
                    >
                      {meta.label}
                    </button>
                  )
                })}
              </div>
            </div>
            <div className="flex gap-2">
              <button onClick={() => submitManual(true)} disabled={mSaving} className="flex-1 py-3 bg-white border-2 border-stone-200 text-stone-700 rounded-xl text-sm font-medium disabled:opacity-50">
                {mSaving ? '保存中…' : '下書きに保存'}
              </button>
              <button onClick={() => submitManual(false)} disabled={mSaving} className="flex-1 py-3 text-white rounded-xl text-sm font-medium disabled:opacity-50" style={{ backgroundColor: 'var(--brand-accent)' }}>
                {mSaving ? '保存中…' : '追加して公開'}
              </button>
            </div>
          </div>
        )}

        {tab === 'ai' && (
          <div className="space-y-3">
            <div>
              <div className="flex items-center justify-between">
                <label className="text-xs text-stone-500">指示内容</label>
                <button onClick={runAi} disabled={aiLoading} className="text-xs px-2 py-1 rounded-lg text-white disabled:opacity-50" style={{ backgroundColor: 'var(--brand-accent)' }}>
                  {aiLoading ? '考え中…' : aiResult ? '候補を更新' : '候補を出す'}
                </button>
              </div>
              <textarea
                value={instruction}
                onChange={(e) => setInstruction(e.target.value)}
                rows={3}
                placeholder="例: 1月の毎週金曜日、元日を除いて吉田さんを11時〜15時でカフェに入れて"
                className="w-full border border-stone-200 rounded-xl px-3 py-2 text-sm bg-white mt-1"
              />
            </div>

            {aiResult && (
              <>
                {/* Summary pills */}
                <div className="flex items-center gap-2 bg-[var(--brand-accent-soft)] rounded-xl px-3 py-2 text-sm flex-wrap">
                  {aiResult.staffCandidates.length <= 1 ? (
                    <span className="font-semibold">{effectiveStaffName || '（スタッフ未解決）'}</span>
                  ) : (
                    <select value={picked} onChange={(e) => setPicked(e.target.value)} className="border border-stone-200 rounded-lg px-2 py-1 text-sm bg-white">
                      <option value="">同姓 {aiResult.staffCandidates.length} 名から選択</option>
                      {aiResult.staffCandidates.map((c) => (
                        <option key={c.id} value={c.id}>{c.name}</option>
                      ))}
                    </select>
                  )}
                  {effectiveLocation && (
                    <span className={`text-xs px-2 py-0.5 rounded loc-${effectiveLocation}`}>{LOCATION_META[effectiveLocation].label}</span>
                  )}
                  {yearMonthLabel && <span className="ml-auto text-xs text-stone-600 tabular-num">{yearMonthLabel}</span>}
                </div>

                {/* Warnings */}
                {aiResult.warnings.length > 0 && (
                  <ul className="space-y-1">
                    {aiResult.warnings.map((w, i) => (
                      <li key={i} className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-1.5">⚠️ {w}</li>
                    ))}
                  </ul>
                )}

                {/* Time + location overrides (only if the AI didn't resolve them) */}
                {(!aiResult.startTime || !aiResult.endTime || !aiResult.location) && (
                  <div className="space-y-2 border border-stone-200 rounded-xl p-3 bg-stone-50">
                    <p className="text-xs text-stone-500">
                      {aiResult.startTime && aiResult.endTime
                        ? '勤務先を指定してください'
                        : aiResult.location
                        ? '勤務時間を指定してください'
                        : '勤務時間と勤務先を指定してください'}
                    </p>
                    {(!aiResult.startTime || !aiResult.endTime) && (
                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <label className="text-[10px] text-stone-500">開始</label>
                          <select value={overrideStart} onChange={(e) => setOverrideStart(e.target.value)} className="w-full border border-stone-200 rounded-lg px-2 py-1.5 text-sm bg-white tabular-num">
                            <option value="">—</option>
                            {TIME_OPTIONS.map((t) => <option key={t} value={t}>{t}</option>)}
                          </select>
                        </div>
                        <div>
                          <label className="text-[10px] text-stone-500">終了</label>
                          <select value={overrideEnd} onChange={(e) => setOverrideEnd(e.target.value)} className="w-full border border-stone-200 rounded-lg px-2 py-1.5 text-sm bg-white tabular-num">
                            <option value="">—</option>
                            {TIME_OPTIONS.map((t) => <option key={t} value={t}>{t}</option>)}
                          </select>
                        </div>
                      </div>
                    )}
                    {!aiResult.location && (
                      <div>
                        <label className="text-[10px] text-stone-500">勤務先</label>
                        <div className="grid grid-cols-3 gap-2 mt-1">
                          {SHIFT_LOCATION_OPTIONS.map((loc) => (
                            <button
                              key={loc}
                              type="button"
                              onClick={() => setOverrideLocation(loc)}
                              className={`py-1.5 rounded-lg text-xs font-medium border-2 ${overrideLocation === loc ? `loc-${loc} border-[color:var(--loc-${loc}-fg)]` : 'bg-white border-transparent text-stone-500'}`}
                            >
                              {LOCATION_META[loc].label}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* Dates list */}
                {aiResult.dates.length > 0 && (
                  <div className="space-y-1">
                    <div className="flex items-center justify-between">
                      <h4 className="text-sm font-semibold">登録候補 <span className="text-xs text-stone-500">{activeDates.length}日</span></h4>
                      {aiResult.excludedDates.length > 0 && (
                        <span className="text-[10px] text-stone-500">除外 {aiResult.excludedDates.length}日</span>
                      )}
                    </div>
                    <div className="border border-stone-100 rounded-xl divide-y divide-stone-100">
                      {aiResult.dates.map((d) => {
                        const parsed = new Date(d + 'T12:00:00')
                        const dow = DOW_JA[parsed.getDay()]
                        const dups = conflictMap[d] ?? []
                        const skip = skipDates.has(d)
                        return (
                          <label key={d} className="flex items-center gap-3 px-3 py-2 text-sm">
                            <input type="checkbox" checked={!skip} onChange={() => toggleSkip(d)} className="w-4 h-4" />
                            <div className="tabular-num flex-shrink-0">{parsed.getMonth() + 1}/{parsed.getDate()}（{dow}）</div>
                            <div className="text-xs text-stone-500 tabular-num">{effectiveStart && effectiveEnd ? `${effectiveStart}–${effectiveEnd}` : '未設定'}</div>
                            {effectiveLocation && (
                              <span className={`text-[10px] px-1.5 py-0.5 rounded loc-${effectiveLocation}`}>{LOCATION_META[effectiveLocation].label}</span>
                            )}
                            {dups.length > 0 && (
                              <span className="text-[10px] text-stone-500">既存 {dups.map((x) => `${x.start_time.slice(0, 5)}-${x.end_time.slice(0, 5)}`).join(', ')}</span>
                            )}
                          </label>
                        )
                      })}
                    </div>
                  </div>
                )}

                {aiResult.excludedDates.length > 0 && (
                  <div className="text-xs text-stone-500 bg-stone-50 rounded-xl p-2 space-y-1">
                    {aiResult.excludedDates.map((d) => (
                      <div key={d}><span className="tabular-num">{d}</span> は除外: {aiResult.excludeReasons[d] ?? '理由なし'}</div>
                    ))}
                  </div>
                )}

                {/* Confirm step */}
                <div className="flex gap-2">
                  {confirmStep ? (
                    <>
                      <button onClick={() => setConfirmStep(false)} className="flex-1 py-3 bg-white border-2 border-stone-200 text-stone-700 rounded-xl text-sm font-medium">戻る</button>
                      <button onClick={commit} disabled={committing || insertablePlans.length === 0} className="flex-1 py-3 text-white rounded-xl text-sm font-medium disabled:opacity-50" style={{ backgroundColor: 'var(--brand-accent)' }}>
                        {committing ? '追加中…' : `${insertablePlans.length}件を下書きに追加`}
                      </button>
                    </>
                  ) : (
                    <button
                      onClick={() => setConfirmStep(true)}
                      disabled={!effectiveStaff || !effectiveStart || !effectiveEnd || insertablePlans.length === 0}
                      className="w-full py-3 text-white rounded-xl text-sm font-semibold disabled:opacity-50"
                      style={{ backgroundColor: 'var(--brand-accent)' }}
                    >
                      登録内容を確認（{insertablePlans.length}件）
                    </button>
                  )}
                </div>
              </>
            )}
          </div>
        )}

        {lastInsertedIds.length > 0 && (
          <p className="text-[10px] text-stone-400">
            直前の一括登録: {lastInsertedIds.length}件（トーストから取り消し可）
          </p>
        )}
      </div>
    </div>
  )
}
