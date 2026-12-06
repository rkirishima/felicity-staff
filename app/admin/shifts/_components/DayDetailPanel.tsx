'use client'
import { useMemo, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { toast } from 'sonner'
import { LOCATION_META, SHIFT_LOCATION_OPTIONS, locationOf, type ShiftLocation } from '@/lib/shift-locations'
import { fmtTime, DOW_JA, type ShiftRow, type StaffRow } from './shiftUtils'
import {
  computeShortages,
  findCandidates,
  type Candidate,
  type RequiredHeadcountRow,
  type ShortageInterval,
} from '@/lib/shifts/shortage'
import { compareShiftToTimeclock, comparisonBadge, type AttendanceRow } from '@/lib/shifts/timeclock'

type Props = {
  date: string
  shifts: ShiftRow[]
  pending: ShiftRow[]
  staffList: StaffRow[]
  rules: RequiredHeadcountRow[]
  specialBusinessDays: string[]
  attendance?: AttendanceRow[]
  onOpenSettings: () => void
  onCandidatePicked: (staffId: string, date: string, start: string, end: string, location: ShiftLocation) => void
}

const CHART_START = 9 * 60
const CHART_END = 20 * 60
const CHART_SPAN = CHART_END - CHART_START

function timeToPct(mins: number): number {
  return ((mins - CHART_START) / CHART_SPAN) * 100
}

function parseTimeToMin(t: string): number {
  if (!t) return 0
  const [h, m] = t.slice(0, 5).split(':').map((x) => parseInt(x, 10))
  return (h || 0) * 60 + (m || 0)
}

export default function DayDetailPanel({
  date,
  shifts,
  pending,
  staffList,
  rules,
  specialBusinessDays,
  attendance = [],
  onOpenSettings,
  onCandidatePicked,
}: Props) {
  const [location, setLocation] = useState<ShiftLocation>('cafe')
  const [showRequests, setShowRequests] = useState(true)
  const [selectedShortage, setSelectedShortage] = useState<ShortageInterval | null>(null)
  const supabase = createClient()

  const specialSet = useMemo(() => new Set(specialBusinessDays), [specialBusinessDays])
  const staffSkills = useMemo(() => {
    const map: Record<string, string | null | undefined> = {}
    for (const s of staffList) map[s.id] = s.skill
    return map
  }, [staffList])
  const shortages = useMemo(
    () => computeShortages(date, location, rules, shifts, specialSet, staffSkills),
    [date, location, rules, shifts, specialSet, staffSkills],
  )

  const dayShiftsInLoc = useMemo(
    () =>
      shifts.filter(
        (s) =>
          s.date === date &&
          s.staff_id &&
          s.status !== 'rejected' &&
          s.status !== 'pending' &&
          (s.location ?? 'cafe') === location,
      ),
    [shifts, date, location],
  )

  const dayRequestsInLoc = useMemo(
    () =>
      pending.filter(
        (s) =>
          s.date === date &&
          s.staff_id &&
          s.status === 'pending' &&
          (s.location ?? 'cafe') === location,
      ),
    [pending, date, location],
  )

  // Staff who appear in bars = anyone with an approved or pending shift today in this location
  const staffInBars = useMemo(() => {
    const ids = new Set<string>()
    dayShiftsInLoc.forEach((s) => s.staff_id && ids.add(s.staff_id))
    if (showRequests) dayRequestsInLoc.forEach((s) => s.staff_id && ids.add(s.staff_id))
    return staffList.filter((s) => ids.has(s.id))
  }, [dayShiftsInLoc, dayRequestsInLoc, staffList, showRequests])

  const requiredCountNote = useMemo(() => {
    if (shortages.length > 0) return null
    const locRules = rules.filter((r) => r.location === location)
    if (locRules.length === 0) return '必要人数の設定がまだありません'
    return '不足はありません'
  }, [rules, location, shortages.length])

  const d = new Date(date + 'T12:00:00')
  const headerLabel = `${d.getMonth() + 1}月${d.getDate()}日（${DOW_JA[d.getDay()]}）の配置`

  // Candidates are computed only when a shortage is selected.
  const candidates: Candidate[] = useMemo(() => {
    if (!selectedShortage) return []
    return findCandidates(
      date,
      location,
      selectedShortage.startTime,
      selectedShortage.endTime,
      staffList,
      shifts.filter((s) => s.date === date),
      pending.filter((s) => s.date === date),
      selectedShortage.requiredSkill ?? null,
    )
  }, [selectedShortage, date, location, staffList, shifts, pending])

  async function addDraftFromCandidate(c: Candidate) {
    if (!selectedShortage) return
    const payload = {
      staff_id: c.staff.id,
      date,
      start_time: c.suggestedStart,
      end_time: c.suggestedEnd,
      status: 'approved',
      location,
      is_draft: true,
    }
    const { error } = await supabase.from('shifts').insert(payload)
    if (error) {
      toast.error('下書きに追加できませんでした: ' + error.message)
      return
    }
    toast.success(`${c.staff.name} を下書きに追加しました`)
    onCandidatePicked(c.staff.id, date, c.suggestedStart, c.suggestedEnd, location)
  }

  return (
    <section className="bg-white rounded-2xl shadow-sm p-4 space-y-4" style={{ color: 'var(--brand-ink)' }}>
      <div className="flex items-center gap-2 flex-wrap">
        <h2 className="text-base font-bold">{headerLabel}</h2>
        <button
          onClick={onOpenSettings}
          className="ml-auto text-xs px-2 py-1 border border-stone-200 rounded-lg text-stone-600 hover:bg-stone-50"
        >
          必要人数を設定
        </button>
      </div>

      {/* Location selector + request toggle */}
      <div className="flex items-center gap-3 flex-wrap text-sm">
        <label className="text-xs text-stone-500">勤務先</label>
        <select
          value={location}
          onChange={(e) => {
            setLocation(e.target.value as ShiftLocation)
            setSelectedShortage(null)
          }}
          className="border border-stone-200 rounded-lg px-2 py-1 bg-white"
        >
          {SHIFT_LOCATION_OPTIONS.map((loc) => (
            <option key={loc} value={loc}>{LOCATION_META[loc].label}</option>
          ))}
        </select>
        <div className="flex items-center gap-1 ml-auto text-xs">
          <span className="inline-flex items-center gap-1">
            <span className={`inline-block w-4 h-3 rounded-sm bar-${location}`} style={{ backgroundColor: `var(--loc-${location}-fg)` }} />
            確定勤務
          </span>
          <span className="inline-flex items-center gap-1 ml-2">
            <span
              className="inline-block w-4 h-3 rounded-sm border-2 border-dashed"
              style={{ borderColor: `var(--loc-${location}-fg)` }}
            />
            希望
          </span>
          <label className="ml-3 inline-flex items-center gap-1">
            <input
              type="checkbox"
              checked={showRequests}
              onChange={(e) => setShowRequests(e.target.checked)}
            />
            希望を重ねる
          </label>
        </div>
      </div>

      {/* Chart */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className="lg:col-span-2 space-y-2">
          {/* Axis */}
          <div className="relative h-5 text-[10px] text-stone-400 border-b border-stone-200">
            {[10, 12, 14, 16, 18].map((h) => (
              <span
                key={h}
                className="absolute tabular-num"
                style={{ left: `${timeToPct(h * 60)}%`, transform: 'translateX(-50%)' }}
              >
                {h}:00
              </span>
            ))}
          </div>
          {staffInBars.length === 0 && (
            <p className="text-xs text-stone-400 py-4 text-center">
              この日の{LOCATION_META[location].label}勤務は登録されていません
            </p>
          )}
          {staffInBars.map((staff) => {
            const myApproved = dayShiftsInLoc.filter((s) => s.staff_id === staff.id)
            const myPending = showRequests ? dayRequestsInLoc.filter((s) => s.staff_id === staff.id) : []
            const tcBadge = myApproved.length > 0
              ? comparisonBadge(compareShiftToTimeclock(myApproved[0], attendance, Date.now()))
              : null
            return (
              <div key={staff.id} className="grid grid-cols-[96px_1fr] items-center gap-2">
                <div className="text-sm font-semibold truncate flex items-center gap-1">
                  <span
                    className="inline-block w-2 h-2 rounded-full flex-shrink-0"
                    style={{ backgroundColor: `var(--job-${staff.job_type ?? 'unset'}-fg)` }}
                    title={staff.job_type === 'barista' ? 'バリスタ' : staff.job_type === 'kitchen' ? 'キッチン' : ''}
                  />
                  <span className="truncate">{staff.name}</span>
                  {tcBadge && (
                    <span
                      className={`text-[9px] px-1 py-0.5 rounded flex-shrink-0 ${
                        tcBadge.tone === 'ok'
                          ? 'bg-emerald-50 text-emerald-700'
                          : tcBadge.tone === 'warn'
                          ? 'shortage'
                          : tcBadge.tone === 'err'
                          ? 'overlap'
                          : 'bg-stone-100 text-stone-500'
                      }`}
                    >
                      {tcBadge.text}
                    </span>
                  )}
                </div>
                <div className="relative h-7 bg-stone-50 rounded-lg">
                  {myApproved.map((s) => {
                    const sm = parseTimeToMin(s.start_time)
                    const em = parseTimeToMin(s.end_time)
                    return (
                      <div
                        key={s.id}
                        className="absolute top-1 bottom-1 rounded-md flex items-center px-2 text-[11px] font-semibold tabular-num"
                        style={{
                          left: `${timeToPct(sm)}%`,
                          width: `${timeToPct(em) - timeToPct(sm)}%`,
                          backgroundColor: `var(--loc-${location}-fg)`,
                          color: '#fff',
                          opacity: s.is_draft ? 0.6 : 1,
                        }}
                      >
                        {fmtTime(s.start_time)}–{fmtTime(s.end_time)}
                        {s.is_draft && <span className="ml-1 text-[9px]">下書き</span>}
                      </div>
                    )
                  })}
                  {myPending.map((s) => {
                    const sm = parseTimeToMin(s.start_time)
                    const em = parseTimeToMin(s.end_time)
                    return (
                      <div
                        key={s.id}
                        className="absolute top-1 bottom-1 rounded-md border-2 border-dashed flex items-center px-2 text-[11px] font-semibold tabular-num"
                        style={{
                          left: `${timeToPct(sm)}%`,
                          width: `${timeToPct(em) - timeToPct(sm)}%`,
                          borderColor: `var(--loc-${location}-fg)`,
                          color: `var(--loc-${location}-fg)`,
                        }}
                      >
                        希望 {fmtTime(s.start_time)}–{fmtTime(s.end_time)}
                      </div>
                    )
                  })}
                </div>
              </div>
            )
          })}

          {/* Shortage pills on the chart */}
          {shortages.length > 0 && (
            <div className="grid grid-cols-[96px_1fr] items-center gap-2 pt-2 border-t border-stone-100">
              <div className="text-xs text-stone-500">不足</div>
              <div className="relative h-7">
                {shortages.map((sh, i) => (
                  <button
                    key={`${sh.startTime}-${i}`}
                    onClick={() => setSelectedShortage(sh)}
                    className="shortage absolute top-0 bottom-0 rounded-md flex items-center px-2 text-[11px] font-semibold tabular-num border border-[color:var(--short-fg)]/20"
                    style={{
                      left: `${timeToPct(sh.startMin)}%`,
                      width: `${timeToPct(sh.endMin) - timeToPct(sh.startMin)}%`,
                      outline: selectedShortage === sh ? '2px solid var(--short-fg)' : undefined,
                    }}
                    title={`必要${sh.required}人 / 配置${sh.actual}人`}
                  >
                    {sh.shortBy}人不足
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Right pane: detail + candidates */}
        <div className="space-y-2">
          <h3 className="text-sm font-semibold">明細</h3>
          {shortages.length === 0 && (
            <div className="text-xs text-stone-500 bg-stone-50 rounded-xl p-3">
              {requiredCountNote ?? '不足はありません'}
            </div>
          )}
          {shortages.map((sh, i) => {
            const isSelected = selectedShortage === sh
            return (
              <button
                key={`row-${sh.startTime}-${i}`}
                onClick={() => setSelectedShortage(sh)}
                className={`w-full text-left shortage rounded-xl p-2 ${isSelected ? 'ring-2 ring-[color:var(--short-fg)]' : ''}`}
              >
                <div className="flex items-center justify-between">
                  <span className="text-sm font-semibold">
                    <span className={`inline-block px-1.5 py-0.5 rounded loc-${location} mr-1 text-xs`}>{LOCATION_META[location].label}</span>
                    <span className="tabular-num">{sh.startTime}–{sh.endTime}</span>
                    {sh.requiredSkill && (
                      <span className="ml-1 text-[10px] px-1 py-0.5 rounded bg-stone-100 text-stone-600">{sh.requiredSkill}</span>
                    )}
                  </span>
                  <span className="text-xs font-semibold">{sh.shortBy}人不足</span>
                </div>
                <div className="text-[11px] mt-0.5 opacity-75">必要{sh.required}人／配置{sh.actual}人</div>
              </button>
            )
          })}

          {selectedShortage && (
            <>
              <h3 className="text-sm font-semibold pt-2">配置できる候補</h3>
              {candidates.length === 0 && <p className="text-xs text-stone-500">候補になるスタッフがいません</p>}
              {candidates.map((c) => (
                <CandidateRow key={c.staff.id} c={c} onAdd={() => addDraftFromCandidate(c)} />
              ))}
            </>
          )}
        </div>
      </div>
    </section>
  )
}

function CandidateRow({ c, onAdd }: { c: Candidate; onAdd: () => void }) {
  const labelMap: Record<Candidate['status'], { text: string; cls: string }> = {
    hope_covers: { text: '希望時間内', cls: 'loc-cafe' },
    available: { text: '他の勤務なし', cls: 'bg-stone-100 text-stone-700' },
    free_window: { text: 'この時間は空き', cls: 'bg-stone-100 text-stone-700' },
    hope_overlaps: { text: '希望の一部内', cls: 'loc-cafe' },
    declined: { text: '希望は別時間', cls: 'bg-stone-100 text-stone-500' },
    conflict: { text: '他会場で勤務中', cls: 'overlap' },
  }
  const lbl = labelMap[c.status]
  const primary = c.status === 'hope_covers' || c.status === 'available'
  return (
    <div className={`rounded-xl p-2 ${c.status === 'conflict' ? 'bg-stone-50' : primary ? 'bg-[var(--brand-accent-soft)]' : 'bg-stone-50'}`}>
      <div className="flex items-center justify-between">
        <div className="text-sm font-semibold flex items-center gap-1.5">
          <span
            className="inline-block w-2 h-2 rounded-full flex-shrink-0"
            style={{ backgroundColor: `var(--job-${c.staff.job_type ?? 'unset'}-fg)` }}
            title={c.staff.job_type === 'barista' ? 'バリスタ' : c.staff.job_type === 'kitchen' ? 'キッチン' : ''}
          />
          <span>{c.staff.name}</span>
        </div>
        {c.hopeInterval && (
          <div className="text-xs tabular-num text-stone-500">{c.hopeInterval.start}–{c.hopeInterval.end}</div>
        )}
      </div>
      <div className="flex items-center gap-1 mt-1 flex-wrap">
        <span className={`inline-block text-[10px] px-1.5 py-0.5 rounded-full ${lbl.cls}`}>{lbl.text}</span>
        {c.conflictInterval && (
          <span className="text-[10px] text-stone-500 tabular-num">
            {c.conflictInterval.start}–{c.conflictInterval.end} {LOCATION_META[locationOf({ location: c.conflictInterval.location })].label}
          </span>
        )}
      </div>
      {c.canAddAsDraft && (
        <button
          onClick={onAdd}
          className="mt-2 w-full py-1.5 text-white rounded-lg text-xs font-semibold"
          style={{ backgroundColor: 'var(--brand-accent)' }}
        >
          下書きに追加（{c.suggestedStart}–{c.suggestedEnd}）
        </button>
      )}
    </div>
  )
}
