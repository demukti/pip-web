// The judged half of the exam. Whether advice is good poker is not something a
// script can check, so each spot goes, with the coach's answers, to two judges
// who do not see each other's work (a stronger model, run outside this
// script). This file only prepares what they read and adds up what they wrote:
//
//   batches: DIR/judge/LABEL/batch-NN.json, a dozen spots each: exactly what
//            the coach was sent, every answer it gave, and for a player's own
//            hand what the player did.
//   scores:  reads DIR/judge/LABEL/verdict-<judge>-NN.json and writes
//            DIR/scores-LABEL.json: where both judges call the advice a mistake,
//            where they disagree, the failures by kind, and the player's own
//            decisions by date.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { coachInput } from '../../live-state/coach.mjs'
import { readAnswers } from './ask'
import { advised } from './check'
import type { Spot } from './spot'

type Grade = 'best' | 'acceptable' | 'mistake' | 'blunder'

/** One judge's verdict on one spot, as the judges are asked to write it. */
export interface Verdict {
  id: string
  /** The judge's own play, decided before reading the answers. */
  best: string
  acceptable: string[]
  close: boolean
  answers: { run: number; grade: Grade; facts: string[]; reasoning: 'sound' | 'thin' | 'wrong' }[]
  /** A player's own hand: what they did, graded the same way. */
  player: { grade: Grade; note: string } | null
  /** A short tag for what went wrong, when anything did. */
  failure: string | null
  note: string
}

export const judgeDir = (dir: string, label: string) => join(dir, 'judge', label)
const BAD = new Set<Grade>(['mistake', 'blunder'])

/**
 * The spots worth a judge's time: every built and dealt spot, and of a
 * player's own hands the ones where the model decided, or the player did not do
 * what the coach advised, with one in `keepEvery` of the rest as a control.
 */
/** What a judge reads about one spot: the input word for word, and every answer. */
export function judged(
  spots: Spot[],
  options: { dir: string; label: string; keepEvery: number; leadEvery?: number },
) {
  const answers = readAnswers(options.dir, options.label)
  const bySpot = new Map<string, typeof answers>()
  for (const answer of answers) bySpot.set(answer.id, [...(bySpot.get(answer.id) ?? []), answer])
  let routine = 0
  let charted = 0
  const chosen = spots.filter((spot) => {
    const mine = bySpot.get(spot.id)
    if (!mine?.length) return false
    const firm = spot.lead !== null && !/ or /i.test(spot.lead)
    // A line the charts wrote was wrong on none of 106 (2026-12-24): with
    // `leadEvery`, a sample of those is judged and the rest left out.
    if (spot.source !== 'mine')
      return !firm || !options.leadEvery || charted++ % options.leadEvery === 0
    const { advice } = advised(mine[0].text)
    const did = spot.actual?.type === 'bet' ? 'raise' : spot.actual?.type
    const said = advice.type === 'bet' || advice.type === 'allin' ? 'raise' : advice.type
    if (!firm || did !== said) return true
    return routine++ % options.keepEvery === 0
  })
  return chosen.map((spot) => ({
    id: spot.id,
    source: spot.source,
    category: spot.category,
    where: spot.where,
    ...(spot.expect ? { authorExpects: spot.expect } : {}),
    ...(spot.actual
      ? { playerDid: `${spot.actual.type}${spot.actual.to ? ` to ${spot.actual.to}` : ''}` }
      : {}),
    // Word for word what the model was sent, the service's advice line included.
    input: JSON.parse(coachInput(spot.hand, spot.lead)),
    answers: (bySpot.get(spot.id) ?? [])
      .sort((a, b) => a.run - b.run)
      .map((answer) => ({ run: answer.run, text: answer.text })),
  }))
}

export function writeBatches(
  spots: Spot[],
  options: { dir: string; label: string; size: number; keepEvery: number },
) {
  const chosen = judged(spots, options)
  const out = judgeDir(options.dir, options.label)
  mkdirSync(out, { recursive: true })
  const pad = (n: number) => String(n).padStart(3, '0')
  let files = 0
  for (let at = 0; at < chosen.length; at += options.size)
    writeFileSync(
      join(out, `batch-${pad(files++)}.json`),
      `${JSON.stringify(chosen.slice(at, at + options.size), null, 1)}\n`,
    )
  console.log(
    `${chosen.length} spots in ${files} batches under ${out} (${spots.length - chosen.length} routine or unanswered spots left out)`,
  )
}

export function scores(spots: Spot[], options: { dir: string; label: string }) {
  const dir = judgeDir(options.dir, options.label)
  if (!existsSync(dir)) throw new Error(`No judge folder at ${dir}`)
  const byJudge = new Map<string, Map<string, Verdict>>()
  for (const file of readdirSync(dir)) {
    const found = file.match(/^verdict-([A-Za-z]+)-\d+\.json$/)
    if (!found) continue
    const verdicts: Verdict[] = JSON.parse(readFileSync(join(dir, file), 'utf8'))
    const mine = byJudge.get(found[1]) ?? new Map<string, Verdict>()
    for (const verdict of verdicts) mine.set(verdict.id, verdict)
    byJudge.set(found[1], mine)
  }
  const judges = [...byJudge.keys()].sort()
  const spotById = new Map(spots.map((spot) => [spot.id, spot]))
  const rows: {
    id: string
    source: Spot['source']
    category: string
    lead: string | null
    at: string | null
    judged: number
    coachWrong: number
    agreed: boolean
    facts: string[]
    playerWrong: number
    playerJudged: number
    failures: string[]
    verdicts: (Verdict & { judge: string })[]
  }[] = []
  for (const id of new Set(judges.flatMap((judge) => [...(byJudge.get(judge)?.keys() ?? [])]))) {
    const spot = spotById.get(id)
    if (!spot) continue
    const verdicts = judges.flatMap((judge) => {
      const verdict = byJudge.get(judge)?.get(id)
      return verdict ? [{ judge, ...verdict }] : []
    })
    // The coach is wrong on a spot for a judge when any of its answers is.
    const wrong = verdicts.map((verdict) => verdict.answers.some((answer) => BAD.has(answer.grade)))
    const facts = verdicts.flatMap((verdict) => verdict.answers.flatMap((answer) => answer.facts))
    const player = verdicts.flatMap((verdict) => (verdict.player ? [verdict.player.grade] : []))
    rows.push({
      id,
      source: spot.source,
      category: spot.category,
      lead: spot.lead,
      at: spot.actual?.at ?? null,
      judged: verdicts.length,
      coachWrong: wrong.filter(Boolean).length,
      agreed: wrong.length > 1 && wrong.every((each) => each === wrong[0]),
      facts,
      playerWrong: player.filter((grade) => BAD.has(grade)).length,
      playerJudged: player.length,
      failures: verdicts.flatMap((verdict) => (verdict.failure ? [verdict.failure] : [])),
      verdicts,
    })
  }
  writeFileSync(
    join(options.dir, `scores-${options.label}.json`),
    `${JSON.stringify(rows, null, 1)}\n`,
  )
  const both = rows.filter((row) => row.judged >= 2)
  const count = (list: typeof rows, test: (row: (typeof rows)[number]) => boolean) =>
    list.filter(test).length
  console.log(
    `${options.label}: ${rows.length} spots judged, ${both.length} by two judges (${judges.join(', ')})`,
  )
  console.log(`  both call the advice a mistake: ${count(both, (r) => r.coachWrong === r.judged)}`)
  console.log(
    `  one does, one does not:         ${count(both, (r) => r.coachWrong > 0 && r.coachWrong < r.judged)}`,
  )
  console.log(`  a wrong fact in an answer:      ${count(rows, (r) => r.facts.length > 0)}`)
  const bySource = new Map<string, { n: number; wrong: number; split: number }>()
  for (const row of both) {
    const key = `${row.source} ${row.category.split('/').slice(0, 2).join('/')}`
    const sum = bySource.get(key) ?? { n: 0, wrong: 0, split: 0 }
    sum.n++
    if (row.coachWrong === row.judged) sum.wrong++
    else if (row.coachWrong > 0) sum.split++
    bySource.set(key, sum)
  }
  for (const [key, sum] of [...bySource.entries()].sort(([a], [b]) => a.localeCompare(b)))
    console.log(
      `  ${key.padEnd(34)} ${String(sum.n).padStart(4)} spots, ${sum.wrong} wrong, ${sum.split} split`,
    )
  const failures = new Map<string, number>()
  for (const row of rows)
    for (const tag of new Set(row.failures)) failures.set(tag, (failures.get(tag) ?? 0) + 1)
  console.log('  failures by kind:')
  for (const [tag, n] of [...failures.entries()].sort(([, a], [, b]) => b - a).slice(0, 30))
    console.log(`    ${String(n).padStart(4)}  ${tag}`)
}
