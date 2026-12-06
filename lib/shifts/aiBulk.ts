import Anthropic from '@anthropic-ai/sdk'

// Haiku 5.5 for cost-efficient structured extraction.
const MODEL = 'claude-haiku-5-5'

const SYSTEM_PROMPT = `あなたはカフェ「Felicity」のシフト管理アシスタントです。
店長の自然文の指示から、追加したいシフトの対象スタッフ・日付・時間帯・勤務先を抽出して JSON で返します。

【受け取るもの】
- 本日の日付（YYYY-MM-DD, JST）
- 店舗で登録されているスタッフ一覧 (id + name)
- 店長の自然文の指示

【ルール】
- 日付は西暦の YYYY-MM-DD 形式で返す
- 「1月の毎週金曜日」のような表現は、本日の次回該当月を対象にする。過去の月なら翌年。
- 「元日を除く」「第3週だけ」「12月の30日と31日を除く」などの条件は dates から外し、excludedDates と excludeReasons に理由を入れる
- スタッフは入力一覧の id で staffCandidates に返す。同姓などで複数該当するときは全員を confidence: "low" で返す。一人に確信できるなら confidence: "high"
- 「吉田さん」「吉田」「よしださん」のような表記ゆれはスタッフ名のラストネーム/フルネームと照合する
- 時間帯が明記されていない場合は startTime, endTime を null
- 勤務先 (location) は cafe/kitchen_car/event のいずれか。「カフェ」「店内」「本店」=cafe、「キッチンカー」「キッチン」=kitchen_car、「イベント」「出店」=event。明記がなければ null
- 判断できない点や不明確な指示は warnings に追加

【出力形式】JSON オブジェクトのみを返す。前後の説明文・コードフェンスは一切不要。
{
  "staffCandidates": [{ "id": "<staff-id>", "name": "<staff-name>", "confidence": "high" | "low" }],
  "year": 2027,
  "month": 1,
  "dates": ["YYYY-MM-DD", ...],
  "excludedDates": ["YYYY-MM-DD", ...],
  "excludeReasons": { "YYYY-MM-DD": "除外した理由" },
  "startTime": "HH:MM" | null,
  "endTime": "HH:MM" | null,
  "location": "cafe" | "kitchen_car" | "event" | null,
  "warnings": ["補足したい注意点"]
}
`

export type AiBulkStaffInput = { id: string; name: string }

export type AiBulkInput = {
  today: string
  staff: AiBulkStaffInput[]
  instruction: string
}

export type AiBulkCandidate = { id: string; name: string; confidence: 'high' | 'low' }

export type AiBulkResult = {
  staffCandidates: AiBulkCandidate[]
  year: number | null
  month: number | null
  dates: string[]
  excludedDates: string[]
  excludeReasons: Record<string, string>
  startTime: string | null
  endTime: string | null
  location: 'cafe' | 'kitchen_car' | 'event' | null
  warnings: string[]
}

export async function aiParseBulkShiftInstruction(input: AiBulkInput): Promise<AiBulkResult | null> {
  const apiKey = process.env.ANTHROPIC_API_KEY
  if (!apiKey) return null

  const client = new Anthropic({ apiKey })
  const userPrompt = [
    `本日: ${input.today}`,
    '',
    'スタッフ一覧 (id | name):',
    ...input.staff.map((s) => `- ${s.id} | ${s.name}`),
    '',
    '指示:',
    input.instruction,
  ].join('\n')

  try {
    const res = await client.messages.create({
      model: MODEL,
      max_tokens: 2048,
      system: [{ type: 'text', text: SYSTEM_PROMPT, cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: userPrompt }],
    })
    const text = res.content
      .filter((b) => b.type === 'text')
      .map((b) => (b as { text: string }).text)
      .join('')
    const match = text.match(/\{[\s\S]*\}/)
    if (!match) return null
    const parsed = JSON.parse(match[0]) as Partial<AiBulkResult>

    const validIds = new Set(input.staff.map((s) => s.id))
    const staffCandidates = (parsed.staffCandidates ?? [])
      .filter((c) => c && c.id && validIds.has(c.id))
      .map((c) => ({
        id: c.id as string,
        name: input.staff.find((s) => s.id === c.id)?.name ?? (c.name ?? ''),
        confidence: c.confidence === 'high' ? 'high' as const : 'low' as const,
      }))

    const sanitizeDate = (s: unknown): string | null => {
      if (typeof s !== 'string') return null
      return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null
    }
    const dates = Array.isArray(parsed.dates)
      ? Array.from(new Set(parsed.dates.map(sanitizeDate).filter((d): d is string => !!d))).sort()
      : []
    const excludedDates = Array.isArray(parsed.excludedDates)
      ? Array.from(new Set(parsed.excludedDates.map(sanitizeDate).filter((d): d is string => !!d))).sort()
      : []
    const excludeReasons: Record<string, string> = {}
    if (parsed.excludeReasons && typeof parsed.excludeReasons === 'object') {
      for (const [k, v] of Object.entries(parsed.excludeReasons)) {
        if (sanitizeDate(k) && typeof v === 'string') excludeReasons[k] = v
      }
    }

    const sanitizeTime = (t: unknown): string | null => {
      if (typeof t !== 'string') return null
      return /^\d{2}:\d{2}$/.test(t) ? t : null
    }
    const locationValid = (l: unknown): 'cafe' | 'kitchen_car' | 'event' | null => {
      if (l === 'cafe' || l === 'kitchen_car' || l === 'event') return l
      return null
    }

    return {
      staffCandidates,
      year: typeof parsed.year === 'number' ? parsed.year : null,
      month: typeof parsed.month === 'number' ? parsed.month : null,
      dates,
      excludedDates,
      excludeReasons,
      startTime: sanitizeTime(parsed.startTime),
      endTime: sanitizeTime(parsed.endTime),
      location: locationValid(parsed.location),
      warnings: Array.isArray(parsed.warnings) ? parsed.warnings.filter((w): w is string => typeof w === 'string') : [],
    }
  } catch (e) {
    console.error('aiParseBulkShiftInstruction failed', e)
    return null
  }
}
