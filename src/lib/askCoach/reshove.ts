// Moving all in over one raise, priced: the reshove the coach's short-stack
// table is built from (scripts/coach-short.ts writes live-state/short.mjs).
//
// **The question.** One player has raised, nobody else is in, and you hold
// twenty-five big blinds or fewer. Is moving all in worth more than folding?
// The same arithmetic as a first-in shove (lib/drills/shoveRange), with one
// more player: the raiser, who holds a known range (the hands the opening chart
// raises from that seat) and calls with the part of it that has the price.
//
//     EV(reshove) = Σ over the players behind you, in turn order:
//                     P(it reaches them and they call)
//                       × (your equity against their calling hands × the pot
//                          − the chips you add)
//                 + P(nobody behind calls)
//                     × ( P(the raiser calls) × (equity × the pot − the chips you add)
//                       + P(the raiser folds) × everything already in the pot )
//
// **Who calls** is the equilibrium of that game, by the fictitious play
// `solveNash` uses: your reshoving range against the raiser's and the callers'
// best replies. The simplifications are the shove chart's own (everybody
// covers you; once somebody calls, the rest fold; the players are independent),
// and one more: the raiser's range is the chart's for the nearest depth it has.
//
// **What the answer may be used for** is narrower than it looks, and the
// service holds to it (live-state/solver.mjs). A reshove that beats folding
// proves folding is wrong; it does not prove a call is worse. A reshove that
// loses to folding rules out the reshove and says nothing about a call.

import type { SeatId } from '@/config/positions'
import {
  CLASS_COUNT,
  type Equities,
  type Range,
  UNSEEN_COMBOS,
  chart,
  equityVs,
  posted,
} from '@/lib/drills/shoveRange'

const ORDER: readonly SeatId[] = ['utg', 'mp', 'co', 'btn', 'sb', 'bb']

/** One raise in front of the hero, as the table is solved. */
export interface ReshoveSpot {
  /** The hero's seat, somewhere after the raiser's. */
  hero: SeatId
  opener: SeatId
  /** The hero's stack before the blinds, in big blinds. Everybody covers it. */
  stack: number
  /** What the raise was to, in big blinds. */
  raiseTo: number
  /** Two players only: nobody but the raiser has chips in. */
  headsUp?: boolean
}

/** The seats still to act after the hero: they can wake up with a hand. */
export function behindHero(spot: ReshoveSpot): SeatId[] {
  if (spot.headsUp) return []
  return ORDER.slice(ORDER.indexOf(spot.hero) + 1)
}

/** What a seat has in the pot when the reshove goes in. */
function committed(spot: ReshoveSpot, seat: SeatId): number {
  if (seat === spot.opener) return spot.raiseTo
  return posted(seat)
}

/** Chips in the pot that belong to none of `mine`: the blinds and the raise. */
function dead(spot: ReshoveSpot, mine: readonly SeatId[]): number {
  const seats: SeatId[] = spot.headsUp ? ['sb', 'bb'] : ['sb', 'bb', spot.opener]
  return [...new Set(seats)]
    .filter((seat) => !mine.includes(seat))
    .reduce((sum, seat) => sum + committed(spot, seat), 0)
}

/** The ranges of one solved spot. */
export interface ReshoveRanges {
  /** How often the hero reshoves each hand. */
  shove: Range
  /** How often the raiser holds each hand and calls: never more than `open`. */
  openerCalls: Range
  /** One calling range per player behind the hero, in turn order. */
  behind: Range[]
}

/** The reshove, priced against these callers. In big blinds, measured against folding. */
export function reshoveEv(
  h: number,
  spot: ReshoveSpot,
  open: Range,
  ranges: Pick<ReshoveRanges, 'openerCalls' | 'behind'>,
  eq: Equities = chart(),
): { ev: number; band: number } {
  const risk = spot.stack - posted(spot.hero)
  let reach = 1
  let ev = 0
  let band = 0
  behindHero(spot).forEach((seat, i) => {
    const vs = equityVs(h, ranges.behind[i], eq)
    const q = vs.weight / UNSEEN_COMBOS
    const pot = 2 * spot.stack + dead(spot, [spot.hero, seat])
    ev += reach * q * (vs.equity * pot - risk)
    band += reach * q * pot * vs.band
    reach *= 1 - q
  })
  const held = equityVs(h, open, eq).weight
  const vs = equityVs(h, ranges.openerCalls, eq)
  const q = held === 0 ? 0 : vs.weight / held
  const pot = 2 * spot.stack + dead(spot, [spot.hero, spot.opener])
  ev += reach * (q * (vs.equity * pot - risk) + (1 - q) * dead(spot, [spot.hero]))
  band += reach * q * pot * vs.band
  return { ev, band }
}

/** What calling the reshove is worth to a seat, for each hand, against the reshoving range. */
function callValues(seat: SeatId, spot: ReshoveSpot, shove: Range, eq: Equities): Float64Array {
  const pot = 2 * spot.stack + dead(spot, [spot.hero, seat])
  const risk = spot.stack - committed(spot, seat)
  const out = new Float64Array(CLASS_COUNT)
  for (let c = 0; c < CLASS_COUNT; c++) {
    const vs = equityVs(c, shove, eq)
    out[c] = vs.weight === 0 ? -risk : vs.equity * pot - risk
  }
  return out
}

const SNAP = 0.02

/**
 * The equilibrium of one spot by fictitious play: each side answers the
 * others' average so far with its best reply. `open` is the raiser's range,
 * which is given and not solved: only which part of it calls is.
 */
export function solveReshove(
  spot: ReshoveSpot,
  open: Range,
  eq: Equities = chart(),
  rounds = 600,
): ReshoveRanges {
  const seats = behindHero(spot)
  const best = (values: Float64Array, cap?: Range): Range => {
    const out = new Float64Array(CLASS_COUNT)
    for (let i = 0; i < CLASS_COUNT; i++) out[i] = values[i] > 0 ? (cap ? cap[i] : 1) : 0
    return out
  }
  const shove: Range = new Float64Array(CLASS_COUNT).fill(1)
  const openerCalls = best(callValues(spot.opener, spot, shove, eq), open)
  const behind = seats.map((seat) => best(callValues(seat, spot, shove, eq)))
  for (let t = 1; t <= rounds; t++) {
    const step = 2 / (t + 2)
    const values = new Float64Array(CLASS_COUNT)
    for (let h = 0; h < CLASS_COUNT; h++)
      values[h] = reshoveEv(h, spot, open, { openerCalls, behind }, eq).ev
    const bestShove = best(values)
    for (let i = 0; i < CLASS_COUNT; i++) shove[i] += (bestShove[i] - shove[i]) * step
    const bestOpener = best(callValues(spot.opener, spot, shove, eq), open)
    for (let i = 0; i < CLASS_COUNT; i++) openerCalls[i] += (bestOpener[i] - openerCalls[i]) * step
    seats.forEach((seat, k) => {
      const reply = best(callValues(seat, spot, shove, eq))
      for (let i = 0; i < CLASS_COUNT; i++) behind[k][i] += (reply[i] - behind[k][i]) * step
    })
  }
  const snap = (range: Range, cap?: Range) =>
    range.map((v, i) => {
      const top = cap ? cap[i] : 1
      return v < SNAP ? 0 : v > top - SNAP ? top : v
    }) as Range
  return {
    shove: snap(shove),
    openerCalls: snap(openerCalls, open),
    behind: behind.map((range) => snap(range)),
  }
}

/** Two plays this close are the same choice, and the sizes above it (scripts/coach-chart.ts). */
const CLOSE = 0.05
const SIZES = [CLOSE, 0.175, 0.375, 0.75, 1.75] as const

/**
 * The hands a raiser can hold, from a row of the opening chart: everything it
 * plays that is not a limp, a hand the chart is unsure of counted half. Hands
 * it shoves are kept in: somebody who raised small may well hold them, and
 * leaving them out would flatter every reshove. `classes` maps the chart's
 * hand order to this module's. A heads-up row has no `gap`: its second play
 * marks the unsure hands.
 */
export function raiserRange(
  row: { best: string; also: string; gap?: string },
  classes: readonly number[],
): Range {
  const range = new Float64Array(CLASS_COUNT)
  const raises = (play: string) => play === 'R' || play === 'S'
  classes.forEach((klass, i) => {
    const unsure = row.gap ? row.gap[i] === '0' : row.also[i] !== '-'
    range[klass] = raises(row.best[i])
      ? unsure
        ? 0.5
        : 1
      : unsure && raises(row.also[i])
        ? 0.5
        : 0
  })
  return range
}

/**
 * One solved spot as the table stores it, one character a hand in the chart's
 * order: 1 to 5 when the reshove beats folding (the opening chart's sizes), a
 * to e when it loses by as much, 0 when the two are the same choice or inside
 * the equity chart's own sampling margin.
 */
export function reshoveRow(spot: ReshoveSpot, open: Range, classes: readonly number[]): string {
  const ranges = solveReshove(spot, open)
  return classes
    .map((klass) => {
      const { ev, band } = reshoveEv(klass, spot, open, ranges)
      const at = SIZES.findIndex((edge) => Math.abs(ev) < edge)
      const size = at < 0 ? SIZES.length : at
      if (size === 0 || Math.abs(ev) <= band) return '0'
      return ev > 0 ? String(size) : 'abcde'[size - 1]
    })
    .join('')
}

/** The house raise the table is solved against: the smallest, which leaves the least to win. */
export const houseRaise = (opener: SeatId, headsUp: boolean) =>
  opener === 'sb' && !headsUp ? 2.5 : 2
