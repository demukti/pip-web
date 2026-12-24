// Puts every spot to the coach through `streamCoach` itself: the Worker's own
// rules, charts, advice line and model call, with nothing around them. Each
// answer is a line in DIR/answers-LABEL.jsonl; a run that stops (the cap, a
// failure, Ctrl-C) carries on from there the next time.
//
// Every call's token counts go into DIR/ledger.json, priced by the table below,
// and no new call starts once the ledger reaches the cap. The prices are list
// prices per million tokens; a cache read is counted at a tenth of the input
// price and a cache write at 1.25 times, so the ledger errs high, never low.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { COACH_MODEL, streamCoach } from '../../live-state/coach.mjs'
import type { Spot } from './spot'

const PRICES: Record<string, { input: number; output: number }> = {
  'claude-sonnet-5-5': { input: 2, output: 10 },
  'claude-sonnet-5-6': { input: 2, output: 10 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5 },
  'claude-opus-5-5': { input: 4, output: 20 },
  'claude-opus-5-6': { input: 4, output: 20 },
}

export interface Answer {
  id: string
  run: number
  style: string
  model: string
  text: string
  /** The service wrote the advice line itself, from the charts. */
  lead: boolean
  ms: number
  firstTextMs: number | null
  inputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  outputTokens: number
  stop: string | null
}

interface Ledger {
  totalUsd: number
  runs: Record<string, { model: string; calls: number; usd: number; updated: string }>
}

export const answersFile = (dir: string, label: string) => join(dir, `answers-${label}.jsonl`)

export function readAnswers(dir: string, label: string): Answer[] {
  const file = answersFile(dir, label)
  if (!existsSync(file)) return []
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))
}

function readLedger(dir: string): Ledger {
  const file = join(dir, 'ledger.json')
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { totalUsd: 0, runs: {} }
}

const costOf = (model: string, answer: Answer) => {
  const price = PRICES[model]
  if (!price) throw new Error(`No price for ${model}: add it to PRICES before spending on it`)
  return (
    (answer.inputTokens * price.input +
      answer.cacheReadTokens * price.input * 0.1 +
      answer.cacheWriteTokens * price.input * 1.25 +
      answer.outputTokens * price.output) /
    1_000_000
  )
}

async function one(spot: Spot, run: number, style: string, model: string): Promise<Answer> {
  const { body, finished } = streamCoach(
    { ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY, COACH_MODEL: model },
    spot.hand,
    { style, notes: '' },
  )
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let rest = ''
  let text = ''
  let failed: string | null = null
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    rest += decoder.decode(value, { stream: true })
    const lines = rest.split('\n')
    rest = lines.pop() ?? ''
    for (const line of lines) {
      if (!line) continue
      const event = JSON.parse(line)
      if (event.type === 'text') text += event.text
      if (event.type === 'error') failed = event.code
    }
  }
  const outcome = await finished
  if (failed || outcome.outputTokens === null) throw new Error(failed ?? 'no answer')
  return {
    id: spot.id,
    run,
    style,
    model,
    text,
    lead: outcome.lead,
    ms: outcome.totalMs,
    firstTextMs: outcome.firstTextMs,
    inputTokens: outcome.inputTokens ?? 0,
    cacheReadTokens: outcome.cacheReadTokens ?? 0,
    cacheWriteTokens: outcome.cacheWriteTokens ?? 0,
    outputTokens: outcome.outputTokens,
    stop: outcome.stop,
  }
}

export async function ask(
  spots: Spot[],
  options: {
    dir: string
    label: string
    runs: number
    style: string
    model: string | null
    capUsd: number
    parallel: number
  },
) {
  if (!process.env.ANTHROPIC_API_KEY) throw new Error('ANTHROPIC_API_KEY is not set')
  const model = options.model ?? COACH_MODEL
  const done = new Set(readAnswers(options.dir, options.label).map((a) => `${a.id}#${a.run}`))
  const todo: { spot: Spot; run: number }[] = []
  // Asked again only where the answer can differ: a line the charts wrote is the
  // same every time, and a player's own hands are many.
  const runsFor = (spot: Spot) =>
    spot.source === 'mine' || (spot.lead !== null && !/ or /i.test(spot.lead)) ? 1 : options.runs
  for (let run = 0; run < options.runs; run++)
    for (const spot of spots)
      if (run < runsFor(spot) && !done.has(`${spot.id}#${run}`)) todo.push({ spot, run })
  const ledger = readLedger(options.dir)
  ledger.runs[options.label] ??= { model, calls: 0, usd: 0, updated: '' }
  const mine = ledger.runs[options.label]
  console.log(
    `${options.label}: ${todo.length} to ask (${done.size} already answered), ${model}, ${options.style}. Spent so far: ${ledger.totalUsd.toFixed(2)} of a ${options.capUsd} cap.`,
  )
  let next = 0
  let failures = 0
  let capped = false
  const save = () => {
    mine.updated = new Date().toISOString()
    writeFileSync(join(options.dir, 'ledger.json'), `${JSON.stringify(ledger, null, 2)}\n`)
  }
  const worker = async () => {
    while (next < todo.length) {
      if (ledger.totalUsd >= options.capUsd) {
        capped = true
        return
      }
      if (failures >= 12) return
      const { spot, run } = todo[next++]
      try {
        const answer = await one(spot, run, options.style, model)
        const usd = costOf(model, answer)
        ledger.totalUsd += usd
        mine.usd += usd
        mine.calls++
        appendFileSync(answersFile(options.dir, options.label), `${JSON.stringify(answer)}\n`)
        if (mine.calls % 25 === 0) {
          save()
          console.log(`  ${mine.calls} answered, ${ledger.totalUsd.toFixed(2)} spent in all`)
        }
      } catch (error) {
        failures++
        console.log(`  ${spot.id} run ${run}: ${error instanceof Error ? error.message : error}`)
        await new Promise((resolve) => setTimeout(resolve, 2000 * failures))
      }
    }
  }
  await Promise.all(Array.from({ length: options.parallel }, worker))
  save()
  console.log(
    `${options.label}: this label has ${mine.calls} answers for ${mine.usd.toFixed(2)}; ${ledger.totalUsd.toFixed(2)} spent in all.` +
      (capped ? ' Stopped at the cap.' : '') +
      (failures >= 12 ? ' Stopped after 12 failures.' : '') +
      (failures && failures < 12 ? ` ${failures} failed: run again to retry them.` : ''),
  )
}
