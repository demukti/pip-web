// Spots dealt by the real game: the stores run in Node, a proxy player sits
// down at a venue, and at each of its turns the hand is described exactly as
// `currentHand()` would describe it for the coach: the same styles, the same
// reads (they build up over the session, as they do for a player), the same
// equity the odds panel shows.
import type { Venue } from '@/config/venues'
import type { CoachHand } from '@/lib/askCoach/hand'
import type { AiProfile } from '@/lib/poker/ai/policy'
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
): Promise<Spot[]> {
  const { useGame } = await import('@/store/game')
  const { venueById } = await import('@/config/venues')
  const { decideAction } = await import('@/lib/poker/ai/policy')
  const { mulberry32 } = await import('@/lib/poker/cards')
  const { isHandComplete } = await import('@/lib/poker/engine')
  const { currentHand, startAskCoach } = await import('@/lib/askCoach/table')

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
        const end = Date.now() + 60_000
        while (Date.now() < end && hands < handsPerRun) {
          const game = useGame.getState()
          const { hand } = game
          if (game.status === 'handover') {
            hands++
            game.nextHand()
          } else if (game.status !== 'playing') break
          else if (hand && !isHandComplete(hand) && hand.players[hand.toActIndex]?.id === 'hero') {
            const mark = game.handIndex * 100 + (hand.actions?.length ?? 0)
            if (mark !== asked) {
              asked = mark
              const described = currentHand(game) as CoachHand | null
              if (described?.hero && described.currentPlayerToAct === 'hero') {
                spots.push(
                  spotOf(described, {
                    id: `sim-${id}-${run}-${game.handIndex}-${hand.actions?.length ?? 0}`,
                    source: 'sim',
                    where: venue.name,
                  }),
                )
                dealt++
              }
            }
            game.act(decideAction(hand, proxy, rng))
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
