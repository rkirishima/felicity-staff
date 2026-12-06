'use client'
import { useCallback, useEffect, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { toast } from 'sonner'
import { LOCATION_META, SHIFT_LOCATION_OPTIONS, type ShiftLocation } from '@/lib/shift-locations'
import type { RequiredHeadcountRow } from '@/lib/shifts/shortage'

const DAY_TYPES: Array<{ value: string; label: string }> = [
  { value: 'mon', label: '月' },
  { value: 'tue', label: '火' },
  { value: 'wed', label: '水' },
  { value: 'thu', label: '木' },
  { value: 'fri', label: '金' },
  { value: 'sat', label: '土' },
  { value: 'sun', label: '日' },
  { value: 'weekend', label: '土日・特別' },
  { value: 'holiday', label: '祝日' },
]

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
  onChanged: () => void
}

export default function RequiredHeadcountSettings({ open, onClose, onChanged }: Props) {
  const supabase = createClient()
  const [rules, setRules] = useState<RequiredHeadcountRow[]>([])
  const [loading, setLoading] = useState(false)
  const [addLocation, setAddLocation] = useState<ShiftLocation>('cafe')
  const [addDayType, setAddDayType] = useState<string>('mon')
  const [addOverrideDate, setAddOverrideDate] = useState<string>('')
  const [addStart, setAddStart] = useState<string>('11:00')
  const [addEnd, setAddEnd] = useState<string>('17:00')
  const [addCount, setAddCount] = useState<number>(2)
  const [addSkill, setAddSkill] = useState<string>('')
  const [mode, setMode] = useState<'dow' | 'date'>('dow')

  const load = useCallback(async () => {
    setLoading(true)
    const { data, error } = await supabase
      .from('shift_required_headcount')
      .select('id, location, day_type, override_date, start_time, end_time, required_count, note')
      .order('location')
    setLoading(false)
    if (error) {
      toast.error('読み込み失敗: ' + error.message)
      return
    }
    setRules((data ?? []) as RequiredHeadcountRow[])
  }, [supabase])

  useEffect(() => {
    if (!open) return
    // Fetch-on-open pattern: initializing state from a network response is not
    // the "derived state" problem the lint rule guards against.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load()
  }, [open, load])

  async function addRule() {
    if (addStart >= addEnd) {
      toast.error('終了は開始より後にしてください')
      return
    }
    if (addCount < 0) {
      toast.error('必要人数は 0 以上にしてください')
      return
    }
    const payload: Partial<RequiredHeadcountRow> & { location: string; start_time: string; end_time: string; required_count: number } = {
      location: addLocation,
      start_time: addStart,
      end_time: addEnd,
      required_count: addCount,
      required_skill: addSkill.trim() || null,
    }
    if (mode === 'date') {
      if (!addOverrideDate) {
        toast.error('日付を選んでください')
        return
      }
      payload.day_type = null
      payload.override_date = addOverrideDate
    } else {
      payload.day_type = addDayType as RequiredHeadcountRow['day_type']
      payload.override_date = null
    }
    const { error } = await supabase.from('shift_required_headcount').insert(payload)
    if (error) {
      toast.error('追加失敗: ' + error.message)
      return
    }
    toast.success('ルールを追加しました')
    setAddCount(2)
    await load()
    onChanged()
  }

  async function removeRule(id: string) {
    if (!confirm('このルールを削除しますか？')) return
    const { error } = await supabase.from('shift_required_headcount').delete().eq('id', id)
    if (error) {
      toast.error('削除失敗: ' + error.message)
      return
    }
    toast.success('削除しました')
    await load()
    onChanged()
  }

  if (!open) return null

  const grouped: Record<string, RequiredHeadcountRow[]> = {}
  rules.forEach((r) => {
    const g = grouped[r.location] ?? (grouped[r.location] = [])
    g.push(r)
  })

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/40 p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      onClick={onClose}
    >
      <div
        className="w-full sm:max-w-2xl bg-white rounded-t-2xl sm:rounded-2xl shadow-xl p-5 space-y-4 max-h-[90vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
        style={{ color: '#202C2A' }}
      >
        <div className="flex items-center justify-between">
          <h3 className="text-lg font-bold">必要人数の設定</h3>
          <button onClick={onClose} aria-label="閉じる" className="text-stone-400 text-xl leading-none">×</button>
        </div>
        <p className="text-xs text-stone-500">
          勤務先・曜日・時間帯で必要な人数を決めます。特定日だけ変えたいときは「特定日」を選んで日付を指定してください。
        </p>

        {/* Add form */}
        <div className="border border-stone-200 rounded-xl p-3 space-y-3 bg-stone-50">
          <div className="flex items-center gap-2 text-sm">
            <label className="inline-flex items-center gap-1">
              <input
                type="radio"
                name="rule-mode"
                checked={mode === 'dow'}
                onChange={() => setMode('dow')}
              />
              曜日ルール
            </label>
            <label className="inline-flex items-center gap-1">
              <input
                type="radio"
                name="rule-mode"
                checked={mode === 'date'}
                onChange={() => setMode('date')}
              />
              特定日
            </label>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
            <div>
              <label className="text-[10px] text-stone-500">勤務先</label>
              <select
                value={addLocation}
                onChange={(e) => setAddLocation(e.target.value as ShiftLocation)}
                className="w-full border border-stone-200 rounded-lg px-2 py-1.5 text-sm bg-white"
              >
                {SHIFT_LOCATION_OPTIONS.map((loc) => (
                  <option key={loc} value={loc}>{LOCATION_META[loc].label}</option>
                ))}
              </select>
            </div>
            {mode === 'dow' ? (
              <div>
                <label className="text-[10px] text-stone-500">曜日</label>
                <select
                  value={addDayType}
                  onChange={(e) => setAddDayType(e.target.value)}
                  className="w-full border border-stone-200 rounded-lg px-2 py-1.5 text-sm bg-white"
                >
                  {DAY_TYPES.map((dt) => (
                    <option key={dt.value} value={dt.value}>{dt.label}</option>
                  ))}
                </select>
              </div>
            ) : (
              <div>
                <label className="text-[10px] text-stone-500">日付</label>
                <input
                  type="date"
                  value={addOverrideDate}
                  onChange={(e) => setAddOverrideDate(e.target.value)}
                  className="w-full border border-stone-200 rounded-lg px-2 py-1.5 text-sm bg-white"
                />
              </div>
            )}
            <div>
              <label className="text-[10px] text-stone-500">開始</label>
              <select
                value={addStart}
                onChange={(e) => setAddStart(e.target.value)}
                className="w-full border border-stone-200 rounded-lg px-2 py-1.5 text-sm bg-white tabular-num"
              >
                {TIME_OPTIONS.map((t) => <option key={t} value={t}>{t}</option>)}
              </select>
            </div>
            <div>
              <label className="text-[10px] text-stone-500">終了</label>
              <select
                value={addEnd}
                onChange={(e) => setAddEnd(e.target.value)}
                className="w-full border border-stone-200 rounded-lg px-2 py-1.5 text-sm bg-white tabular-num"
              >
                {TIME_OPTIONS.map((t) => <option key={t} value={t}>{t}</option>)}
              </select>
            </div>
            <div>
              <label className="text-[10px] text-stone-500">必要人数</label>
              <input
                type="number"
                min={0}
                value={addCount}
                onChange={(e) => setAddCount(parseInt(e.target.value, 10) || 0)}
                className="w-full border border-stone-200 rounded-lg px-2 py-1.5 text-sm bg-white tabular-num"
              />
            </div>
          </div>
          <div>
            <label className="text-[10px] text-stone-500">必要スキル（任意: barista / kitchen など）</label>
            <input
              type="text"
              value={addSkill}
              onChange={(e) => setAddSkill(e.target.value)}
              placeholder="例: barista"
              className="w-full border border-stone-200 rounded-lg px-2 py-1.5 text-sm bg-white"
            />
          </div>
          <button
            onClick={addRule}
            className="w-full py-2 text-white rounded-xl text-sm font-semibold"
            style={{ backgroundColor: 'var(--brand-accent)' }}
          >
            ルールを追加
          </button>
        </div>

        {/* Existing rules */}
        <div className="space-y-3">
          {loading && <p className="text-xs text-stone-400">読み込み中…</p>}
          {!loading && rules.length === 0 && <p className="text-xs text-stone-400">まだルールがありません。上のフォームで追加してください。</p>}
          {Object.entries(grouped).map(([loc, rows]) => (
            <div key={loc} className="space-y-1.5">
              <h4 className="text-xs font-semibold text-stone-600">
                <span className={`inline-block px-1.5 py-0.5 rounded loc-${loc} mr-1`}>
                  {LOCATION_META[loc as ShiftLocation]?.label ?? loc}
                </span>
              </h4>
              {rows.map((r) => (
                <div key={r.id} className="flex items-center gap-2 border border-stone-100 rounded-lg px-2 py-1.5 text-sm">
                  <div className="text-xs text-stone-500 w-20 flex-shrink-0">
                    {r.override_date
                      ? r.override_date
                      : DAY_TYPES.find((dt) => dt.value === r.day_type)?.label ?? r.day_type}
                  </div>
                  <div className="tabular-num text-xs flex-shrink-0">
                    {r.start_time.slice(0, 5)}–{r.end_time.slice(0, 5)}
                  </div>
                  <div className="text-xs font-semibold flex-shrink-0">{r.required_count}人</div>
                  {r.required_skill && (
                    <div className="text-[10px] px-1 py-0.5 rounded bg-stone-100 text-stone-600 flex-shrink-0">{r.required_skill}</div>
                  )}
                  <div className="text-[10px] text-stone-400 flex-1 truncate">{r.note}</div>
                  <button
                    onClick={() => removeRule(r.id)}
                    className="text-xs text-red-500 hover:text-red-600 px-1 flex-shrink-0"
                  >
                    削除
                  </button>
                </div>
              ))}
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
