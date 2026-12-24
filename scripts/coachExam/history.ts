// Spots from a player's own exported hands (Settings → Export every hand, the
// PokerStars text of lib/handHistory.ts): each hand is dealt again on the
// engine from the file, and every turn of the player's is described as the
// coach would have been told it, with what the player then did beside it.
//
// What the file does not hold is not made up: the reads on the other players
// are empty, and a seat's style line is given only where the table can be told
// from its blinds and stacks. Opponents' unseen cards are dealt at random from
// what is left, which nothing in the description shows.
import { CAST, profileFor } from '@/config/cast'
import { styleFor } from '@/config/opponents'
import { VENUES, type Venue } from '@/config/venues'
import { describeHand, payoutWords, type TableContext } from '@/lib/askCoach/hand'
import { mulberry32 } from '@/lib/poker/cards'
import { applyAction, type HandState, isHandComplete, startHand } from '@/lib/poker/engine'
import { heroEquity } from '@/lib/poker/heroEquity'
import { stackedDeck } from './deck'
import { type Spot, spotOf } from './spot'

interface Parsed {
  handId: string
  /** The tournament, or null at a cash table. */
  tournament: string | null
  level: number
  smallBlind: number
  bigBlind: number
  at: string
  button: number
  seats: { seat: number; name: string; stack: number }[]
  hero: string
  hole: string[]
  board: string[]
  shown: Map<string, string[]>
  moves: { name: string; type: 'fold' | 'check' | 'call' | 'bet' | 'raise'; to: number | null }[]
}

const ROMAN: Record<string, number> = { I: 1, V: 5, X: 10, L: 50 }
const roman = (text: string) =>
  [...text].reduce((sum, letter, i, all) => {
    const value = ROMAN[letter] ?? 0
    return sum + (value < (ROMAN[all[i + 1]] ?? 0) ? -value : value)
  }, 0)

const cardsIn = (text: string) => text.trim().split(/\s+/).filter(Boolean)

function parse(block: string): Parsed | null {
  const lines = block.split('\n').map((line) => line.trimEnd())
  const head = lines[0].match(
    /^PokerStars Hand #(\d+): (?:Tournament #(\d+), .*? - Level ([IVXL]+) )?.*?\((\d+)\/(\d+)\) - (\S+ \S+)/,
  )
  const table = lines[1]?.match(/Seat #(\d+) is the button/)
  if (!head || !table) return null
  const parsed: Parsed = {
    handId: head[1],
    tournament: head[2] ?? null,
    level: head[3] ? roman(head[3]) : 1,
    smallBlind: Number(head[4]),
    bigBlind: Number(head[5]),
    at: head[6],
    button: Number(table[1]),
    seats: [],
    hero: '',
    hole: [],
    board: [],
    shown: new Map(),
    moves: [],
  }
  let dealt = false
  for (const line of lines.slice(2)) {
    if (line.startsWith('*** SUMMARY')) break
    const seat = !dealt && line.match(/^Seat (\d+): (.+) \((\d+) in chips\)/)
    if (seat) {
      parsed.seats.push({ seat: Number(seat[1]), name: seat[2], stack: Number(seat[3]) })
      continue
    }
    const hole = line.match(/^Dealt to (.+) \[([^\]]+)\]/)
    if (hole) {
      dealt = true
      parsed.hero = hole[1]
      parsed.hole = cardsIn(hole[2])
      continue
    }
    const street = line.match(/^\*\*\* (FLOP|TURN|RIVER) \*\*\* (.+)$/)
    if (street) {
      parsed.board = [...street[2].matchAll(/\[([^\]]+)\]/g)].flatMap((found) => cardsIn(found[1]))
      continue
    }
    const shows = line.match(/^(.+): shows \[([^\]]+)\]/)
    if (shows) {
      parsed.shown.set(shows[1], cardsIn(shows[2]))
      continue
    }
    if (!dealt) continue
    const move = line.match(/^(.+): (folds|checks|calls|bets|raises)(?: (\d+))?(?: to (\d+))?/)
    if (!move) continue
    const type = { folds: 'fold', checks: 'check', calls: 'call', bets: 'bet', raises: 'raise' }[
      move[2]
    ] as Parsed['moves'][number]['type']
    parsed.moves.push({
      name: move[1],
      type,
      to: type === 'raise' ? Number(move[4]) : type === 'bet' ? Number(move[3]) : null,
    })
  }
  return parsed.hero && parsed.hole.length === 2 && parsed.seats.length >= 2 ? parsed : null
}

/** The table a sitting was played at, when its first hand's blinds and stacks name one. */
function venueOf(first: Parsed): Venue | null {
  const stack = Math.max(...first.seats.map((seat) => seat.stack))
  const fits = VENUES.filter(
    (venue) =>
      (!venue.variant || venue.variant === 'holdem') &&
      venue.bigBlind === first.bigBlind &&
      venue.smallBlind === first.smallBlind &&
      !!venue.cash === (first.tournament === null) &&
      (first.tournament === null || (venue.startingStack ?? venue.buyIn) === stack),
  )
  return fits.length === 1 ? fits[0] : null
}

const idOf = (hand: Parsed, name: string) =>
  name === hand.hero ? 'hero' : `seat${hand.seats.find((seat) => seat.name === name)?.seat}`

/** Every turn of the player's in the export, oldest first. `skipped` counts hands that would not replay. */
export function historySpots(text: string, seed: number): Spot[] {
  const hands = text
    .split(/\n(?=PokerStars Hand #)/)
    .map(parse)
    .filter((hand): hand is Parsed => hand !== null)
  const venues = new Map<string, Venue | null>()
  const spots: Spot[] = []
  let skipped = 0
  for (const parsed of hands) {
    const sitting = parsed.tournament ?? `cash-${parsed.at.slice(0, 10)}-${parsed.bigBlind}`
    if (!venues.has(sitting)) venues.set(sitting, parsed.level === 1 ? venueOf(parsed) : null)
    const venue = venues.get(sitting) ?? null
    const rng = mulberry32((seed + Number(parsed.handId.slice(-9))) >>> 0)
    const deck = stackedDeck(
      parsed.seats.map((seat) =>
        seat.name === parsed.hero ? parsed.hole : (parsed.shown.get(seat.name) ?? null),
      ),
      parsed.board,
      rng,
    )
    if (!deck) {
      skipped++
      continue
    }
    const table: TableContext = {
      venue: venue?.name ?? (parsed.tournament ? 'A tournament table' : 'A cash table'),
      format: parsed.tournament ? 'tournament' : 'cash',
      blindLevel: parsed.level,
      status: 'playing',
      place: null,
      scoreHands: null,
      payout: parsed.tournament ? payoutWords(venue ?? { prize: 1 }) : null,
      players: Object.fromEntries(
        parsed.seats.map((seat) => {
          const character = CAST.find((each) => each.name === seat.name)
          const style = venue && character ? styleFor(profileFor(venue, character)) : null
          return [idOf(parsed, seat.name), { style, reads: [] }]
        }),
      ),
    }
    try {
      let state: HandState = startHand({
        seats: parsed.seats.map((seat) => ({
          id: idOf(parsed, seat.name),
          name: seat.name === parsed.hero ? 'Hero' : seat.name,
          stack: seat.stack,
        })),
        buttonIndex: parsed.seats.findIndex((seat) => seat.seat === parsed.button),
        smallBlind: parsed.smallBlind,
        bigBlind: parsed.bigBlind,
        deck,
      })
      let turns = 0
      for (const move of parsed.moves) {
        if (isHandComplete(state)) throw new Error('moves left after the hand ended')
        const actor = state.players[state.toActIndex]
        if (actor?.id !== idOf(parsed, move.name)) throw new Error('out of turn')
        if (actor.id === 'hero') {
          const described = describeHand(state, {
            handNo: Number(parsed.handId.slice(-5)),
            heroId: 'hero',
            displayedEquity: heroEquity(state, 'hero', rng),
            table,
          })
          if (described)
            spots.push(
              spotOf(described, {
                id: `mine-${parsed.handId}-${turns++}`,
                source: 'mine',
                where: venue?.name ?? sitting,
                actual: { type: move.type, to: move.to, at: parsed.at, handId: parsed.handId },
              }),
            )
        }
        state = applyAction(
          state,
          move.to === null
            ? { type: move.type }
            : { type: state.currentBet > 0 ? 'raise' : 'bet', amount: move.to },
        )
      }
    } catch {
      // A hand the engine will not replay as written is left out, not guessed at.
      skipped++
      while (spots.at(-1)?.actual?.handId === parsed.handId) spots.pop()
    }
  }
  if (skipped)
    console.log(`  ${skipped} of ${hands.length} hands would not replay and were left out`)
  return spots
}
