// The coach's exam: a few hundred hands put to the coach, so a change to its
// rules, its charts or its model is judged on the whole range of decisions a
// player meets and not on the seven hands of `coach-spots`.
//
//   pnpm coach-exam spots --out DIR [--history FILE] [--sim 300] [--seed 1]
//                         [--keep-sim OLD/spots.jsonl]
//       Builds the exam: spots made by hand for each kind of decision, spots
//       dealt by the real game, and (with --history) every decision in a
//       player's exported hands. Writes DIR/spots.jsonl. No model call. The
//       game's own deal is not seeded: to compare with an earlier run, pass its
//       spots as --keep-sim and the same dealt hands are kept, their
//       descriptions brought up to date.
//   pnpm coach-exam ask --out DIR --label NAME [--runs 3] [--style standard]
//                       [--model ID] [--source sim] [--ids FILE] [--cap 20]
//       Asks the coach about every spot, `runs` times, through `streamCoach`
//       itself (billable: ANTHROPIC_API_KEY). Writes DIR/answers-NAME.jsonl and
//       adds what it spent to DIR/ledger.json; stops at --cap dollars. Run it
//       again to carry on where it stopped.
//   pnpm coach-exam check --out DIR --label NAME
//       What can be checked without a judge: a legal action, the charts
//       followed, the same advice each time, the length kept, no field names.
//       Writes DIR/checks-NAME.json and prints the counts.
//   pnpm coach-exam calibrate --out DIR [--runs 12] [--seed 5] [--played]
//       No model, no cost: deals hands and sets the equity the coach is sent
//       beside the hero's real share against the cards the opponents hold.
//       With --played the hero is instead made to call every priced call and
//       the hand is played out: what calling won or lost, in big blinds.
//   pnpm coach-exam batches --out DIR --label NAME [--size 12] [--keep 8]
//       Whether the advice is good poker is a judge's question. This writes
//       what two judges read, a dozen spots a file, under DIR/judge/NAME.
//   pnpm coach-exam scores --out DIR --label NAME
//       Adds up the verdicts the judges wrote there. Writes DIR/scores-NAME.json.
//   pnpm coach-exam followups --out DIR --label NAME --from FIRST [--style teach]
//       What the coach says when the player replies: the sheet's quick
//       questions, "Are you sure?", a wish to play it another way, and the
//       review's "I called 18 here. Was that a mistake?", each put after the
//       first answer of the run FIRST (billable). Writes DIR/followups-NAME.jsonl.
//   pnpm coach-exam judge --out DIR --label NAME [--kind followups] [--sync]
//                         [--judges x,y] [--lead-every 4] [--limit 60]
//       The judges on the API (a stronger model than the coach, billable): one
//       hand a request, as a batch at half price, or at once with --sync.
//       `judge-collect` writes a finished batch's verdicts where `scores` reads
//       them (run it again until it says all are in); `followup-scores` adds up
//       the replies' verdicts; `agree --a a,b --b x,y` sets two sets of judges
//       on the same hands beside each other.
//
// The exam's files hold a player's own hands, so DIR belongs outside the
// repository's tracked files (`private/exam`).

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  agreement,
  collectJudges,
  firstItems,
  followUpItems,
  followUpScores,
  JUDGE_MODEL,
  submitJudges,
  syncJudges,
} from './coachExam/apiJudge'
import { ask } from './coachExam/ask'
import { builtSpots } from './coachExam/built'
import { calibrate, played } from './coachExam/calibrate'
import { check } from './coachExam/check'
import { followUps } from './coachExam/followup'
import { historySpots } from './coachExam/history'
import { scores, writeBatches } from './coachExam/judge'
import { refresh } from './coachExam/refresh'
import { dealSpots } from './coachExam/sim'
import { type Spot, spread } from './coachExam/spot'

// Tables that between them reach every seat count, stack depth and format the
// coach is asked at: three to six seats, heads-up, deep stacks, a cash table.
const SIM_VENUES = [
  'garage',
  'pub',
  'cardroom',
  'casino',
  'mainevent',
  'duel',
  'deepstack-2000',
  'ring-small',
  'headsup',
  'fast',
]

const args = process.argv.slice(2)
const flag = (name: string) => {
  const at = args.indexOf(`--${name}`)
  return at >= 0 ? (args[at + 1] ?? '') : null
}
const number = (name: string, fallback: number) => {
  const value = flag(name)
  return value === null ? fallback : Number(value)
}

const readSpots = (dir: string): Spot[] =>
  readFileSync(join(dir, 'spots.jsonl'), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))

function tally(spots: Spot[]) {
  const counts = new Map<string, number>()
  for (const spot of spots) counts.set(spot.category, (counts.get(spot.category) ?? 0) + 1)
  return [...counts.entries()].sort(([a], [b]) => a.localeCompare(b))
}

async function main() {
  const [command] = args
  const out = flag('out')
  const commands = [
    'spots',
    'ask',
    'check',
    'batches',
    'scores',
    'calibrate',
    'followups',
    'judge',
    'judge-collect',
    'followup-scores',
    'agree',
  ]
  if (!out || !commands.includes(command)) {
    console.log(
      `Usage: pnpm coach-exam ${commands.join('|')} --out DIR …  (see the top of this file)`,
    )
    process.exit(1)
  }
  mkdirSync(out, { recursive: true })

  if (command === 'calibrate') {
    const forceCalls = args.includes('--played')
    const pool = await dealSpots(
      SIM_VENUES,
      number('runs', 12),
      60,
      number('seed', 5),
      (line) => console.log(`  ${line}`),
      !forceCalls,
      forceCalls,
    )
    if (forceCalls) played(pool, out)
    else calibrate(pool, out)
    return
  }

  if (command === 'spots') {
    const seed = number('seed', 1)
    const built = builtSpots()
    console.log(`Built by hand: ${built.length}`)
    // The game's deal is not seeded, so a second run deals other hands. To set
    // a change beside an earlier run, keep that run's dealt hands and bring
    // their descriptions up to date (`refresh`).
    const kept = flag('keep-sim')
    let sim: Spot[]
    if (kept) {
      sim = readFileSync(kept, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Spot)
        .filter((spot) => spot.source === 'sim')
        .map(refresh)
      console.log(`Dealt by the game: ${sim.length} kept from ${kept}`)
    } else {
      const pool = await dealSpots(SIM_VENUES, number('runs', 6), 60, seed, (line) =>
        console.log(`  ${line}`),
      )
      sim = spread(pool, number('sim', 300))
      console.log(`Dealt by the game: ${sim.length} kept of ${pool.length}`)
    }
    const history = flag('history')
    const mine = history ? historySpots(readFileSync(history, 'utf8'), seed) : []
    if (history) console.log(`From the export: ${mine.length} decisions`)
    const spots = [...built, ...sim, ...mine]
    writeFileSync(join(out, 'spots.jsonl'), `${spots.map((s) => JSON.stringify(s)).join('\n')}\n`)
    for (const [category, count] of tally(spots))
      console.log(`${String(count).padStart(5)}  ${category}`)
    console.log(`${spots.length} spots written to ${join(out, 'spots.jsonl')}`)
    return
  }

  const label = flag('label')
  if (!label) throw new Error('--label NAME is needed: it names this run of answers')
  const source = flag('source')
  // --ids FILE: a JSON array of spot ids, to ask again only the spots a change
  // was meant to fix and a control beside them.
  const idsFile = flag('ids')
  const ids = idsFile ? new Set<string>(JSON.parse(readFileSync(idsFile, 'utf8'))) : null
  const spots = readSpots(out).filter(
    (spot) => (!source || spot.source === source) && (!ids || ids.has(spot.id)),
  )

  if (command === 'ask') {
    await ask(spots, {
      dir: out,
      label,
      runs: number('runs', 3),
      style: flag('style') ?? 'standard',
      model: flag('model'),
      capUsd: number('cap', 20),
      parallel: number('parallel', 4),
      effort: flag('effort'),
    })
    return
  }
  if (command === 'followups') {
    const from = flag('from')
    if (!from) throw new Error('--from NAME is needed: the first answers the follow-ups reply to')
    await followUps(spots, {
      dir: out,
      label,
      from,
      style: flag('style') ?? 'standard',
      model: flag('model'),
      capUsd: number('cap', 20),
      parallel: number('parallel', 4),
      kinds: flag('kinds')?.split(',') ?? null,
    })
    return
  }
  if (command === 'judge' || command === 'judge-collect') {
    const kind = flag('kind') === 'followups' ? 'followups' : 'first'
    if (command === 'judge-collect') {
      const all = await collectJudges({ dir: out, label, kind })
      console.log(all ? 'All verdicts are in.' : 'Not all in yet: run judge-collect again.')
      return
    }
    const every = flag('lead-every')
    const items = (
      kind === 'followups'
        ? followUpItems(spots, out, label)
        : firstItems(spots, {
            dir: out,
            label,
            keepEvery: number('keep', 8),
            ...(every ? { leadEvery: Number(every) } : {}),
          })
    ).slice(0, number('limit', Number.POSITIVE_INFINITY))
    const options = {
      dir: out,
      label,
      kind,
      judges: (flag('judges') ?? 'x,y').split(','),
      model: flag('model') ?? JUDGE_MODEL,
      effort: flag('effort') ?? 'high',
      capUsd: number('cap', 20),
    } as const
    console.log(`${items.length} spots for judges ${options.judges.join(', ')} (${options.model})`)
    if (args.includes('--sync'))
      await syncJudges(items, { ...options, parallel: number('parallel', 4) })
    else await submitJudges(items, options)
    return
  }
  if (command === 'followup-scores') {
    followUpScores(spots, { dir: out, label })
    return
  }
  if (command === 'agree') {
    agreement({
      dir: out,
      label,
      a: (flag('a') ?? 'a,b').split(','),
      b: (flag('b') ?? 'x,y').split(','),
    })
    return
  }
  if (command === 'check') check(spots, { dir: out, label, style: flag('style') ?? 'standard' })
  else if (command === 'batches')
    writeBatches(spots, { dir: out, label, size: number('size', 12), keepEvery: number('keep', 8) })
  else scores(spots, { dir: out, label })
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
