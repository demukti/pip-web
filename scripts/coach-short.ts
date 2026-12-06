// Writes live-state/short.mjs: what the coach's service knows about a short
// stack that the opening chart does not (live-state/solver.mjs,
// docs/ask-coach.md → "Short stacks").
//
//   pnpm coach-short
//
// Two tables, both from Pip's own solvers and the checked-in opening chart, so
// a clone can rebuild them (unlike `pnpm coach-chart`, which needs the source
// ranges):
//
//   RESHOVE      one raise in front and twenty-five big blinds or fewer: what
//                moving all in is worth over folding, for every pairing of
//                seats and heads-up (lib/askCoach/reshove). The raiser holds
//                the hands the opening chart plays from that seat at its
//                shortest steps; who calls is solved.
//   SHOVE_AT_15  the first-in shove chart's answer at fifteen big blinds, its
//                deepest stack: the service reads it as the step under the
//                opening chart's twenty, so the two charts are joined and not
//                switched between.
//
// Deterministic: the same input writes the same file, byte for byte.

import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { SeatId } from '@/config/positions'
import { houseRaise, raiserRange, reshoveRow } from '@/lib/askCoach/reshove'
import {
  MAX_STACK,
  type Range,
  SHOVE_SEATS,
  classIndex,
  nashFor,
  shoveEv,
} from '@/lib/drills/shoveRange'
import { HANDS, HEADS_UP, OPEN } from '../live-state/chart.mjs'

const OUT = fileURLToPath(new URL('../live-state/short.mjs', import.meta.url))

const hands = HANDS.split(' ')
const at = hands.map((hand) => classIndex(hand))

/** The stacks the reshove is solved at, in big blinds. */
const STEPS = [8, 10, 12, 14, 16, 18, 20, 22, 25] as const
type Row = { best: string; also: string; gap?: string }
const open = OPEN as Record<number, Record<string, Row>>
const headsUp = HEADS_UP as Record<string, Row>

/** The raiser's hands: the opening chart's shortest steps, or the heads-up chart. */
const openRange = (opener: SeatId, stack: number, two: boolean): Range =>
  raiserRange(two ? headsUp.open : open[stack >= 22.5 ? 25 : 20][opener], at)

const share = (text: string) =>
  hands.reduce(
    (sum, hand, i) =>
      sum +
      (text[i] >= '1' && text[i] <= '5'
        ? hand.length === 2
          ? 6
          : hand.endsWith('s')
            ? 4
            : 12
        : 0),
    0,
  ) / 1326

const ORDER: SeatId[] = ['utg', 'mp', 'co', 'btn', 'sb', 'bb']
const tally: string[] = []
const reshove: Record<string, Record<number, string>> = {}
const solve = (name: string, hero: SeatId, opener: SeatId, two: boolean) => {
  reshove[name] = {}
  const shares: string[] = []
  for (const stack of STEPS) {
    const spot = { hero, opener, stack, raiseTo: houseRaise(opener, two), headsUp: two }
    const text = reshoveRow(spot, openRange(opener, stack, two), at)
    reshove[name][stack] = text
    shares.push(`${stack}:${(100 * share(text)).toFixed(1)}`)
  }
  tally.push(`${name.padEnd(11)} reshoves % ${shares.join('  ')}`)
}
ORDER.forEach((opener, i) => {
  if (opener === 'bb') return
  for (const hero of ORDER.slice(i + 1)) solve(`${hero}_vs_${opener}`, hero, opener, false)
})
solve('heads_up', 'bb', 'sb', true)

const shoveAt15: Record<string, string> = {}
for (const seat of SHOVE_SEATS) {
  const spot = { seat, stack: MAX_STACK }
  const calling = nashFor(spot).call
  shoveAt15[seat] = at
    .map((klass) => {
      const value = shoveEv(klass, spot, calling)
      return Math.abs(value.ev) <= value.band ? '-' : value.ev > 0 ? 'S' : 'F'
    })
    .join('')
}

const file = `// Written by \`pnpm coach-short\` (scripts/coach-short.ts). Do not edit by hand.
//
// Short stacks, beside Pip's opening chart (./chart.mjs). Every row lists the
// 169 hands in that chart's order (HANDS there).
//
// RESHOVE_STEPS: the stacks RESHOVE is solved at, in big blinds.
// RESHOVE: one raise in front of you and nobody else in, as hero_vs_opener
// (and heads_up, the big blind against the small blind's raise): what moving
// all in is worth over folding, one character a hand at each step:
//   1 to 5  it beats folding, by the opening chart's sizes (SIZES in ./solver.mjs)
//   a to e  it loses to folding, by the same sizes
//   0       the same choice
// It prices the all-in against a fold and nothing else: a call is not in it.
//
// SHOVE_AT_15: first in at fifteen big blinds, by seat, from the shove chart the
// game teaches: S shove, F shoving loses to folding, - close.

export const RESHOVE_STEPS = [${STEPS.join(', ')}]

export const RESHOVE = {
${Object.entries(reshove)
  .map(
    ([name, rows]) =>
      `  ${name}: {\n${Object.entries(rows)
        .map(([stack, text]) => `    ${stack}: '${text}',`)
        .join('\n')}\n  },`,
  )
  .join('\n')}
}

export const SHOVE_AT_15 = {
${Object.entries(shoveAt15)
  .map(([seat, text]) => `  ${seat}: '${text}',`)
  .join('\n')}
}
`

writeFileSync(OUT, file)
// Through the formatter, so the file is the one \`pnpm format:check\` accepts.
execFileSync('biome', ['format', '--write', OUT], { stdio: 'ignore' })
console.log(tally.join('\n'))
console.log(`wrote ${OUT}`)
