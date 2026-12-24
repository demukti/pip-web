// The story of the hand so far, as the coach is told it: who raised before the
// flop, who bet and who called on each street, what the hero faces now and
// whether the hero acts last. Read off the engine's own action log, through the
// same pure helpers the table's AI reads its story with (lib/poker/ai/line).
//
// Added 2026-11-28. Until then the model was handed the raw log, one record per
// action, and left to work out the preflop raiser, a check-raise or who acts last
// from it; on a live hand it called the cutoff out of position against a hijack
// raise. The facts here are the kind code gets right every time, and the model
// is told to take them from here and nowhere else. The story in words replaces
// the raw log: the same information at about a fifth of the tokens, in the order
// a player would tell it.
//
// Nothing here says what a card is: names, positions, streets and chip counts
// only (`tests/askCoachLine.test.ts` holds that).
import { checkRaised, preflopAggressor } from '@/lib/poker/ai/line'
import type { ActionRecord, HandState, Street } from '@/lib/poker/engine'

/** A player as the story names them: the seat id, its position and whether it is the hero. */
export interface Who {
  playerId: string
  position: string | null
  hero: boolean
}

export interface LineFacts {
  /** Who did what, street by street, in order: "Preflop: Dana (HJ) raised to 30, you (CO) called. Flop: …". */
  story: string
  preflop: {
    /** Bets and raises before the flop: 0 is a limped pot, 1 a single raise, 2 a three-bet. */
    raises: number
    /** The last preflop raiser, who has the initiative going to the flop; null in a limped pot. */
    aggressor: Who | null
  }
  /** Who made the last bet or raise of the hand so far, and on which street; null if nobody has. */
  lastAggressor: (Who & { street: Street }) | null
  /** Whether nobody has bet on the current street yet. */
  streetUnbet: boolean
  /** Opponents still in the hand, all in included. */
  liveOpponents: number
  /** The hero's part, while the hero is in an unfinished hand; null otherwise. */
  hero: {
    /** The hero made the last bet or raise of the hand: the hero has the initiative. */
    aggressor: boolean
    /** Streets on which the hero bet or raised. */
    betOn: Street[]
    /** Whether the hero acts after every opponent still in, on each street after the flop. */
    actsLast: boolean
    /**
     * The same order in words, against each opponent who can still act, by
     * name: "After the flop you act after Lee (SB) and Kit (BB), and before Mo
     * (BTN)." Added 2026-12-24: with the boolean alone, false whenever anybody
     * acts after the hero, the model called the cutoff "out of position
     * against the blinds" in one preflop answer in twelve (the exam).
     */
    order: string
    /**
     * Opponents still to act behind the hero on this street, should the hero
     * check or call: 0 means the hero's check or call closes the action.
     */
    behind: number
    /** What the hero owes now, and who made it; null when nothing is owed. */
    facing: {
      type: 'bet' | 'raise' | 'check-raise'
      by: Who
      /** The bet or raise came after the hero's own bet or raise on this street. */
      afterYourBet: boolean
    } | null
  } | null
}

const aggressive = (action: ActionRecord) => action.type === 'bet' || action.type === 'raise'

/** Streets in the order they are played, the draw round excluded. */
const STREETS: readonly Street[] = ['preflop', 'flop', 'turn', 'river']
const STREET_NAME: Partial<Record<Street, string>> = {
  preflop: 'Preflop',
  flop: 'Flop',
  turn: 'Turn',
  river: 'River',
}

/**
 * The hand's story and the facts the coach needs from it. `positions` is the
 * description's own seat map (`positions` in hand.ts).
 */
export function lineFacts(
  hand: HandState,
  heroId: string,
  positions: ReadonlyMap<string, string>,
): LineFacts {
  const actions = (hand.actions ?? []).filter((action) => action.type !== 'draw')
  const who = (playerId: string): Who => ({
    playerId,
    position: positions.get(playerId) ?? null,
    hero: playerId === heroId,
  })
  const hero = hand.players.find((player) => player.id === heroId)
  const raiser = preflopAggressor(hand)
  const last = actions.findLast(aggressive) ?? null
  const live = hand.players.filter(
    (player) =>
      player.id !== heroId &&
      player.hole.length > 0 &&
      (player.status === 'active' || player.status === 'allin'),
  )
  const inHand =
    !!hero &&
    hero.hole.length > 0 &&
    !hand.result &&
    (hero.status === 'active' || hero.status === 'allin')
  return {
    story: story(hand, actions, heroId, positions),
    preflop: {
      raises: actions.filter((action) => action.street === 'preflop' && aggressive(action)).length,
      aggressor: raiser ? who(raiser) : null,
    },
    lastAggressor: last ? { ...who(last.playerId), street: last.street } : null,
    streetUnbet: !actions.some((action) => action.street === hand.street && aggressive(action)),
    liveOpponents: live.length,
    hero:
      inHand && hero
        ? {
            aggressor: last?.playerId === heroId,
            betOn: STREETS.filter((street) =>
              actions.some(
                (action) =>
                  action.street === street && action.playerId === heroId && aggressive(action),
              ),
            ),
            actsLast: actsLast(hand, heroId),
            order: orderWords(hand, heroId, positions),
            behind: behind(hand, heroId, actions),
            facing: facing(hand, hero, actions, who),
          }
        : null,
  }
}

/**
 * Whether the hero is the last of the players still in to act after the flop:
 * the order runs clockwise from the button's left, the button last. A
 * positional fact of the deal, not of this betting round, so it holds on every
 * board street; before the flop the blinds act last instead.
 */
function actsLast(hand: HandState, heroId: string): boolean {
  const seats = hand.players.length
  const order = (index: number) => (index - hand.buttonIndex - 1 + seats * 2) % seats
  const heroAt = hand.players.findIndex((player) => player.id === heroId)
  return hand.players.every(
    (player, index) =>
      player.id === heroId || player.status !== 'active' || order(index) < order(heroAt),
  )
}

/** "Lee (SB)", "Lee (SB) and Kit (BB)", "Lee (SB), Kit (BB) and Mo (BTN)". */
function listed(names: string[]): string {
  return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
}

/**
 * The order after the flop in words, against each opponent who still has a
 * decision to make (somebody all in has none). The same clockwise order as
 * `actsLast`. Before the flop it speaks of the streets to come, and of the
 * players still to act as well as those already in, since any of them may be
 * the one the hero plays the flop against.
 */
export function orderWords(
  hand: Pick<HandState, 'players' | 'buttonIndex' | 'street'>,
  heroId: string,
  positions: ReadonlyMap<string, string>,
): string {
  const seats = hand.players.length
  const at = (index: number) => (index - hand.buttonIndex - 1 + seats * 2) % seats
  const heroAt = at(hand.players.findIndex((player) => player.id === heroId))
  const named = (player: HandState['players'][number]) => {
    const position = positions.get(player.id)
    return position ? `${player.name} (${position})` : player.name
  }
  const others = hand.players
    .map((player, index) => ({ player, order: at(index) }))
    .filter(({ player }) => player.id !== heroId && player.status === 'active')
    .sort((x, y) => x.order - y.order)
  const before = others.filter((other) => other.order < heroAt).map((other) => named(other.player))
  const after = others.filter((other) => other.order > heroAt).map((other) => named(other.player))
  const when = hand.street === 'preflop' ? 'After the flop' : 'On every street from here'
  if (before.length === 0 && after.length === 0)
    return 'Nobody else has a decision left in this hand.'
  if (after.length === 0) return `${when} you act last: after ${listed(before)}.`
  if (before.length === 0) return `${when} you act first: before ${listed(after)}.`
  return `${when} you act after ${listed(before)}, and before ${listed(after)}.`
}

/**
 * How many opponents are still to act behind the hero on this street, should
 * the hero check or call. Clockwise from the hero's seat, a player with chips still in
 * play has a decision left until the round reaches one who has acted this
 * street and matched the bet: the round closes there. Before the flop a blind
 * that has not acted keeps its option and counts. Added 2026-11-29: with only
 * actsLast to go on, the model called the hero "first to act among the players
 * left" after the big blind had already checked.
 */
function behind(hand: HandState, heroId: string, actions: readonly ActionRecord[]): number {
  const seats = hand.players.length
  const heroAt = hand.players.findIndex((player) => player.id === heroId)
  let count = 0
  for (let step = 1; step < seats; step++) {
    const player = hand.players[(heroAt + step) % seats]
    if (player.status !== 'active') continue
    const acted = actions.some(
      (action) => action.street === hand.street && action.playerId === player.id,
    )
    if (acted && player.committedThisStreet >= hand.currentBet) break
    count++
  }
  return count
}

/** What the hero owes on this street, by the last bet or raise of the street. */
function facing(
  hand: HandState,
  hero: HandState['players'][number],
  actions: readonly ActionRecord[],
  who: (playerId: string) => Who,
): NonNullable<LineFacts['hero']>['facing'] {
  if (hero.status !== 'active' || hand.currentBet <= hero.committedThisStreet) return null
  const thisStreet = actions.filter((action) => action.street === hand.street)
  const bet = thisStreet.findLast(aggressive)
  if (!bet || bet.playerId === hero.id) return null
  const heroBet = thisStreet.some((action) => action.playerId === hero.id && aggressive(action))
  return {
    type: checkRaised(hand, bet.playerId) ? 'check-raise' : bet.type === 'raise' ? 'raise' : 'bet',
    by: who(bet.playerId),
    afterYourBet: heroBet,
  }
}

/**
 * The log as a player would tell it, one sentence a street. The hero is "you";
 * everybody else is named, with their position the first time. A preflop call
 * of the big blind is a limp.
 */
function story(
  hand: HandState,
  actions: readonly ActionRecord[],
  heroId: string,
  positions: ReadonlyMap<string, string>,
): string {
  if (actions.length === 0) return 'Nobody has acted yet.'
  const named = new Set<string>()
  const name = (playerId: string) => {
    if (playerId === heroId) {
      if (named.has(playerId)) return 'you'
      named.add(playerId)
      const position = positions.get(playerId)
      return position ? `you (${position})` : 'you'
    }
    const player = hand.players.find((each) => each.id === playerId)?.name ?? playerId
    if (named.has(playerId)) return player
    named.add(playerId)
    const position = positions.get(playerId)
    return position ? `${player} (${position})` : player
  }
  const did = (action: ActionRecord) => {
    switch (action.type) {
      case 'fold':
        return 'folded'
      case 'check':
        return 'checked'
      case 'call':
        return action.street === 'preflop' && action.to === hand.bigBlind ? 'limped' : 'called'
      case 'bet':
        return `bet ${action.to}`
      case 'raise':
        return `raised to ${action.to}`
      default:
        return action.type
    }
  }
  const sentences: string[] = []
  for (const street of STREETS) {
    const taken = actions.filter((action) => action.street === street)
    if (taken.length === 0) continue
    const told = taken.map((action) => `${name(action.playerId)} ${did(action)}`).join(', ')
    sentences.push(`${STREET_NAME[street]}: ${told}.`)
  }
  return sentences.join(' ')
}
