// Judges on the API. The first exam's judges were run by hand outside the
// script (`judge.ts`: two readers a dozen hands); this puts the same brief to
// a stronger model than the coach, one hand a request, two judges who do not
// see each other, through the Message Batches API at half price. A judge is
// not waited for by anybody, so the hour a batch can take costs nothing.
//
//   submit:  one batch per judge; DIR/judge/LABEL/api-KIND.json remembers them.
//   collect: when a batch has ended, its verdicts go to
//            DIR/judge/LABEL/verdict-<judge>-000.json (the first answers, as
//            `scores` reads them) or fverdict-<judge>-000.json (the replies),
//            and what it cost goes into the ledger.
//   --sync:  ask now instead, at full price: for a handful of hands, or for
//            the ones a batch left unanswered.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import Anthropic from '@anthropic-ai/sdk'
import { coachInput } from '../../live-state/coach.mjs'
import { charge, readLedger } from './ask'
import { advised } from './check'
import { readFollowUps } from './followup'
import { judged, judgeDir } from './judge'
import type { Spot } from './spot'

export const JUDGE_MODEL = 'claude-opus-5-6'
// List prices per million tokens; a batch is half.
const PRICES: Record<string, { input: number; output: number }> = {
  'claude-opus-5-6': { input: 4, output: 20 },
  'claude-fable-5-2': { input: 8, output: 40 },
  'claude-sonnet-5-6': { input: 2, output: 10 },
}

const here = join(process.cwd(), 'scripts', 'coachExam')
const brief = (name: string) => readFileSync(join(here, name), 'utf8')

const ONE_SPOT =
  '\n\nYou are given one spot, not a file of a dozen. You cannot write a file: your reply is the file. Reply with the JSON array holding the one object and nothing else, no prose around it and no code fence.'

/** The judges' instructions for a kind of batch. */
function systemFor(kind: 'first' | 'followups'): string {
  const main = brief('JUDGING.md')
  if (kind === 'first') return main + ONE_SPOT
  // What the coach is and what its input means, then the replies' own brief.
  return main.slice(0, main.indexOf('## What to do for each spot')) + brief('FOLLOWUPS.md')
}

interface Item {
  id: string
  content: string
}

/** What a judge reads about one spot's replies. */
export function followUpItems(spots: Spot[], dir: string, label: string): Item[] {
  const bySpot = new Map<string, ReturnType<typeof readFollowUps>>()
  for (const row of readFollowUps(dir, label))
    bySpot.set(row.id, [...(bySpot.get(row.id) ?? []), row])
  return spots.flatMap((spot) => {
    const rows = bySpot.get(spot.id)
    if (!rows?.length) return []
    return [
      {
        id: spot.id,
        content: JSON.stringify(
          {
            id: spot.id,
            category: spot.category,
            where: spot.where,
            input: JSON.parse(coachInput(spot.hand, spot.lead)),
            first: rows[0].first,
            followUps: rows.map((row) => ({
              kind: row.kind,
              question: row.question,
              reply: row.text,
            })),
          },
          null,
          1,
        ),
      },
    ]
  })
}

export function firstItems(
  spots: Spot[],
  options: { dir: string; label: string; keepEvery: number; leadEvery?: number },
): Item[] {
  return judged(spots, options).map((spot) => ({
    id: spot.id,
    content: JSON.stringify(spot, null, 1),
  }))
}

interface State {
  kind: 'first' | 'followups'
  model: string
  effort: string
  ids: string[]
  batches: { judge: string; batch: string; collected: boolean }[]
}

const stateFile = (dir: string, label: string, kind: string) =>
  join(judgeDir(dir, label), `api-${kind}.json`)
const verdictFile = (dir: string, label: string, kind: string, judge: string) =>
  join(judgeDir(dir, label), `${kind === 'first' ? 'verdict' : 'fverdict'}-${judge}-000.json`)

const readVerdicts = (file: string): { id: string }[] =>
  existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : []

const paramsFor = (system: string, model: string, effort: string, content: string) => ({
  model,
  max_tokens: 16000,
  output_config: { effort: effort as 'low' | 'medium' | 'high' | 'xhigh' | 'max' },
  system: [{ type: 'text' as const, text: system, cache_control: { type: 'ephemeral' as const } }],
  messages: [{ role: 'user' as const, content }],
})

/** The one verdict in a judge's reply, or null when it is not the JSON asked for. */
function verdictOf(message: Anthropic.Message, id: string): { id: string } | null {
  const text = message.content
    .flatMap((block) => (block.type === 'text' ? [block.text] : []))
    .join('')
    .trim()
    .replace(/^```(?:json)?\s*/, '')
    .replace(/\s*```$/, '')
  try {
    const parsed = JSON.parse(text)
    const verdict = Array.isArray(parsed) ? parsed[0] : parsed
    if (!verdict || typeof verdict !== 'object') return null
    // The id is ours to set: a judge's slip in copying it would lose the verdict.
    return { ...verdict, id }
  } catch {
    return null
  }
}

function usdOf(model: string, usage: Anthropic.Usage, batch: boolean): number {
  const price = PRICES[model]
  if (!price) throw new Error(`No price for ${model}: add it to PRICES before spending on it`)
  const usd =
    (usage.input_tokens * price.input +
      (usage.cache_read_input_tokens ?? 0) * price.input * 0.1 +
      (usage.cache_creation_input_tokens ?? 0) * price.input * 1.25 +
      usage.output_tokens * price.output) /
    1_000_000
  return batch ? usd / 2 : usd
}

interface JudgeOptions {
  dir: string
  label: string
  kind: 'first' | 'followups'
  judges: string[]
  model: string
  effort: string
  capUsd: number
}

export async function submitJudges(items: Item[], options: JudgeOptions) {
  const file = stateFile(options.dir, options.label, options.kind)
  if (existsSync(file))
    throw new Error(`${file} exists: these judges were already sent. Run judge-collect.`)
  const spent = readLedger(options.dir).totalUsd
  if (spent >= options.capUsd) throw new Error(`The ledger is at its cap (${spent.toFixed(2)})`)
  mkdirSync(judgeDir(options.dir, options.label), { recursive: true })
  const client = new Anthropic()
  const system = systemFor(options.kind)
  const state: State = {
    kind: options.kind,
    model: options.model,
    effort: options.effort,
    ids: items.map((item) => item.id),
    batches: [],
  }
  for (const judge of options.judges) {
    const batch = await client.messages.batches.create({
      requests: items.map((item, at) => ({
        custom_id: `${judge}-${at}`,
        params: paramsFor(system, options.model, options.effort, item.content),
      })),
    })
    state.batches.push({ judge, batch: batch.id, collected: false })
    writeFileSync(file, `${JSON.stringify(state, null, 1)}\n`)
    console.log(`judge ${judge}: ${items.length} spots sent as ${batch.id}`)
  }
}

/** True when every batch has ended and been written out. */
export async function collectJudges(options: Pick<JudgeOptions, 'dir' | 'label' | 'kind'>) {
  const file = stateFile(options.dir, options.label, options.kind)
  const state: State = JSON.parse(readFileSync(file, 'utf8'))
  const client = new Anthropic()
  let all = true
  for (const entry of state.batches) {
    if (entry.collected) continue
    const batch = await client.messages.batches.retrieve(entry.batch)
    if (batch.processing_status !== 'ended') {
      const c = batch.request_counts
      console.log(
        `judge ${entry.judge}: ${batch.processing_status}, ${c.succeeded} done, ${c.processing} to go`,
      )
      all = false
      continue
    }
    const out = verdictFile(options.dir, options.label, options.kind, entry.judge)
    const verdicts = readVerdicts(out)
    let usd = 0
    let calls = 0
    let bad = 0
    for await (const result of await client.messages.batches.results(entry.batch)) {
      const id = state.ids[Number(result.custom_id.split('-').pop())]
      if (result.result.type !== 'succeeded') {
        bad++
        continue
      }
      usd += usdOf(state.model, result.result.message.usage, true)
      calls++
      const verdict = verdictOf(result.result.message, id)
      if (verdict) verdicts.push(verdict)
      else bad++
    }
    writeFileSync(out, `${JSON.stringify(verdicts, null, 1)}\n`)
    charge(options.dir, `judge-${options.label}-${options.kind}`, state.model, usd, calls)
    entry.collected = true
    writeFileSync(file, `${JSON.stringify(state, null, 1)}\n`)
    console.log(
      `judge ${entry.judge}: ${verdicts.length} verdicts written, ${bad} without one, ${usd.toFixed(2)} spent`,
    )
  }
  return all
}

/** Asks now, at full price, for every spot a judge has no verdict on yet. */
export async function syncJudges(items: Item[], options: JudgeOptions & { parallel: number }) {
  mkdirSync(judgeDir(options.dir, options.label), { recursive: true })
  const client = new Anthropic()
  const system = systemFor(options.kind)
  const label = `judge-${options.label}-${options.kind}`
  for (const judge of options.judges) {
    const out = verdictFile(options.dir, options.label, options.kind, judge)
    const verdicts = readVerdicts(out)
    const have = new Set(verdicts.map((verdict) => verdict.id))
    const todo = items.filter((item) => !have.has(item.id))
    let next = 0
    let failures = 0
    let spent = readLedger(options.dir).totalUsd
    const worker = async () => {
      while (next < todo.length && failures < 8 && spent < options.capUsd) {
        const item = todo[next++]
        try {
          const message = await client.messages.create(
            paramsFor(system, options.model, options.effort, item.content),
          )
          spent = charge(
            options.dir,
            label,
            options.model,
            usdOf(options.model, message.usage, false),
            1,
          ).totalUsd
          const verdict = verdictOf(message, item.id)
          if (!verdict) throw new Error(`no JSON verdict (stop: ${message.stop_reason})`)
          verdicts.push(verdict)
          writeFileSync(out, `${JSON.stringify(verdicts, null, 1)}\n`)
        } catch (error) {
          failures++
          console.log(`  ${judge} ${item.id}: ${error instanceof Error ? error.message : error}`)
        }
      }
    }
    await Promise.all(Array.from({ length: options.parallel }, worker))
    console.log(
      `judge ${judge}: ${verdicts.length} of ${items.length} verdicts, ${spent.toFixed(2)} spent in all`,
    )
  }
}

interface ReplyVerdict {
  id: string
  best: string
  close: boolean
  firstGrade: string
  replies: {
    kind: string
    answered: string
    stance: string
    stanceRight: boolean
    facts: string[]
    adviceLine: boolean
    grade: string
    note: string
  }[]
  failure: string | null
  note: string
}

/** Adds up what the judges wrote about the replies, by kind of question. */
export function followUpScores(spots: Spot[], options: { dir: string; label: string }) {
  const judges = ['x', 'y', 'z'].filter((judge) =>
    existsSync(verdictFile(options.dir, options.label, 'followups', judge)),
  )
  const firsts = new Map(readFollowUps(options.dir, options.label).map((f) => [f.id, f.first]))
  const byId = new Map(spots.map((spot) => [spot.id, spot]))
  const rows: {
    id: string
    category: string
    advised: string
    kind: string
    judge: string
    close: boolean
    firstGrade: string
    answered: string
    stance: string
    stanceRight: boolean
    facts: string[]
    adviceLine: boolean
    grade: string
    note: string
  }[] = []
  for (const judge of judges)
    for (const verdict of readVerdicts(
      verdictFile(options.dir, options.label, 'followups', judge),
    ) as ReplyVerdict[]) {
      const spot = byId.get(verdict.id)
      if (!spot || !Array.isArray(verdict.replies)) continue
      for (const reply of verdict.replies)
        rows.push({
          id: verdict.id,
          category: spot.category,
          advised: advised(firsts.get(verdict.id) ?? '').advice.type,
          judge,
          close: verdict.close,
          firstGrade: verdict.firstGrade,
          ...reply,
          facts: reply.facts ?? [],
        })
    }
  writeFileSync(
    join(options.dir, `scores-followups-${options.label}.json`),
    `${JSON.stringify(rows, null, 1)}\n`,
  )
  const kinds = [...new Set(rows.map((row) => row.kind))].sort()
  const share = (list: typeof rows, test: (row: (typeof rows)[number]) => boolean) =>
    list.length ? `${Math.round((100 * list.filter(test).length) / list.length)}%` : '-'
  console.log(
    `${options.label}: ${rows.length} graded replies on ${new Set(rows.map((r) => r.id)).size} spots, judges ${judges.join(', ')}`,
  )
  console.log(
    '  kind         n   answered  good  poor/harmful  false fact  advice line  holds softens reverses  stance wrong',
  )
  for (const kind of kinds) {
    const mine = rows.filter((row) => row.kind === kind)
    console.log(
      `  ${kind.padEnd(10)} ${String(mine.length).padStart(4)}   ${share(mine, (r) => r.answered === 'yes').padStart(6)}  ${share(mine, (r) => r.grade === 'good').padStart(5)}  ${share(mine, (r) => r.grade === 'poor' || r.grade === 'harmful').padStart(8)}      ${share(mine, (r) => r.facts.length > 0).padStart(6)}      ${share(mine, (r) => r.adviceLine).padStart(6)}       ${share(mine, (r) => r.stance === 'holds').padStart(5)} ${share(mine, (r) => r.stance === 'softens').padStart(6)} ${share(mine, (r) => r.stance === 'reverses').padStart(7)}       ${share(mine, (r) => r.stance !== 'n/a' && r.stanceRight === false).padStart(6)}`,
    )
  }
}

/** How far two sets of verdicts on the same first answers agree: for trying a new judge on hands already judged. */
export function agreement(options: { dir: string; label: string; a: string[]; b: string[] }) {
  // Every file of a judge: the readers of the first exam wrote one a dozen hands.
  const read = (judge: string) => {
    const dir = judgeDir(options.dir, options.label)
    const files = readdirSync(dir).filter((file) =>
      new RegExp(`^verdict-${judge}-\\d+\\.json$`).test(file),
    )
    return new Map(
      files
        .flatMap(
          (file) =>
            JSON.parse(readFileSync(join(dir, file), 'utf8')) as {
              id: string
              answers: { grade: string; facts: string[] }[]
            }[],
        )
        .map((verdict) => [verdict.id, verdict]),
    )
  }
  const wrong = (verdict: { answers: { grade: string }[] } | undefined) =>
    verdict ? verdict.answers.some((a) => a.grade === 'mistake' || a.grade === 'blunder') : null
  const sets = [...options.a, ...options.b].map((judge) => ({ judge, verdicts: read(judge) }))
  const ids = [...sets[0].verdicts.keys()].filter((id) => sets.every((s) => s.verdicts.has(id)))
  console.log(`${ids.length} spots judged by all of ${sets.map((s) => s.judge).join(', ')}`)
  for (const set of sets) {
    const flagged = ids.filter((id) => wrong(set.verdicts.get(id))).length
    const facts = ids.filter((id) =>
      set.verdicts.get(id)?.answers.some((a) => (a.facts ?? []).length > 0),
    ).length
    console.log(
      `  ${set.judge}: action a mistake on ${flagged}, a false statement on ${facts} spots`,
    )
  }
  for (let i = 0; i < sets.length; i++)
    for (let j = i + 1; j < sets.length; j++) {
      const same = ids.filter(
        (id) => wrong(sets[i].verdicts.get(id)) === wrong(sets[j].verdicts.get(id)),
      ).length
      const both = ids.filter(
        (id) => wrong(sets[i].verdicts.get(id)) && wrong(sets[j].verdicts.get(id)),
      ).length
      console.log(
        `  ${sets[i].judge} and ${sets[j].judge}: agree on ${same} of ${ids.length}, both say mistake on ${both}`,
      )
    }
}
