// One exam spot: a hand exactly as the game would describe it to the coach at
// the moment the player asks, with where it came from and what kind of
// decision it is. The exam (scripts/coach-exam.ts) deals these, asks the coach
// about each and checks the answers.
import type { CoachHand } from '@/lib/askCoach/hand'
import { leadFor, solverFor } from '../../live-state/solver.mjs'

export interface Spot {
  /** Stable across runs of the same set: the source and a counter. */
  id: string
  /** `built` by hand for a category, `sim` dealt by the real game, `mine` from the player's export. */
  source: 'built' | 'sim' | 'mine'
  category: string
  /** The hero's stack in big blinds before this action, chips in front included. */
  stackBb: number
  /** What the charts say here: the line the service would send, and whether a chart entry rides along. */
  lead: string | null
  solver: boolean
  hand: CoachHand
  /** Where it was dealt: the venue, or the tournament in the export. */
  where: string
  /** `built`: what sound play is here, for the judges. */
  expect?: string
  /** `mine`: what the player did here, and when. */
  actual?: { type: string; to: number | null; at: string; handId: string }
  /**
   * `sim`, when asked for: the hero's real share of the pot at showdown against
   * the cards the opponents actually hold, beside the estimate the coach is
   * sent (`hand.hero.equity`), which cannot see them.
   */
  truth?: number
  /**
   * `sim`, when asked for: the hero was made to call here whatever its cards,
   * and the hand was then played out. What the call won or lost from this
   * point, in big blinds; folding is 0.
   */
  played?: number
}

const depth = (bb: number) => (bb <= 15 ? 'short' : bb < 25 ? 'low' : bb < 60 ? 'mid' : 'deep')

/** The kind of decision, from the description alone, so every source is sorted the same way. */
export function categorize(hand: CoachHand): { category: string; stackBb: number } {
  const hero = hand.hero
  const me = hand.players.find((player) => player.playerId === hero?.playerId)
  const stackBb = me ? (me.stack + me.committedThisStreet) / Math.max(hand.bigBlind, 1) : 0
  const tenths = Math.round(stackBb * 10) / 10
  if (!hero || hand.currentPlayerToAct !== hero.playerId)
    return { category: 'not-my-turn', stackBb: tenths }
  const line = hand.line
  const headsUp = hand.players.filter((player) => player.status !== 'out').length === 2
  if (hand.street === 'preflop') {
    if (hero.firstIn) {
      const table = hero.firstIn.playersDealt === 2 ? 'heads-up' : hero.firstIn.seat
      return { category: `pre/first-in/${depth(hero.firstIn.stackBb)}/${table}`, stackBb: tenths }
    }
    if (hero.facing) {
      const spot = hero.facing
      const table = spot.playersDealt === 2 ? 'heads-up' : spot.seat === 'bb' ? 'bb' : 'not-bb'
      return {
        category: `pre/facing-${spot.kind}/${depth(spot.stackBb)}/${table}`,
        stackBb: tenths,
      }
    }
    // Everything the charts do not name.
    const raised = line.hero?.betOn.includes('preflop') ?? false
    const kind =
      line.preflop.raises === 0
        ? 'limped'
        : raised
          ? 'raised-back-at'
          : line.preflop.raises >= 2
            ? 'cold-vs-reraise'
            : 'raise-and-callers'
    return {
      category: `pre/${kind}/${depth(stackBb)}${headsUp ? '/heads-up' : ''}`,
      stackBb: tenths,
    }
  }
  const facing = line.hero?.facing
  const faced = facing
    ? facing.afterYourBet
      ? `${facing.type}-after-my-bet`
      : facing.type
    : 'unbet'
  const role = line.preflop.aggressor?.playerId === hero.playerId ? 'raiser' : 'caller'
  const field = line.liveOpponents > 1 ? 'multiway' : 'one-opponent'
  return { category: `${hand.street}/${faced}/${role}/${field}`, stackBb: tenths }
}

/** A described hand as a spot, with the charts' part worked out the way the service does. */
export function spotOf(
  hand: CoachHand,
  rest: Pick<Spot, 'id' | 'source' | 'where'> & Partial<Pick<Spot, 'expect' | 'actual'>>,
): Spot {
  return {
    ...rest,
    ...categorize(hand),
    lead: leadFor(hand),
    solver: solverFor(hand) !== null,
    hand,
  }
}

/**
 * Up to `want` spots, spread evenly over the categories: the rare kinds of
 * decision are kept and the common ones thinned, in a fixed order so the same
 * pool gives the same exam.
 */
export function spread(pool: Spot[], want: number): Spot[] {
  const byCategory = new Map<string, Spot[]>()
  for (const spot of pool) {
    // A first move is one kind of decision whatever the seat: seat by seat it
    // would crowd out everything after the flop.
    const key = spot.category.startsWith('pre/first-in')
      ? spot.category.split('/').slice(0, 3).join('/')
      : spot.category
    const list = byCategory.get(key) ?? []
    list.push(spot)
    byCategory.set(key, list)
  }
  const lists = [...byCategory.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, l]) => l)
  const picked: Spot[] = []
  for (let round = 0; picked.length < want && lists.some((list) => list.length > round); round++) {
    for (const list of lists) {
      if (picked.length >= want) break
      // Evenly through each list, not its first hands: those are all level one.
      const step = Math.max(
        1,
        Math.floor(list.length / Math.max(1, Math.ceil(want / lists.length))),
      )
      const spot = list[round * step] ?? (round < list.length ? list[round] : undefined)
      if (spot && !picked.includes(spot)) picked.push(spot)
    }
  }
  return picked
}
