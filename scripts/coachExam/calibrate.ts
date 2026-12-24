// Is the equity the coach is sent the right number to set against the price?
//
// The coach's rule is "hero.equity against hero.potOdds decides calls". The
// estimate reads the chips an opponent has put in, not who they are or what
// their line says, and the exam's judges kept finding calls made on it against
// a re-raise, an all-in or a check-raise. Whether the judges or the number are
// right about these opponents is measurable: in a hand the game deals, the
// opponents' cards are known. This sets the estimate beside the hero's real
// share against those cards, by the kind of decision, over a few thousand
// dealt decisions. No model is asked; it costs nothing.
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Spot } from './spot'

interface Row {
  id: string
  where: string
  group: string
  estimate: number
  truth: number
  price: number | null
  /** The postflop betting read on whoever made the last bet or raise, if any. */
  bettor: string | null
  street: string
  /** What the hero faces after the flop: a bet, a raise or a check-raise. */
  faced: string | null
  /** The call ends the betting: nobody acts behind, and the hero or every opponent is all in. */
  closes: boolean
  /** The hero acts last after the flop. */
  last: boolean
  opponents: number
}

const BETTING = [
  'Keeps betting after the flop',
  'Mixes betting and checking',
  'Mostly checks and calls',
]

function rowOf(spot: Spot): Row | null {
  const hero = spot.hand.hero
  if (!hero || hero.equity === null || spot.truth === undefined) return null
  const aggressor = spot.hand.line.lastAggressor
  const reads = spot.hand.players.find((p) => p.playerId === aggressor?.playerId)?.reads ?? []
  const bettor = BETTING.find((label) => reads.some((read) => read.startsWith(label))) ?? null
  return {
    id: spot.id,
    where: spot.where,
    // The street and what the hero faces; the seat and depth are left out.
    group: spot.category.split('/').slice(0, 2).join('/'),
    estimate: hero.equity,
    truth: spot.truth,
    price: (hero.toCall ?? 0) > 0 ? hero.potOdds : null,
    bettor,
    street: spot.hand.street,
    faced: spot.hand.line.hero?.facing?.type ?? null,
    closes:
      spot.hand.line.hero?.behind === 0 &&
      ((hero.toCall ?? 0) >= hero.stack ||
        spot.hand.players.every((p) => p.playerId === hero.playerId || p.status !== 'active')),
    last: spot.hand.line.hero?.actsLast ?? false,
    opponents: spot.hand.line.liveOpponents,
  }
}

const mean = (values: number[]) => values.reduce((sum, v) => sum + v, 0) / (values.length || 1)
const pct = (value: number) => `${(100 * value).toFixed(0).padStart(3)}%`
const signed = (value: number) => `${value >= 0 ? '+' : ''}${(100 * value).toFixed(0)}`.padStart(4)

function table(title: string, rows: Row[], keyOf: (row: Row) => string | null, least: number) {
  const groups = new Map<string, Row[]>()
  for (const row of rows) {
    const key = keyOf(row)
    if (key !== null) groups.set(key, [...(groups.get(key) ?? []), row])
  }
  console.log(`\n${title}`)
  console.log(
    `${'decision'.padEnd(40)}    n  estimate  truth  gap | the rule says call:    n  truth-price  loses`,
  )
  for (const [key, list] of [...groups].sort(([a], [b]) => a.localeCompare(b))) {
    if (list.length < least) continue
    // Where the coach's rule would call: the estimate at or over the price.
    const called = list.filter((row) => row.price !== null && row.estimate >= row.price)
    const margin = called.map((row) => row.truth - (row.price ?? 0))
    console.log(
      `${key.padEnd(40)} ${String(list.length).padStart(4)}  ${pct(mean(list.map((r) => r.estimate)))}     ${pct(mean(list.map((r) => r.truth)))}  ${signed(mean(list.map((r) => r.estimate - r.truth)))} |` +
        (called.length
          ? `                   ${String(called.length).padStart(4)}  ${signed(mean(margin))}         ${pct(margin.filter((m) => m < 0).length / called.length)}`
          : ''),
    )
  }
}

export function calibrate(spots: Spot[], dir: string) {
  const rows = spots.flatMap((spot) => rowOf(spot) ?? [])
  writeFileSync(
    join(dir, 'calibration.jsonl'),
    `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`,
  )
  console.log(
    `${rows.length} decisions with an estimate and the real cards. "gap" is the estimate minus the truth, in points; "truth-price" is how far the real share sits over the price where the estimate said call; "loses" is how often it sat under.`,
  )
  table('By decision', rows, (row) => row.group, 15)
  table(
    'Facing a bet or raise after the flop, by how the bettor is read',
    rows,
    (row) =>
      row.price !== null && !row.group.startsWith('pre/')
        ? `${row.group.split('/')[1]}: ${row.bettor ?? 'no read yet'}`
        : null,
    15,
  )
  table('By table', rows, (row) => (row.price !== null ? row.where : null), 15)
}

/**
 * What a call was really worth, in big blinds, where the hero was made to call
 * whatever it held and the hand was played out (`dealSpots` with `forceCalls`):
 * by the kind of call and by how far the estimate was over the price. Folding
 * is 0, so a row under 0 is a call that loses chips however the showdown share
 * looks: a hand that is ahead often enough and still cannot be played.
 */
export function played(spots: Spot[], dir: string) {
  const rows = spots.flatMap((spot) => {
    const hero = spot.hand.hero
    if (!hero || spot.played === undefined || hero.equity === null || hero.potOdds === null)
      return []
    const faced = spot.hand.line.hero?.facing?.type ?? null
    return [
      {
        id: spot.id,
        where: spot.where,
        group: spot.category.split('/').slice(0, 2).join('/'),
        margin: Math.round((hero.equity - hero.potOdds) * 100),
        played: spot.played,
        callBb: (hero.toCall ?? 0) / Math.max(spot.hand.bigBlind, 1),
        potBb: spot.hand.pot / Math.max(spot.hand.bigBlind, 1),
        street: spot.hand.street,
        faced,
        last: spot.hand.line.hero?.actsLast ?? false,
        pots: hero.depth?.pots ?? null,
        opponents: spot.hand.line.liveOpponents,
        // "king-five suited", "pocket tens": what kind of hand made the call.
        hole: hero.holeWords ?? null,
        category: spot.category,
        // Nobody acts behind: the call closes the betting round.
        closes: spot.hand.line.hero?.behind === 0,
        atRiskBb: hero.depth?.atRiskBb ?? null,
      },
    ]
  })
  writeFileSync(join(dir, 'played.jsonl'), `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`)
  console.log(
    `${rows.length} calls the hero was made to make, each played out. "won" is the mean result of the call in big blinds (folding is 0), "±" its standard error.`,
  )
  const BINS: [number, number][] = [
    [-100, 0],
    [0, 5],
    [5, 10],
    [10, 15],
    [15, 20],
    [20, 30],
    [30, 101],
  ]
  const kinds = new Map<string, typeof rows>()
  for (const row of rows) {
    const kind =
      row.street === 'preflop'
        ? row.group
        : row.faced === 'raise' || row.faced === 'check-raise'
          ? 'after the flop: a raise'
          : `${row.street}: a bet`
    kinds.set(kind, [...(kinds.get(kind) ?? []), row])
  }
  for (const [kind, list] of [...kinds].sort(([a], [b]) => a.localeCompare(b))) {
    console.log(`\n${kind} (${list.length})`)
    for (const [low, high] of BINS) {
      const bin = list.filter((row) => row.margin >= low && row.margin < high)
      if (bin.length < 8) continue
      const won = mean(bin.map((row) => row.played))
      const spread = Math.sqrt(mean(bin.map((row) => (row.played - won) ** 2)) / bin.length)
      console.log(
        `  ${String(low).padStart(4)} to ${String(high).padEnd(4)} over the price: n ${String(bin.length).padStart(4)}  won ${won >= 0 ? '+' : ''}${won.toFixed(1)} ± ${spread.toFixed(1)}  (the call ${mean(bin.map((row) => row.callBb)).toFixed(1)} into ${mean(bin.map((row) => row.potBb)).toFixed(1)})`,
      )
    }
  }
}
