// Spots dealt by the real game: the stores run in Node, a proxy player sits
// down at a venue, and at each of its turns the hand is described exactly as
// `currentHand()` would describe it for the coach: the same styles, the same
// reads (they build up over the session, as they do for a player), the same
// equity the odds panel shows.
import type { Venue } from '@/config/venues'
import type { CoachHand } from '@/lib/askCoach/hand'
import type { AiProfile } from '@/lib/poker/ai/policy'
import type { Card } from '@/lib/poker/cards'
import type { HandState } from '@/lib/poker/engine'
import { type Spot, spotOf } from './spot'

// Storage before the stores are imported, as in tests/askCoachTable.test.ts.
const storage = new Map<string, string>()
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => void storage.set(k, v),
    removeItem: (k: string) => void storage.delete(k),
  },
})

const HERO = { name: 'Hero', avatar: { seed: 'hero', backgroundColor: 'b6e3f4' }, member: true }

// The proxy players `sim.ts` calibrates the venues against. Two of them, so the
// spots are not all one player's lines.
const PROXIES: AiProfile[] = [
  { tightness: 0.35, aggression: 0.5, bluff: 0.08, iterations: 400, skill: 0.85 },
  { tightness: 0.3, aggression: 0.4, bluff: 0.06, iterations: 300, skill: 0.7 },
]

const turn = () => new Promise((resolve) => setImmediate(resolve))

/**
 * Every hero turn over `runs` sit-downs at each venue, described for the coach.
 * A run ends when the table does, or after `handsPerRun` hands.
 */
export async function dealSpots(
  venueIds: string[],
  runs: number,
  handsPerRun: number,
  seed: number,
  log: (line: string) => void = () => {},
  withTruth = false,
  /**
   * Make the hero call the first priced call of each hand, whatever it holds,
   * then play the hand out, and record what that call won or lost
   * (`Spot.played`). Left to choose, the hero calls with its better hands only,
   * and what those calls win says nothing about the others.
   */
  forceCalls = false,
): Promise<Spot[]> {
  const { useGame } = await import('@/store/game')
  const { venueById } = await import('@/config/venues')
  const { decideAction } = await import('@/lib/poker/ai/policy')
  const { mulberry32 } = await import('@/lib/poker/cards')
  const { isHandComplete } = await import('@/lib/poker/engine')
  const { currentHand, startAskCoach } = await import('@/lib/askCoach/table')
  const { determineWinners } = await import('@/lib/poker/handEval')
  const { showdownField } = await import('@/lib/poker/heroEquity')
  const { RANKS, SUITS } = await import('@/lib/poker/cards')

  // What the estimate is an estimate of: the hero's share at showdown against
  // the hands the same opponents really hold, the rest of the board dealt out.
  // The same field of opponents as the estimate (`showdownField`), so the gap
  // between the two is the range the estimate assumed and nothing else.
  const truthRng = mulberry32((seed ^ 0x9e3779b9) >>> 0)
  const trueEquity = (hand: HandState): number => {
    const me = hand.players.find((player) => player.id === 'hero')
    const field = showdownField(hand, 'hero')
    if (!me || field.length === 0) return 1
    const seen = new Set(
      [...me.hole, ...field.flatMap((player) => player.hole), ...hand.community].map(
        (card) => card.rank + card.suit,
      ),
    )
    const deck: Card[] = []
    for (const rank of RANKS)
      for (const suit of SUITS) if (!seen.has(rank + suit)) deck.push({ rank, suit })
    const need = 5 - hand.community.length
    const deals = need === 0 ? 1 : 400
    let share = 0
    for (let i = 0; i < deals; i++) {
      for (let k = 0; k < need; k++) {
        const j = k + Math.floor(truthRng() * (deck.length - k))
        ;[deck[k], deck[j]] = [deck[j], deck[k]]
      }
      const { winners } = determineWinners(
        [{ id: 'hero', hole: me.hole }, ...field.map((p) => ({ id: p.id, hole: p.hole }))],
        [...hand.community, ...deck.slice(0, need)],
        hand.variant,
      )
      if (winners.includes('hero')) share += 1 / winners.length
    }
    return share / deals
  }

  const realSetTimeout = globalThis.setTimeout
  // Store timers (AI turns, pauses between streets) run at once.
  globalThis.setTimeout = ((handler: () => void) => realSetTimeout(handler, 0)) as typeof setTimeout
  const stop = startAskCoach()
  const spots: Spot[] = []
  try {
    for (const id of venueIds) {
      const venue: Venue | undefined = venueById(id)
      if (!venue || (venue.variant && venue.variant !== 'holdem')) {
        log(`${id}: not a Hold'em venue, skipped`)
        continue
      }
      let dealt = 0
      for (let run = 0; run < runs; run++) {
        const rng = mulberry32((seed + run * 7919 + id.length * 104729) >>> 0)
        const proxy = PROXIES[run % PROXIES.length]
        useGame.getState().sitDown(venue, HERO)
        let hands = 0
        let asked = -1
        // The call the hero was made to make in the hand being played.
        const made: { call: { spot: Spot; stack: number; handIndex: number } | null } = {
          call: null,
        }
        const settle = () => {
          const { hand } = useGame.getState()
          const me = hand?.players.find((player) => player.id === 'hero')
          if (made.call && hand && me && isHandComplete(hand))
            made.call.spot.played = (me.stack - made.call.stack) / Math.max(hand.bigBlind, 1)
          made.call = null
        }
        const end = Date.now() + 60_000
        while (Date.now() < end && hands < handsPerRun) {
          const game = useGame.getState()
          const { hand } = game
          if (game.status === 'handover') {
            settle()
            hands++
            game.nextHand()
          } else if (game.status !== 'playing') {
            settle()
            break
          } else if (
            hand &&
            !isHandComplete(hand) &&
            hand.players[hand.toActIndex]?.id === 'hero'
          ) {
            const mark = game.handIndex * 100 + (hand.actions?.length ?? 0)
            let call = false
            if (mark !== asked) {
              asked = mark
              const described = currentHand(game) as CoachHand | null
              if (described?.hero && described.currentPlayerToAct === 'hero') {
                spots.push({
                  ...spotOf(described, {
                    id: `sim-${id}-${run}-${game.handIndex}-${hand.actions?.length ?? 0}`,
                    source: 'sim',
                    where: venue.name,
                  }),
                  ...(withTruth ? { truth: trueEquity(hand) } : {}),
                })
                dealt++
                const me = hand.players.find((player) => player.id === 'hero')
                if (
                  forceCalls &&
                  me &&
                  made.call?.handIndex !== game.handIndex &&
                  (described.hero.toCall ?? 0) > 0 &&
                  described.hero.potOdds !== null
                ) {
                  made.call = {
                    spot: spots[spots.length - 1],
                    stack: me.stack,
                    handIndex: game.handIndex,
                  }
                  call = true
                }
              }
            }
            game.act(call ? { type: 'call' } : decideAction(hand, proxy, rng))
          }
          await turn()
        }
        useGame.getState().leave()
      }
      log(`${venue.name}: ${dealt} hero turns over ${runs} runs`)
    }
  } finally {
    stop()
    globalThis.setTimeout = realSetTimeout
  }
  return spots
}
