'use client'
export const dynamic = 'force-dynamic'
import { useEffect, useRef, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { toast } from 'sonner'
import { useRouter } from 'next/navigation'
import { getAdminSession } from '@/lib/session'
import { LOCATION_META, SHIFT_LOCATION_OPTIONS, locationOf, type ShiftLocation } from '@/lib/shift-locations'
import { loadShiftDeadlineSettings, saveShiftDeadline, saveLateAllow, deadlineStatusOf, type ShiftDeadlineSettings } from '@/lib/shifts/deadline'
import { isRegularClosedDay, specialDayOf } from '@/lib/shifts/closedDays'
import { getHolidaysOf } from 'japanese-holidays'
import WeekView from './_components/WeekView'
import ShiftEditDialog from './_components/ShiftEditDialog'
import AiBulkDialog from './_components/AiBulkDialog'
import DayDetailPanel from './_components/DayDetailPanel'
import RequiredHeadcountSettings from './_components/RequiredHeadcountSettings'
import PublishReviewDialog from './_components/PublishReviewDialog'
import MobileDayList from './_components/MobileDayList'
import CloneWeekDialog from './_components/CloneWeekDialog'
import PayrollProjectionPanel from './_components/PayrollProjectionPanel'
import ChangeHistoryDialog from './_components/ChangeHistoryDialog'
import SwapRequestsPanel from './_components/SwapRequestsPanel'
import MonthView from './_components/MonthView'
import RequestsPanel from './_components/RequestsPanel'
import type { AttendanceRow } from '@/lib/shifts/timeclock'
import { startOfWeek, addDays, fmtDate, type ShiftRow } from './_components/shiftUtils'
import type { RequiredHeadcountRow } from '@/lib/shifts/shortage'

const MONTHS = ['1月','2月','3月','4月','5月','6月','7月','8月','9月','10月','11月','12月']
const DAYS = ['日','月','火','水','木','金','土']
// 既定のキッチンカー営業時間（一括生成のデフォルト）
const KITCHEN_CAR_DEFAULT_START = '10:00'
const KITCHEN_CAR_DEFAULT_END = '15:00'

const TIME_OPTIONS: string[] = []
for (let i = 0; i <= 28; i++) {
  const total = 8 * 60 + i * 30
  const h = String(Math.floor(total / 60)).padStart(2,'0')
  const m = String(total % 60).padStart(2,'0')
  TIME_OPTIONS.push(`${h}:${m}`)
}

// shift_templates の day_type 判定（土日祝・特別営業日は 'weekend'、平日は曜日コード）
// dateStr はローカル 'YYYY-MM-DD'（toISOString のUTCずれを避けるため呼び出し側で生成）
function classifyDayType(d: Date, dateStr: string, specialDays: string[], holidays: Record<string, string>): string {
  const dow = d.getDay()
  if (dow === 0 || dow === 6 || holidays[dateStr] || specialDays.includes(dateStr)) return 'weekend'
  return ['sun','mon','tue','wed','thu','fri','sat'][dow]
}

export default function AdminShiftsPage() {
  const [tab, setTab] = useState<'calendar' | 'requests'>('calendar')
  const [viewMode, setViewMode] = useState<'week' | 'list' | 'month'>('week')
  const [viewMonth, setViewMonth] = useState(new Date())
  const [weekAnchor, setWeekAnchor] = useState<Date>(() => startOfWeek(new Date()))
  const [listAnchor, setListAnchor] = useState<Date>(() => {
    const d = new Date()
    d.setHours(0, 0, 0, 0)
    return d
  })
  const [isDesktop, setIsDesktop] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.matchMedia('(min-width: 1024px)').matches : true,
  )
  const [shifts, setShifts] = useState<any[]>([])
  const [pending, setPending] = useState<any[]>([])
  const [staffList, setStaffList] = useState<any[]>([])
  const [selectedDate, setSelectedDate] = useState<string | null>(null)
  const [addStaff, setAddStaff] = useState('')
  const [addStart, setAddStart] = useState('')
  const [addEnd, setAddEnd] = useState('')
  const [addLocation, setAddLocation] = useState<ShiftLocation>('cafe')
  const [loading, setLoading] = useState(false)
  // 週間グリッドの編集ダイアログ
  const [dialogOpen, setDialogOpen] = useState(false)
  const [dialogInitial, setDialogInitial] = useState<{ shift?: ShiftRow; staffId?: string; date?: string } | null>(null)
  // 必要人数ルールと設定モーダル
  const [rules, setRules] = useState<RequiredHeadcountRow[]>([])
  const [settingsOpen, setSettingsOpen] = useState(false)
  // AI一括ダイアログ
  const [aiBulkOpen, setAiBulkOpen] = useState(false)
  // 公開前の確認ダイアログ
  const [publishOpen, setPublishOpen] = useState(false)
  // 前週コピーダイアログ
  const [cloneOpen, setCloneOpen] = useState(false)
  // 変更履歴ダイアログ
  const [historyOpen, setHistoryOpen] = useState(false)
  // 打刻実績（週間/リストの不足検知と差分表示用）
  const [attendance, setAttendance] = useState<AttendanceRow[]>([])
  // 月間表示のフィルタ (表示絞込。不足判定は全シフトを対象にする)
  const [locationFilter, setLocationFilter] = useState<'all' | ShiftLocation>('all')
  const [staffFilter, setStaffFilter] = useState<'all' | string>('all')
  // 申請状況サイドパネル
  const [requestsPanelOpen, setRequestsPanelOpen] = useState(false)
  const [selectedRequest, setSelectedRequest] = useState<ShiftRow | null>(null)
  // キッチンカー一括登録（日ごとに担当・時間を変えられる）
  type BulkRow = {
    id: string
    date: string
    staffId: string
    startTime: string
    endTime: string
    include: boolean
  }
  const [bulkRows, setBulkRows] = useState<BulkRow[]>([])
  const [bulkLoading, setBulkLoading] = useState(false)
  const [showBulk, setShowBulk] = useState(false)
  const [extraDate, setExtraDate] = useState('')
  // AIシフト提案（フェーズ1：申請プールへの助言）
  type AiRec = { id: string; action: 'approve' | 'hold'; reason: string }
  type AiResult = { summary: string; recommendations: AiRec[]; warnings: string[] }
  const [aiLoading, setAiLoading] = useState(false)
  const [aiResult, setAiResult] = useState<AiResult | null>(null)
  // 申請受付の締切
  const [deadlineSettings, setDeadlineSettings] = useState<ShiftDeadlineSettings>({ deadlines: {}, lateAllow: {} })
  const [deadlineDraft, setDeadlineDraft] = useState('')
  const [deadlineSaving, setDeadlineSaving] = useState(false)
  // @1募集枠の生成
  const [templates, setTemplates] = useState<any[]>([])
  const [holidays, setHolidays] = useState<Record<string, string>>({})
  const [specialDays, setSpecialDays] = useState<string[]>([])
  const [openingsGenerating, setOpeningsGenerating] = useState(false)
  const supabase = createClient()
  const router = useRouter()

  useEffect(() => {
    if (!getAdminSession()) { router.replace('/admin'); return }
    supabase.from('staff').select('id, name, role, hourly_rate, skill, job_type')
      .eq('active', true).not('role', 'in', '("accountant")')
      .order('name').then(({ data }) => setStaffList(data ?? []))
  }, [])

  // Respond to viewport changes and default to the list view on phones.
  useEffect(() => {
    if (typeof window === 'undefined') return
    const mq = window.matchMedia('(min-width: 1024px)')
    const handler = () => setIsDesktop(mq.matches)
    handler()
    mq.addEventListener('change', handler)
    return () => mq.removeEventListener('change', handler)
  }, [])

  // One-time default: mobile users land on list, desktop on week.
  const defaultedViewModeRef = useRef(false)
  useEffect(() => {
    if (defaultedViewModeRef.current) return
    defaultedViewModeRef.current = true
    if (!isDesktop) setViewMode('list')
  }, [isDesktop])

  useEffect(() => { loadShifts(); loadPending(); loadDeadlines(); loadTemplateData(); loadRules() }, [viewMonth, viewMode, weekAnchor, listAnchor])

  async function loadRules() {
    const { data, error } = await supabase
      .from('shift_required_headcount')
      .select('id, location, day_type, override_date, start_time, end_time, required_count, required_skill, note')
    if (error) { console.error(error); return }
    setRules((data ?? []) as RequiredHeadcountRow[])
  }

  async function loadAttendance(from: string, to: string) {
    const { data, error } = await supabase
      .from('attendance')
      .select('id, staff_id, date, clock_in, clock_out, shift_id')
      .gte('date', from)
      .lte('date', to)
    if (error) { console.error(error); return }
    setAttendance((data ?? []) as AttendanceRow[])
  }

  async function loadTemplateData() {
    const yy = viewMonth.getFullYear()
    const map: Record<string, string> = {}
    ;(getHolidaysOf(yy) ?? []).forEach((h: any) => {
      map[yy + '-' + String(h.month).padStart(2,'0') + '-' + String(h.date).padStart(2,'0')] = h.name
    })
    setHolidays(map)
    const { data: tpl } = await supabase.from('shift_templates').select('id, day_type, name, start_time, end_time')
    setTemplates(tpl ?? [])
    const { data: sp } = await supabase.from('special_business_days').select('date, day_type')
    setSpecialDays((sp ?? []).filter((d: any) => d.day_type === 'weekend').map((d: any) => d.date))
  }

  // 対象月の @1 募集枠（staff_id=null / status=approved / template_id付き）を冪等に一括生成
  async function generateOpenings() {
    const yy = viewMonth.getFullYear()
    const mo = viewMonth.getMonth()
    const pad = (n: number) => String(n).padStart(2, '0')
    const daysInMonth = new Date(yy, mo + 1, 0).getDate()
    if (templates.length === 0) { toast.error('シフトテンプレートが読み込めていません'); return }
    // 既存の募集枠（重複生成を避ける）
    const { data: existing } = await supabase.from('shifts')
      .select('date, template_id')
      .gte('date', `${yy}-${pad(mo + 1)}-01`)
      .lte('date', `${yy}-${pad(mo + 1)}-${pad(daysInMonth)}`)
      .is('staff_id', null)
    const existingSet = new Set((existing ?? []).map((r: any) => `${r.date}|${r.template_id}`))
    const rows: any[] = []
    for (let day = 1; day <= daysInMonth; day++) {
      const date = new Date(yy, mo, day)
      const dateStr = `${yy}-${pad(mo + 1)}-${pad(day)}`
      if (isRegularClosedDay(dateStr)) continue // 定休日（10月〜毎週金曜）は募集枠を作らない
      const dt = classifyDayType(date, dateStr, specialDays, holidays)
      for (const t of templates.filter(t => t.day_type === dt)) {
        if (existingSet.has(`${dateStr}|${t.id}`)) continue
        rows.push({
          staff_id: null, date: dateStr,
          start_time: t.start_time, end_time: t.end_time,
          status: 'approved', location: 'cafe', template_id: t.id,
        })
      }
    }
    if (rows.length === 0) { toast('生成する枠はありません（既に生成済みです）'); return }
    if (!confirm(`${mo + 1}月の@1募集枠を ${rows.length}件 生成します。よろしいですか？`)) return
    setOpeningsGenerating(true)
    const { error } = await supabase.from('shifts').insert(rows)
    setOpeningsGenerating(false)
    if (error) { toast.error('生成失敗: ' + error.message); return }
    toast.success(`${rows.length}件の募集枠を生成しました 📋`)
    loadShifts()
  }

  function monthKey() {
    return viewMonth.getFullYear() + '-' + String(viewMonth.getMonth() + 1).padStart(2, '0')
  }

  async function loadDeadlines() {
    const s = await loadShiftDeadlineSettings(supabase)
    setDeadlineSettings(s)
    setDeadlineDraft(s.deadlines[monthKey()] ?? '')
  }

  async function saveDeadline() {
    setDeadlineSaving(true)
    const { error } = await saveShiftDeadline(supabase, monthKey(), deadlineDraft || null)
    setDeadlineSaving(false)
    if (error) { toast.error('保存失敗: ' + error.message); return }
    toast.success(deadlineDraft ? '締切を設定しました' : '締切を解除しました')
    loadDeadlines()
  }

  async function toggleLateAllow() {
    const cur = !!deadlineSettings.lateAllow[monthKey()]
    const { error } = await saveLateAllow(supabase, monthKey(), !cur)
    if (error) { toast.error('保存失敗: ' + error.message); return }
    toast.success(!cur ? '遅れ申請を開放しました' : '遅れ申請を締めました')
    loadDeadlines()
  }

  async function loadShifts() {
    // 週間 / リスト / 月間で読み込み範囲を切り替え。同じ shifts 配列に反映。
    let from: string, to: string
    if (viewMode === 'week') {
      from = fmtDate(weekAnchor)
      to = fmtDate(addDays(weekAnchor, 6))
    } else if (viewMode === 'list') {
      from = fmtDate(listAnchor)
      to = fmtDate(addDays(listAnchor, 20))
    } else {
      const y = viewMonth.getFullYear()
      const m = String(viewMonth.getMonth() + 1).padStart(2,'0')
      const last = new Date(y, viewMonth.getMonth() + 1, 0).getDate()
      from = `${y}-${m}-01`
      to = `${y}-${m}-${last}`
    }
    const { data, error } = await supabase.from('shifts')
      .select('id, staff_id, date, start_time, end_time, status, location, note, is_draft')
      .gte('date', from)
      .lte('date', to)
      .order('date')
    if (error) { console.error(error); return }
    const { data: staffData } = await supabase.from('staff').select('id, name')
    const staffMap: Record<string, string> = {}
    ;(staffData ?? []).forEach((s: any) => { staffMap[s.id] = s.name })
    setShifts((data ?? []).map((sh: any) => ({
      ...sh,
      staffName: sh.staff_id ? (staffMap[sh.staff_id] ?? '') : '募集中',
      isOpen: !sh.staff_id,
    })))
    await loadAttendance(from, to)
  }

  async function loadPending() {
    const { data, error } = await supabase.from('shifts')
      .select('id, staff_id, date, start_time, end_time, status, location, template_id')
      .eq('status', 'pending').order('date')
    if (error) { console.error(error); return }
    const { data: staffData } = await supabase.from('staff').select('id, name')
    const staffMap: Record<string, string> = {}
    ;(staffData ?? []).forEach((s: any) => { staffMap[s.id] = s.name })
    setPending((data ?? []).map((sh: any) => ({ ...sh, staffName: staffMap[sh.staff_id] ?? '' })))
  }

  async function addShift() {
    if (!selectedDate || !addStaff || !addStart || !addEnd) {
      toast.error('スタッフ・時間を選んでください'); return
    }
    setLoading(true)
    const { error } = await supabase.from('shifts').insert({
      staff_id: addStaff,
      date: selectedDate,
      start_time: addStart,
      end_time: addEnd,
      status: 'approved',
      location: addLocation,
    })
    if (error) { toast.error('追加失敗: ' + error.message); setLoading(false); return }
    toast.success('シフトを追加しました')
    setAddStaff(''); setAddStart(''); setAddEnd(''); setAddLocation('cafe')
    setLoading(false)
    loadShifts()
  }

  // 曜日ごとのデフォルト担当（前回登録した担当を覚えておく）
  function getDowDefault(dow: number): string {
    if (typeof window === 'undefined') return ''
    return localStorage.getItem(`felicity_kitchencar_dow_${dow}`) ?? ''
  }
  function saveDowDefault(dow: number, staffId: string) {
    if (typeof window === 'undefined' || !staffId) return
    localStorage.setItem(`felicity_kitchencar_dow_${dow}`, staffId)
  }

  // 表示月の水・木を初期行として生成
  function generateBulkRows(): BulkRow[] {
    const yy = viewMonth.getFullYear()
    const mm = viewMonth.getMonth()
    const last = new Date(yy, mm + 1, 0).getDate()
    const rows: BulkRow[] = []
    for (let day = 1; day <= last; day++) {
      const d = new Date(yy, mm, day)
      const dow = d.getDay()
      if (dow !== 3 && dow !== 4) continue // 水=3, 木=4
      const dateStr = `${yy}-${String(mm + 1).padStart(2,'0')}-${String(day).padStart(2,'0')}`
      rows.push({
        id: dateStr,
        date: dateStr,
        staffId: getDowDefault(dow),
        startTime: KITCHEN_CAR_DEFAULT_START,
        endTime: KITCHEN_CAR_DEFAULT_END,
        include: true,
      })
    }
    return rows
  }

  // パネルを開いた時 or 月を切り替えた時に行を再生成
  useEffect(() => {
    if (!showBulk) return
    setBulkRows(generateBulkRows())
  }, [showBulk, viewMonth])

  function updateBulkRow(id: string, patch: Partial<BulkRow>) {
    setBulkRows(rows => rows.map(r => r.id === id ? { ...r, ...patch } : r))
  }
  function removeBulkRow(id: string) {
    setBulkRows(rows => rows.filter(r => r.id !== id))
  }
  function addExtraBulkRow() {
    if (!extraDate) return
    if (bulkRows.some(r => r.date === extraDate)) {
      toast.error('その日付は既にリストにあります')
      return
    }
    const dow = new Date(extraDate + 'T12:00:00').getDay()
    const newRow: BulkRow = {
      id: `${extraDate}-${Date.now()}`,
      date: extraDate,
      staffId: getDowDefault(dow),
      startTime: KITCHEN_CAR_DEFAULT_START,
      endTime: KITCHEN_CAR_DEFAULT_END,
      include: true,
    }
    setBulkRows(rows => [...rows, newRow].sort((a, b) => a.date.localeCompare(b.date)))
    setExtraDate('')
  }

  async function submitBulkRows() {
    const checked = bulkRows.filter(r => r.include && r.staffId)
    if (checked.length === 0) {
      toast.error('チェック中で担当者が選ばれている行がありません')
      return
    }
    setBulkLoading(true)
    // 同日・同スタッフのキッチンカーシフトが既にあればスキップ
    const existing = new Set(
      shifts
        .filter(s => locationOf(s) === 'kitchen_car')
        .map(s => `${s.date}|${s.staff_id}`)
    )
    const toInsert = checked
      .filter(r => !existing.has(`${r.date}|${r.staffId}`))
      .map(r => ({
        staff_id: r.staffId,
        date: r.date,
        start_time: r.startTime,
        end_time: r.endTime,
        status: 'approved',
        location: 'kitchen_car',
      }))
    if (toInsert.length === 0) {
      toast.info('全行が既に登録済みでした')
      setBulkLoading(false); return
    }
    const { error } = await supabase.from('shifts').insert(toInsert)
    if (error) { toast.error('一括追加失敗: ' + error.message); setBulkLoading(false); return }
    // 曜日ごとのデフォルト担当を更新（最後にそのdowで使った人）
    for (const r of checked) {
      const dow = new Date(r.date + 'T12:00:00').getDay()
      saveDowDefault(dow, r.staffId)
    }
    const skipped = checked.length - toInsert.length
    toast.success(skipped > 0
      ? `${toInsert.length}件追加（${skipped}件は既存のためスキップ）`
      : `${toInsert.length}件のキッチンカーシフトを追加しました`)
    setBulkLoading(false)
    setShowBulk(false)
    loadShifts()
  }

  async function deleteShift(id: string) {
    if (!confirm('このシフトを削除しますか？')) return
    const { error } = await supabase.from('shifts').delete().eq('id', id)
    if (error) { toast.error('削除失敗'); return }
    toast.success('削除しました')
    loadShifts()
  }

  async function approveRequest(id: string, opts: { reload?: boolean } = {}) {
    const { reload = true } = opts
    // 承認対象のシフト情報を取得
    const target = pending.find(p => p.id === id)
    await supabase.from('shifts').update({ status: 'approved' }).eq('id', id)
    // 対応する募集枠を1件削除（template_id 優先、なければ時間一致でフォールバック）
    if (target) {
      let openings: { id: string }[] | null = null
      if (target.template_id) {
        const { data } = await supabase.from('shifts')
          .select('id')
          .eq('date', target.date)
          .eq('template_id', target.template_id)
          .is('staff_id', null)
          .eq('status', 'approved')
          .limit(1)
        openings = data
      }
      if (!openings || openings.length === 0) {
        const { data } = await supabase.from('shifts')
          .select('id')
          .eq('date', target.date)
          .eq('start_time', target.start_time)
          .eq('end_time', target.end_time)
          .is('staff_id', null)
          .eq('status', 'approved')
          .limit(1)
        openings = data
      }
      if (openings && openings.length > 0) {
        await supabase.from('shifts').delete().eq('id', openings[0].id)
      }
    }
    if (reload) { toast.success('承認しました'); loadPending(); loadShifts() }
  }

  async function rejectRequest(id: string) {
    await supabase.from('shifts').update({ status: 'rejected' }).eq('id', id)
    toast.success('却下しました')
    loadPending()
  }

  // AIにシフト申請プールを見てもらい、承認の助言を受け取る（フェーズ1）
  async function runAiSuggest() {
    if (pending.length === 0) { toast.error('承認待ちの申請がありません'); return }
    setAiLoading(true)
    setAiResult(null)
    try {
      const approvedShifts = shifts.filter(s => s.status === 'approved')
      const approved = approvedShifts.map(s => ({
        staffName: s.isOpen ? '募集中' : s.staffName,
        date: s.date, start_time: s.start_time, end_time: s.end_time, location: s.location,
      }))
      // 公平性＝労働時間の均等：各スタッフの当月承認済み累計時間を集計してAIに渡す
      const toMin = (t: string) => {
        const [h, mm] = (t || '').slice(0, 5).split(':').map(Number)
        return (h || 0) * 60 + (mm || 0)
      }
      const hoursByStaff: Record<string, { hours: number; count: number }> = {}
      approvedShifts.forEach(s => {
        if (!s.staff_id) return
        const mins = toMin(s.end_time) - toMin(s.start_time)
        if (mins <= 0) return
        const cur = hoursByStaff[s.staff_id] ?? { hours: 0, count: 0 }
        cur.hours += mins / 60
        cur.count += 1
        hoursByStaff[s.staff_id] = cur
      })
      const res = await fetch('/api/shifts/ai-suggest', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          month: `${y}-${String(m + 1).padStart(2, '0')}`,
          pending: pending.map(p => ({
            id: p.id, staffName: p.staffName, date: p.date,
            start_time: p.start_time, end_time: p.end_time, location: p.location,
          })),
          approved,
          staff: staffList.map(s => {
            const h = hoursByStaff[s.id]
            return {
              name: s.name, role: s.role,
              hours: h ? Math.round(h.hours * 10) / 10 : 0,
              shiftCount: h?.count ?? 0,
            }
          }),
        }),
      })
      const json = await res.json()
      if (!json.ok) { toast.error(json.error || 'AI提案に失敗しました'); return }
      setAiResult(json.result as AiResult)
      toast.success('AIの提案ができました 🤖')
    } catch (e) {
      toast.error('通信エラー: ' + (e as Error).message)
    } finally {
      setAiLoading(false)
    }
  }

  // AIが「承認おすすめ」とした申請をまとめて承認
  async function approveRecommended() {
    if (!aiResult) return
    const ids = aiResult.recommendations.filter(r => r.action === 'approve').map(r => r.id)
    const targets = pending.filter(p => ids.includes(p.id))
    if (targets.length === 0) { toast.error('おすすめの承認対象がありません'); return }
    for (const t of targets) {
      await approveRequest(t.id, { reload: false })
    }
    toast.success(`${targets.length}件をまとめて承認しました`)
    setAiResult(null)
    loadPending(); loadShifts()
  }

  const y = viewMonth.getFullYear()
  const m = viewMonth.getMonth()
  const firstDay = new Date(y, m, 1).getDay()
  const daysInMonth = new Date(y, m + 1, 0).getDate()
  const cells = [...Array(firstDay).fill(null), ...Array.from({length: daysInMonth}, (_,i) => i+1)]

  return (
    <main
      className={`felicity-shifts min-h-screen p-4 pb-24 mx-auto ${
        tab === 'calendar' && (viewMode === 'week' || viewMode === 'month')
          ? 'max-w-[1600px]'
          : 'max-w-lg'
      }`}
      style={{ backgroundColor: '#F5F0E8', paddingBottom: 'calc(env(safe-area-inset-bottom) + 96px)' }}
    >
      <div className="flex items-center gap-3 mb-4">
        <button onClick={() => router.push('/admin')} className="text-stone-400 text-lg">←</button>
        <h1 className="text-lg font-bold tracking-widest" style={{ color: 'var(--brand-ink)' }}>シフト管理</h1>
      </div>

      <div className="flex gap-2 mb-4">
        <button onClick={() => setTab('calendar')}
          className={`flex-1 py-2 rounded-xl text-sm font-medium ${tab==='calendar'?'bg-stone-800 text-white':'bg-white text-stone-500 shadow-sm'}`}>
          📅 カレンダー
        </button>
        <button onClick={() => setTab('requests')}
          className={`flex-1 py-2 rounded-xl text-sm font-medium relative ${tab==='requests'?'bg-stone-800 text-white':'bg-white text-stone-500 shadow-sm'}`}>
          📋 申請
          {pending.length > 0 && (
            <span className="absolute -top-1 -right-1 w-5 h-5 bg-red-500 text-white text-xs rounded-full flex items-center justify-center">
              {pending.length}
            </span>
          )}
        </button>
      </div>

      {tab === 'calendar' && (
        <>
          {/* ビュー切り替え: PC は 週間/月間、モバイルは リスト/月間 */}
          <div className="flex items-center justify-between gap-3 mb-3 flex-wrap">
            <div className="inline-flex items-center rounded-xl bg-stone-100 p-1">
              {isDesktop ? (
                <button
                  onClick={() => setViewMode('week')}
                  className={`px-3 py-1.5 rounded-lg text-sm font-medium transition-all ${viewMode === 'week' ? 'bg-white shadow-sm' : 'text-stone-500'}`}
                  style={viewMode === 'week' ? { color: 'var(--brand-accent)' } : undefined}
                >
                  週間
                </button>
              ) : (
                <button
                  onClick={() => setViewMode('list')}
                  className={`px-3 py-1.5 rounded-lg text-sm font-medium transition-all ${viewMode === 'list' ? 'bg-white shadow-sm' : 'text-stone-500'}`}
                  style={viewMode === 'list' ? { color: 'var(--brand-accent)' } : undefined}
                >
                  リスト
                </button>
              )}
              <button
                onClick={() => setViewMode('month')}
                className={`px-3 py-1.5 rounded-lg text-sm font-medium transition-all ${viewMode === 'month' ? 'bg-white shadow-sm' : 'text-stone-500'}`}
                style={viewMode === 'month' ? { color: 'var(--brand-accent)' } : undefined}
              >
                月間
              </button>
            </div>
            <div className="flex items-center gap-2 ml-auto">
              {viewMode === 'month' && (() => {
                // Mirror the 申請 tab: count every unaddressed hope, not just
                // the ones on the visible calendar month.
                const openCount = (pending as ShiftRow[]).filter((p) => p.status === 'pending').length
                const active = requestsPanelOpen
                return (
                  <button
                    onClick={() => setRequestsPanelOpen((v) => !v)}
                    className="px-3 py-2 rounded-xl text-sm font-semibold flex items-center gap-1"
                    style={active ? { backgroundColor: 'var(--brand-accent)', color: '#fff' } : { border: '2px solid var(--border-soft)', backgroundColor: '#fff', color: 'var(--brand-ink)' }}
                    aria-pressed={active}
                  >
                    申請状況
                    {openCount > 0 && (
                      <span className={`inline-flex items-center justify-center min-w-[20px] h-5 px-1 rounded-full text-xs ${active ? 'bg-white text-[color:var(--brand-accent)]' : 'text-white'}`} style={!active ? { backgroundColor: 'var(--brand-accent)' } : undefined}>
                        {openCount}
                      </span>
                    )}
                  </button>
                )
              })()}
              <button
                onClick={() => setHistoryOpen(true)}
                className="px-3 py-2 rounded-xl text-sm font-semibold border-2 border-stone-200 bg-white text-stone-700"
              >
                履歴
              </button>
              {(() => {
                const draftCount = (shifts as ShiftRow[]).filter((s) => s.is_draft).length
                return (
                  <button
                    onClick={() => setPublishOpen(true)}
                    disabled={draftCount === 0}
                    className="px-3 py-2 rounded-xl text-sm font-semibold border-2 border-stone-200 bg-white text-stone-700 disabled:opacity-50 flex items-center gap-1"
                  >
                    下書き
                    {draftCount > 0 && (
                      <span className="inline-flex items-center justify-center min-w-[20px] h-5 px-1 rounded-full text-white text-xs" style={{ backgroundColor: 'var(--brand-accent)' }}>
                        {draftCount}
                      </span>
                    )}
                  </button>
                )
              })()}
              <button
                onClick={() => setAiBulkOpen(true)}
                className="px-4 py-2 text-white rounded-xl text-sm font-semibold flex items-center gap-1"
                style={{ backgroundColor: 'var(--brand-accent)' }}
              >
                <span className="text-base leading-none">＋</span> シフトを追加
              </button>
            </div>
          </div>

          {viewMode === 'list' && (
            <MobileDayList
              shifts={shifts as ShiftRow[]}
              staffList={staffList}
              anchorDate={listAnchor}
              onChangeAnchor={setListAnchor}
              onEdit={(shift) => { setDialogInitial({ shift }); setDialogOpen(true) }}
              onAdd={() => setAiBulkOpen(true)}
            />
          )}

          {viewMode === 'week' && (
            <>
              <WeekView
                weekAnchor={weekAnchor}
                onChangeWeek={(d) => { setWeekAnchor(d); setViewMonth(new Date(d)) }}
                staffList={staffList}
                shifts={shifts as ShiftRow[]}
                templates={templates}
                holidays={holidays}
                specialBusinessDays={specialDays}
                onAddAt={(staffId, date) => { setDialogInitial({ staffId, date }); setDialogOpen(true) }}
                onEdit={(shift) => { setDialogInitial({ shift }); setDialogOpen(true) }}
                onClonePrevWeek={() => setCloneOpen(true)}
                selectedDate={selectedDate}
                onSelectDate={setSelectedDate}
              />
              {selectedDate && (
                <div className="mt-4">
                  <DayDetailPanel
                    date={selectedDate}
                    shifts={shifts as ShiftRow[]}
                    pending={pending as ShiftRow[]}
                    staffList={staffList}
                    rules={rules}
                    specialBusinessDays={specialDays}
                    attendance={attendance}
                    onOpenSettings={() => setSettingsOpen(true)}
                    onCandidatePicked={() => { loadShifts() }}
                  />
                </div>
              )}
              <div className="mt-4">
                <PayrollProjectionPanel weekAnchor={weekAnchor} staffList={staffList} shifts={shifts as ShiftRow[]} />
              </div>
            </>
          )}

          {viewMode === 'month' && <>
          {/* 月移動 + フィルタ + 色凡例 */}
          <div className="bg-white rounded-2xl shadow-sm p-3 mb-3 space-y-3">
            <div className="flex items-center gap-2 flex-wrap">
              <button
                onClick={() => setViewMonth(new Date(y, m - 1))}
                className="w-9 h-9 rounded-xl border border-stone-200 text-stone-600 hover:bg-stone-50"
                aria-label="前の月"
              >
                ←
              </button>
              <div className="px-3 h-9 rounded-xl border border-stone-200 flex items-center text-sm font-bold tabular-num" style={{ color: 'var(--brand-accent)' }}>
                {y}年{m + 1}月
              </div>
              <button
                onClick={() => setViewMonth(new Date(y, m + 1))}
                className="w-9 h-9 rounded-xl border border-stone-200 text-stone-600 hover:bg-stone-50"
                aria-label="次の月"
              >
                →
              </button>
              <button
                onClick={() => setViewMonth(new Date())}
                className="px-3 h-9 rounded-xl border border-stone-200 text-stone-700 text-sm hover:bg-stone-50"
              >
                今日
              </button>
              <div className="ml-auto flex items-center gap-x-3 gap-y-1 flex-wrap text-xs text-stone-600">
                <span className="inline-flex items-center gap-1.5">
                  <span className="inline-block w-3 h-3 rounded-sm border" style={{ backgroundColor: 'var(--job-barista-bg)', borderColor: 'var(--job-barista-fg)' }} />
                  バリスタ
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="inline-block w-3 h-3 rounded-sm border" style={{ backgroundColor: 'var(--job-kitchen-bg)', borderColor: 'var(--job-kitchen-fg)' }} />
                  キッチン
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="inline-block w-3 h-3 rounded-sm border" style={{ backgroundColor: 'var(--loc-kitchen-bg)', borderColor: 'var(--loc-kitchen-fg)' }} />
                  キッチンカー
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="inline-block w-3 h-3 rounded-sm border" style={{ backgroundColor: 'var(--loc-event-bg)', borderColor: 'var(--loc-event-fg)' }} />
                  イベント
                </span>
                <span className="text-[10px] text-stone-400">※キッチンカー・イベントは勤務地色で優先表示</span>
              </div>
            </div>
            <div className="flex items-center gap-3 flex-wrap text-sm">
              <label className="text-xs text-stone-500">勤務先</label>
              <select
                value={locationFilter}
                onChange={(e) => setLocationFilter(e.target.value as 'all' | ShiftLocation)}
                className="border border-stone-200 rounded-lg px-2 py-1 bg-white text-sm"
              >
                <option value="all">すべて</option>
                {SHIFT_LOCATION_OPTIONS.map((loc) => (
                  <option key={loc} value={loc}>{LOCATION_META[loc].label}</option>
                ))}
              </select>
              <label className="text-xs text-stone-500 ml-3">スタッフ</label>
              <select
                value={staffFilter}
                onChange={(e) => setStaffFilter(e.target.value)}
                className="border border-stone-200 rounded-lg px-2 py-1 bg-white text-sm max-w-[160px]"
              >
                <option value="all">全員</option>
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
          </div>

          <div className={requestsPanelOpen ? 'flex gap-3 items-start' : ''}>
            <div className="flex-1 min-w-0">
              <MonthView
                viewMonth={viewMonth}
                shifts={shifts as ShiftRow[]}
                staffList={staffList}
                rules={rules}
                templates={templates}
                specialBusinessDays={specialDays}
                holidays={holidays}
                locationFilter={locationFilter}
                staffFilter={staffFilter}
                selectedDate={selectedDate}
                highlightedRequest={selectedRequest}
                onSelectDate={(d) => {
                  setSelectedDate(d)
                  // Selecting a date clears any lingering request highlight.
                  if (d !== selectedRequest?.date) setSelectedRequest(null)
                }}
                onEditShift={(shift) => { setDialogInitial({ shift }); setDialogOpen(true) }}
                onAddAt={(date) => { setDialogInitial({ date }); setDialogOpen(true) }}
              />

              {selectedDate && (
                <div className="mt-4">
                  <DayDetailPanel
                    date={selectedDate}
                    shifts={shifts as ShiftRow[]}
                    pending={pending as ShiftRow[]}
                    staffList={staffList}
                    rules={rules}
                    specialBusinessDays={specialDays}
                    attendance={attendance}
                    onOpenSettings={() => setSettingsOpen(true)}
                    onCandidatePicked={() => { loadShifts() }}
                  />
                </div>
              )}
            </div>

            {requestsPanelOpen && (
              <RequestsPanel
                open={requestsPanelOpen}
                onClose={() => { setRequestsPanelOpen(false); setSelectedRequest(null) }}
                viewMonth={viewMonth}
                pending={pending as ShiftRow[]}
                shifts={shifts as ShiftRow[]}
                staffList={staffList}
                selectedDate={selectedDate}
                selectedRequestId={selectedRequest?.id ?? null}
                onSelectRequest={(req) => {
                  setSelectedRequest(req)
                  if (req) setSelectedDate(req.date)
                }}
                onCancelDateFilter={() => setSelectedDate(null)}
                onReflected={() => {
                  loadPending()
                  loadShifts()
                  setSelectedRequest(null)
                }}
              />
            )}
          </div>


          {/* キッチンカー一括登録（日ごとに担当・時間を変えられる） */}
          <div className="mt-4 bg-white rounded-2xl shadow-sm p-4">
            <button onClick={() => setShowBulk(v => !v)}
              className="w-full text-left flex items-center justify-between">
              <span className="text-sm font-medium text-stone-700">🚐 {y}年{m+1}月のキッチンカー一括登録</span>
              <span className="text-stone-400">{showBulk ? '−' : '＋'}</span>
            </button>
            {showBulk && (
              <div className="space-y-3 mt-3 border-t border-stone-100 pt-3">
                <p className="text-xs text-stone-400">
                  水・木をデフォルトで一覧に出してます。各日で担当・時間を変えたり、チェックを外して除外したり、＋で他の日（イベント等）を足したりできます。
                </p>

                {bulkRows.length === 0 ? (
                  <p className="text-xs text-stone-400 text-center py-4">この月には水・木がありません。下の「日を追加」で他の日を足せます。</p>
                ) : (
                  <div className="space-y-1.5">
                    {bulkRows.map(r => {
                      const d = new Date(r.date + 'T12:00:00')
                      const dowLabel = DAYS[d.getDay()]
                      return (
                        <div key={r.id} className={'rounded-xl p-2 transition-all ' + (r.include ? 'bg-amber-50 border border-amber-200' : 'bg-stone-100 opacity-50')}>
                          <div className="flex items-center gap-2 mb-1.5">
                            <input type="checkbox" checked={r.include}
                              onChange={e => updateBulkRow(r.id, { include: e.target.checked })}
                              className="w-4 h-4 accent-amber-500" />
                            <span className="text-xs font-medium text-stone-700 flex-1">
                              {d.getMonth()+1}/{d.getDate()}({dowLabel})
                            </span>
                            <button onClick={() => removeBulkRow(r.id)}
                              className="text-xs text-stone-400 hover:text-red-500 px-1">×</button>
                          </div>
                          <div className="flex gap-1 ml-6">
                            <select value={r.staffId} onChange={e => updateBulkRow(r.id, { staffId: e.target.value })}
                              className="flex-1 border border-stone-200 rounded-lg px-2 py-1 text-xs bg-white text-stone-800">
                              <option value="">担当未定</option>
                              {staffList.filter(s => s.role !== 'accountant').map(s => (
                                <option key={s.id} value={s.id}>{s.name.split(' ')[0]}</option>
                              ))}
                            </select>
                            <select value={r.startTime} onChange={e => updateBulkRow(r.id, { startTime: e.target.value })}
                              className="border border-stone-200 rounded-lg px-1 py-1 text-xs bg-white text-stone-800">
                              {TIME_OPTIONS.map(t => <option key={t} value={t}>{t}</option>)}
                            </select>
                            <span className="text-stone-400 self-center text-xs">〜</span>
                            <select value={r.endTime} onChange={e => updateBulkRow(r.id, { endTime: e.target.value })}
                              className="border border-stone-200 rounded-lg px-1 py-1 text-xs bg-white text-stone-800">
                              {TIME_OPTIONS.map(t => <option key={t} value={t}>{t}</option>)}
                            </select>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                )}

                {/* 水・木以外の日を追加（イベント等） */}
                <div className="flex gap-2 items-center pt-2 border-t border-stone-100">
                  <input type="date" value={extraDate}
                    onChange={e => setExtraDate(e.target.value)}
                    className="flex-1 border border-stone-200 rounded-lg px-2 py-1.5 text-xs bg-white text-stone-700" />
                  <button onClick={addExtraBulkRow} disabled={!extraDate}
                    className="px-3 py-1.5 bg-stone-200 text-stone-700 rounded-lg text-xs font-medium disabled:opacity-50">
                    ＋ 日を追加
                  </button>
                </div>

                <button onClick={submitBulkRows} disabled={bulkLoading}
                  className="w-full py-3 bg-amber-500 text-white rounded-xl text-sm font-medium disabled:opacity-50">
                  {bulkLoading
                    ? '追加中...'
                    : `チェック中の${bulkRows.filter(r => r.include && r.staffId).length}件を登録`}
                </button>
              </div>
            )}
          </div>
          </>}
        </>
      )}

      {/* 申請タブ */}
      {tab === 'requests' && (() => {
        const recMap: Record<string, AiRec> = {}
        aiResult?.recommendations.forEach(r => { recMap[r.id] = r })
        const recommendedCount = aiResult?.recommendations.filter(r => r.action === 'approve').length ?? 0
        const mk = `${y}-${String(m + 1).padStart(2, '0')}`
        const _t = new Date()
        const today = _t.getFullYear() + '-' + String(_t.getMonth() + 1).padStart(2, '0') + '-' + String(_t.getDate()).padStart(2, '0')
        const dStatus = deadlineStatusOf(mk, deadlineSettings, today)
        return (
        <div className="space-y-3">
          {/* 交代依頼（上部に目立たせる） */}
          <SwapRequestsPanel staffList={staffList} onChanged={() => { loadShifts() }} />

          {/* 申請受付の締切 */}
          <div className="bg-white rounded-2xl shadow-sm p-4">
            <p className="font-medium text-stone-800 text-sm">📅 {m + 1}月の申請受付締切</p>
            <p className="text-[11px] text-stone-400 mt-0.5">締切までスタッフの希望をプール → 締切後にまとめて承認</p>
            <div className="flex items-center gap-2 mt-3">
              <input type="date" value={deadlineDraft} onChange={e => setDeadlineDraft(e.target.value)}
                className="flex-1 border border-stone-200 rounded-xl px-3 py-2 text-sm" />
              <button onClick={saveDeadline} disabled={deadlineSaving}
                className="px-3 py-2 bg-stone-800 text-white rounded-xl text-sm font-medium disabled:opacity-50 whitespace-nowrap">
                {deadlineSaving ? '保存中…' : '設定'}
              </button>
            </div>
            {!dStatus.deadline ? (
              <p className="text-[11px] text-stone-400 mt-2">未設定（スタッフはいつでも申請できます）</p>
            ) : dStatus.locked ? (
              <div className="mt-2 flex items-center justify-between gap-2">
                <span className="text-xs text-stone-500">🔒 締切済み（新規申請をロック中）</span>
                <button onClick={toggleLateAllow} className="text-xs px-2.5 py-1.5 bg-amber-100 text-amber-700 rounded-lg font-medium whitespace-nowrap">遅れ申請を開放</button>
              </div>
            ) : dStatus.lateAllowed ? (
              <div className="mt-2 flex items-center justify-between gap-2">
                <span className="text-xs text-amber-600">🔓 遅れ申請を開放中</span>
                <button onClick={toggleLateAllow} className="text-xs px-2.5 py-1.5 bg-stone-100 text-stone-600 rounded-lg font-medium whitespace-nowrap">締める</button>
              </div>
            ) : (
              <p className="text-[11px] text-teal-600 mt-2">📥 受付中{(dStatus.daysLeft ?? 0) > 0 ? `（あと${dStatus.daysLeft}日）` : (dStatus.daysLeft === 0 ? '（本日締切）' : '')}</p>
            )}
          </div>

          {/* @1募集枠の生成 */}
          <div className="bg-white rounded-2xl shadow-sm p-4">
            <div className="flex items-center justify-between gap-2">
              <div>
                <p className="font-medium text-stone-800 text-sm">📋 {m + 1}月の@1募集枠</p>
                <p className="text-[11px] text-stone-400 mt-0.5">
                  現在 {shifts.filter((s: any) => s.isOpen).length} 枠が募集中。テンプレートから自動生成します。
                </p>
              </div>
              <button onClick={generateOpenings} disabled={openingsGenerating}
                className="px-3 py-2 bg-stone-800 text-white rounded-xl text-sm font-medium disabled:opacity-50 whitespace-nowrap">
                {openingsGenerating ? '生成中…' : '枠を生成'}
              </button>
            </div>
          </div>

          {/* AIシフト提案 */}
          {pending.length > 0 && (
            <div className="bg-white rounded-2xl shadow-sm p-4">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <p className="font-medium text-stone-800 text-sm">🤖 AIシフト提案</p>
                  <p className="text-[11px] text-stone-400 mt-0.5">申請プールを見て承認の助言をします（最終判断は桐島さん）</p>
                </div>
                <button onClick={runAiSuggest} disabled={aiLoading}
                  className="px-3 py-2 bg-stone-800 text-white rounded-xl text-sm font-medium disabled:opacity-50 whitespace-nowrap">
                  {aiLoading ? '考え中…' : 'AIに相談'}
                </button>
              </div>
              {aiResult && (
                <div className="mt-3 space-y-2">
                  {aiResult.summary && (
                    <p className="text-sm text-stone-700 bg-stone-50 rounded-xl px-3 py-2">{aiResult.summary}</p>
                  )}
                  {aiResult.warnings.length > 0 && (
                    <ul className="space-y-1">
                      {aiResult.warnings.map((w, i) => (
                        <li key={i} className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-1.5">⚠️ {w}</li>
                      ))}
                    </ul>
                  )}
                  {recommendedCount > 0 && (
                    <button onClick={approveRecommended}
                      className="w-full py-2.5 bg-teal-600 text-white rounded-xl text-sm font-medium">
                      ✓ おすすめの{recommendedCount}件をまとめて承認
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

          {pending.length === 0 ? (
            <div className="bg-white rounded-2xl p-8 text-center text-stone-400 shadow-sm">
              <p className="text-2xl mb-2">📋</p>
              <p className="text-sm">承認待ちの申請はありません</p>
            </div>
          ) : pending.map(s => {
            const loc = locationOf(s)
            const meta = LOCATION_META[loc]
            const rec = recMap[s.id]
            return (
            <div key={s.id} className={'bg-white rounded-2xl shadow-sm p-4 ' + (rec?.action === 'approve' ? 'ring-2 ring-teal-300' : '')}>
              <div className="flex items-center gap-2">
                <p className="font-medium text-stone-800">{s.staffName}</p>
                {loc !== 'cafe' && (
                  <span className={`text-[10px] px-1.5 py-0.5 rounded-full ${meta.badge}`}>{meta.emoji} {meta.label}</span>
                )}
                {rec && (
                  <span className={'text-[10px] px-1.5 py-0.5 rounded-full font-medium ' + (
                    rec.action === 'approve' ? 'bg-teal-100 text-teal-700' : 'bg-stone-100 text-stone-500'
                  )}>
                    {rec.action === 'approve' ? '🤖 承認おすすめ' : '🤖 保留'}
                  </span>
                )}
              </div>
              <p className="text-sm text-stone-500 mt-0.5">
                {new Date(s.date+'T12:00:00').toLocaleDateString('ja-JP',{month:'long',day:'numeric',weekday:'short'})}
                　{s.start_time?.slice(0,5)}〜{s.end_time?.slice(0,5)}
              </p>
              {rec?.reason && <p className="text-xs text-stone-400 mt-1">💬 {rec.reason}</p>}
              <div className="flex gap-2 mt-3">
                <button onClick={() => approveRequest(s.id)}
                  className="flex-1 py-2.5 bg-teal-600 text-white rounded-xl text-sm font-medium">✓ 承認</button>
                <button onClick={() => rejectRequest(s.id)}
                  className="flex-1 py-2.5 bg-red-50 text-red-500 rounded-xl text-sm font-medium">✕ 却下</button>
              </div>
            </div>
            )
          })}
        </div>
        )
      })()}

      <ShiftEditDialog
        open={dialogOpen}
        onClose={() => { setDialogOpen(false); setDialogInitial(null) }}
        onSaved={() => { loadShifts() }}
        staffList={staffList}
        initial={dialogInitial ?? undefined}
      />

      <RequiredHeadcountSettings
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        onChanged={() => loadRules()}
      />

      <AiBulkDialog
        open={aiBulkOpen}
        onClose={() => setAiBulkOpen(false)}
        onSaved={() => loadShifts()}
        staffList={staffList}
        existingShifts={shifts as ShiftRow[]}
        defaultDate={selectedDate ?? fmtDate(new Date())}
      />

      <PublishReviewDialog
        open={publishOpen}
        onClose={() => setPublishOpen(false)}
        onPublished={() => loadShifts()}
        staffList={staffList}
      />

      <CloneWeekDialog
        open={cloneOpen}
        onClose={() => setCloneOpen(false)}
        onDone={() => loadShifts()}
        targetWeekStart={weekAnchor}
        staffList={staffList}
      />

      <ChangeHistoryDialog
        open={historyOpen}
        onClose={() => setHistoryOpen(false)}
        onRestored={() => loadShifts()}
        staffList={staffList}
      />
    </main>
  )
}
