'use client'
import { useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { toast } from 'sonner'
import { LOCATION_META, SHIFT_LOCATION_OPTIONS, locationOf, type ShiftLocation } from '@/lib/shift-locations'
import { fmtTime, DOW_JA, type ShiftRow, type StaffRow } from './shiftUtils'
import { logShiftChange } from '@/lib/shifts/changeLog'
import { getAdminSession } from '@/lib/session'

const TIME_OPTIONS: string[] = []
for (let i = 0; i <= 28; i++) {
  const total = 8 * 60 + i * 30
  const h = String(Math.floor(total / 60)).padStart(2, '0')
  const m = String(total % 60).padStart(2, '0')
  TIME_OPTIONS.push(`${h}:${m}`)
}

export type ShiftDraft = {
  id?: string
  staffId: string
  date: string
  startTime: string
  endTime: string
  location: ShiftLocation
  note?: string
  isDraft: boolean
}

type Props = {
  open: boolean
  onClose: () => void
  onSaved: () => void
  staffList: StaffRow[]
  initial?: Partial<ShiftDraft> & { shift?: ShiftRow }
}

export default function ShiftEditDialog(props: Props) {
  // Remount DialogBody whenever the dialog opens with new initial values, so
  // form state is initialized from props without calling setState in an effect.
  if (!props.open) return null
  const key = JSON.stringify({
    id: props.initial?.shift?.id ?? props.initial?.id ?? null,
    staff: props.initial?.staffId ?? props.initial?.shift?.staff_id ?? null,
    date: props.initial?.date ?? props.initial?.shift?.date ?? null,
  })
  return <DialogBody key={key} {...props} />
}

function DialogBody({ open, onClose, onSaved, staffList, initial }: Props) {
  const supabase = createClient()
  const s = initial?.shift
  const [staffId, setStaffId] = useState<string>(initial?.staffId ?? s?.staff_id ?? '')
  const [date] = useState<string>(initial?.date ?? s?.date ?? '')
  const [startTime, setStartTime] = useState<string>(initial?.startTime ?? fmtTime(s?.start_time) ?? '11:00')
  const [endTime, setEndTime] = useState<string>(initial?.endTime ?? fmtTime(s?.end_time) ?? '16:00')
  const [location, setLocation] = useState<ShiftLocation>(initial?.location ?? (s ? locationOf(s) : 'cafe'))
  const [note, setNote] = useState<string>(initial?.note ?? s?.note ?? '')
  const [saving, setSaving] = useState(false)
  const [deleting, setDeleting] = useState(false)

  const editingId = initial?.shift?.id ?? initial?.id
  const isEdit = !!editingId

  async function save(asDraft: boolean) {
    if (!staffId || !date || !startTime || !endTime) {
      toast.error('スタッフ・日付・時間を入力してください')
      return
    }
    if (startTime >= endTime) {
      toast.error('退勤は出勤より後にしてください')
      return
    }
    setSaving(true)
    const payload = {
      staff_id: staffId,
      date,
      start_time: startTime,
      end_time: endTime,
      status: 'approved' as const,
      location,
      note: note || null,
    }
    const editingOriginalIsPublished = isEdit && s && s.is_draft === false
    let res
    if (!isEdit) {
      res = await supabase.from('shifts').insert({ ...payload, is_draft: asDraft })
    } else if (editingOriginalIsPublished && asDraft) {
      // Editing a published shift as a draft: write the proposed changes to a
      // new row that supersedes the original. The original stays visible until
      // the admin hits 公開 in the review dialog.
      const { data: existing } = await supabase
        .from('shifts')
        .select('id')
        .eq('supersedes_shift_id', editingId!)
        .eq('is_draft', true)
        .limit(1)
      if (existing && existing.length > 0) {
        res = await supabase.from('shifts').update(payload).eq('id', existing[0].id)
      } else {
        res = await supabase.from('shifts').insert({
          ...payload,
          is_draft: true,
          supersedes_shift_id: editingId,
        })
      }
    } else {
      res = await supabase.from('shifts').update({ ...payload, is_draft: asDraft }).eq('id', editingId!)
    }
    setSaving(false)
    if (res.error) {
      toast.error((isEdit ? '更新' : '追加') + '失敗: ' + res.error.message)
      return
    }
    // Log the change for the history view.
    const actorId = getAdminSession()?.staffId ?? null
    const before = isEdit && s ? {
      staff_id: s.staff_id,
      date: s.date,
      start_time: s.start_time,
      end_time: s.end_time,
      location: s.location,
      note: s.note ?? null,
      status: s.status,
      is_draft: s.is_draft ?? false,
    } : null
    const after = {
      staff_id: staffId,
      date,
      start_time: startTime,
      end_time: endTime,
      location,
      note: note || null,
      status: 'approved',
      is_draft: !isEdit ? asDraft : editingOriginalIsPublished && asDraft ? true : asDraft,
    }
    await logShiftChange(supabase, {
      shiftId: editingId ?? null,
      action: isEdit ? 'update' : 'insert',
      actorStaffId: actorId,
      before,
      after,
    })
    toast.success(asDraft ? '下書きに保存しました' : isEdit ? '勤務を更新しました' : '勤務を追加しました')
    onSaved()
    onClose()
  }

  async function remove() {
    if (!editingId) return
    if (!confirm('この勤務を削除しますか？')) return
    setDeleting(true)
    const before = s ? {
      staff_id: s.staff_id,
      date: s.date,
      start_time: s.start_time,
      end_time: s.end_time,
      location: s.location,
      note: s.note ?? null,
      status: s.status,
      is_draft: s.is_draft ?? false,
    } : null
    const { error } = await supabase.from('shifts').delete().eq('id', editingId)
    setDeleting(false)
    if (error) {
      toast.error('削除失敗: ' + error.message)
      return
    }
    await logShiftChange(supabase, {
      shiftId: editingId,
      action: 'delete',
      actorStaffId: getAdminSession()?.staffId ?? null,
      before,
    })
    toast.success('削除しました')
    onSaved()
    onClose()
  }

  if (!open) return null

  const dateLabel = date
    ? (() => {
        const d = new Date(date + 'T12:00:00')
        return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日（${DOW_JA[d.getDay()]}）`
      })()
    : ''

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/40 p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      onClick={onClose}
    >
      <div
        className="w-full sm:max-w-md bg-white rounded-t-2xl sm:rounded-2xl shadow-xl p-5 space-y-4"
        onClick={(e) => e.stopPropagation()}
        style={{ color: '#202C2A' }}
      >
        <div className="flex items-center justify-between">
          <h3 className="text-lg font-bold">{isEdit ? '勤務を編集' : '勤務を追加'}</h3>
          <button onClick={onClose} aria-label="閉じる" className="text-stone-400 text-xl leading-none">×</button>
        </div>

        {dateLabel && <p className="text-sm text-stone-500">{dateLabel}</p>}

        <div className="space-y-1.5">
          <label className="text-xs text-stone-500">スタッフ</label>
          <select
            value={staffId}
            onChange={(e) => setStaffId(e.target.value)}
            className="w-full border border-stone-200 rounded-xl px-3 py-2 text-sm bg-white"
          >
            <option value="">選択してください</option>
            {(() => {
              const eligible = staffList.filter((s) => s.role !== 'accountant')
              const barista = eligible.filter((s) => s.job_type === 'barista')
              const kitchen = eligible.filter((s) => s.job_type === 'kitchen')
              const other = eligible.filter((s) => !s.job_type)
              return (
                <>
                  {barista.length > 0 && (
                    <optgroup label="バリスタ">
                      {barista.map((s) => (<option key={s.id} value={s.id}>{s.name}</option>))}
                    </optgroup>
                  )}
                  {kitchen.length > 0 && (
                    <optgroup label="キッチン">
                      {kitchen.map((s) => (<option key={s.id} value={s.id}>{s.name}</option>))}
                    </optgroup>
                  )}
                  {other.length > 0 && (
                    <optgroup label="その他">
                      {other.map((s) => (<option key={s.id} value={s.id}>{s.name}</option>))}
                    </optgroup>
                  )}
                </>
              )
            })()}
          </select>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <label className="text-xs text-stone-500">出勤</label>
            <select
              value={startTime}
              onChange={(e) => setStartTime(e.target.value)}
              className="w-full border border-stone-200 rounded-xl px-3 py-2 text-sm bg-white tabular-num"
            >
              {TIME_OPTIONS.map((t) => <option key={t} value={t}>{t}</option>)}
            </select>
          </div>
          <div className="space-y-1.5">
            <label className="text-xs text-stone-500">退勤</label>
            <select
              value={endTime}
              onChange={(e) => setEndTime(e.target.value)}
              className="w-full border border-stone-200 rounded-xl px-3 py-2 text-sm bg-white tabular-num"
            >
              {TIME_OPTIONS.map((t) => <option key={t} value={t}>{t}</option>)}
            </select>
          </div>
        </div>

        <div className="space-y-1.5">
          <label className="text-xs text-stone-500">勤務先</label>
          <div className="grid grid-cols-3 gap-2">
            {SHIFT_LOCATION_OPTIONS.map((loc) => {
              const meta = LOCATION_META[loc]
              const active = location === loc
              return (
                <button
                  key={loc}
                  type="button"
                  onClick={() => setLocation(loc)}
                  className={`py-2 rounded-xl text-xs font-medium border-2 transition-all ${active ? `loc-${loc} ${meta.border}` : 'bg-white border-transparent text-stone-500'}`}
                >
                  {meta.label}
                </button>
              )
            })}
          </div>
        </div>

        <div className="space-y-1.5">
          <label className="text-xs text-stone-500">メモ（任意）</label>
          <input
            type="text"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="例: 新人フォロー"
            className="w-full border border-stone-200 rounded-xl px-3 py-2 text-sm bg-white"
          />
        </div>

        <div className="flex flex-col sm:flex-row gap-2 pt-1">
          <button
            onClick={() => save(true)}
            disabled={saving}
            className="flex-1 py-3 bg-white border-2 border-stone-200 text-stone-700 rounded-xl text-sm font-medium disabled:opacity-50"
          >
            {saving ? '保存中…' : '下書きに保存'}
          </button>
          <button
            onClick={() => save(false)}
            disabled={saving}
            className="flex-1 py-3 text-white rounded-xl text-sm font-medium disabled:opacity-50"
            style={{ backgroundColor: 'var(--brand-accent)' }}
          >
            {saving ? '保存中…' : isEdit ? '更新して公開' : '追加して公開'}
          </button>
        </div>

        {isEdit && (
          <button
            onClick={remove}
            disabled={deleting}
            className="w-full py-2 text-sm text-red-500 hover:text-red-600"
          >
            {deleting ? '削除中…' : 'この勤務を削除'}
          </button>
        )}
      </div>
    </div>
  )
}
