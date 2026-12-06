// Fixed postflop spots put to the coach, so a change to the rules or to the
// hand description can be judged on the same hands before and after it.
//
//   pnpm coach-spots --dry                 # what the model would see, no model call
//   ANTHROPIC_API_KEY=… pnpm coach-spots   # the coach's answer to every spot (billable)
//   pnpm coach-spots --spot barrel         # one spot, by name
//   pnpm coach-spots --style teach         # short | standard | teach
//   pnpm coach-spots --dump out/           # the exact prompt per spot, as JSON files, no model call
//
// To compare two versions, run it at each commit: the spots are built from the
// engine and the description code in the working tree, and the answer comes
// from the rules in live-state/coach.mjs as they stand. Each answer costs about
// a cent (2026-11-28); nothing here is a test, and nothing runs in the gate.
//
// The spots are the ones the postflop coaching was suspected of getting wrong
// (2026-11-28): a second barrel with a medium hand, a continuation bet after
// missing, a strong hand that should check, a check-raise after the hero's own
// bet, and the same river against a caller and against a folder. The expected
// line beside each is sound general strategy, not a measurement.

import { describeHand, type TableContext } from '@/lib/askCoach/hand'
import { cardFromString, mulberry32 } from '@/lib/poker/cards'
import { applyAction, type HandState, startHand } from '@/lib/poker/engine'
import { heroEquity } from '@/lib/poker/heroEquity'
import {
  coachInput,
  coachMessages,
  coachPrefs,
  coachSystem,
  streamCoach,
} from '../live-state/coach.mjs'
import { leadFor } from '../live-state/solver.mjs'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

type Move = 'fold' | 'check' | 'call' | number

interface Spot {
  name: string
  about: string
  /** Seat ids in order; the hero is 'hero'. */
  seats: { id: string; name: string; stack: number; style?: string; reads?: string[] }[]
  button: number
  hero: string
  board: string
  /** Every action from the first preflop decision to the hero's turn. A number bets or raises to it. */
  moves: Move[]
  expect: string
}

const BB = 20
const cards = (s: string) => s.split(' ').map(cardFromString)

const six = (stack = 2000) => [
  { id: 'a', name: 'Dana', stack },
  { id: 'b', name: 'Sam', stack },
  { id: 'c', name: 'Mo', stack },
  { id: 'hero', name: 'Hero', stack },
  { id: 'd', name: 'Lee', stack },
  { id: 'e', name: 'Kit', stack },
]

/** Seat order with the button on 'e': a UTG, b HJ, c CO, hero BTN, d SB, e BB. */
const SPOTS: Spot[] = [
  {
    name: 'barrel',
    about: 'Second pair on the turn after a flop bet was called: a medium hand, equity still fine.',
    seats: six().map((seat) =>
      seat.id === 'e'
        ? {
            ...seat,
            style: 'Balanced',
            reads: [
              'Picks their spots: plays 27% of 64 hands',
              'Mostly checks and calls: bets or raises 14% of 37 moves after the flop',
            ],
          }
        : seat,
    ),
    button: 3,
    hero: 'As 9s',
    board: 'Kc 9d 4h 2s',
    // Folded to the hero on the button, raise, big blind calls; flop check, bet, call; turn check.
    moves: ['fold', 'fold', 'fold', 50, 'fold', 'call', 'check', 60, 'call', 'check'],
    expect: 'Check: pot control with second pair; one bet was fine, a second needs a reason.',
  },
  {
    name: 'cbet',
    about: 'Missed the flop as the raiser, heads-up, on a dry ace-high board that fits the raiser.',
    seats: six(),
    button: 3,
    hero: 'Kh Qh',
    board: 'Ad 7c 2s',
    moves: ['fold', 'fold', 'fold', 50, 'fold', 'call', 'check'],
    expect:
      'Bet small as a continuation bet: the board fits the raiser, the caller missed most of the time.',
  },
  {
    name: 'multiway',
    about: 'The same missed hand, but three callers and a wet middling board.',
    seats: six(),
    button: 0,
    hero: 'Ac Kc',
    board: '9s 8s 7d',
    // Hero is UTG: raises, HJ, CO and BB call; the big blind checks to the hero on the flop.
    moves: [50, 'call', 'call', 'fold', 'fold', 'call', 'check'],
    expect: 'Check: multiway on a board that fits the callers, a bluff has no credibility.',
  },
  {
    name: 'set',
    about: 'A set out of position against the preflop raiser, first to act on the flop.',
    seats: six(),
    button: 1,
    hero: '7s 7d',
    board: '7h Kd 2c',
    // Hero is BB. CO raises, hero calls; hero first to act on the flop.
    moves: ['fold', 'fold', 50, 'fold', 'fold', 'call'],
    expect:
      'Check to the raiser (or a lead is fine): a strong hand on a dry board that the raiser will bet.',
  },
  {
    name: 'checkraised',
    about: 'Top pair, weak kicker, check-raised after a continuation bet.',
    seats: six().map((seat) =>
      seat.id === 'e'
        ? {
            ...seat,
            style: 'Tight & cautious',
            reads: [
              'Waits for real hands: plays 12% of 140 hands',
              'Mostly checks and calls: bets or raises 15% of 41 moves after the flop',
            ],
          }
        : seat,
    ),
    button: 3,
    hero: 'Kd Tc',
    board: 'Ks 8h 3d',
    moves: ['fold', 'fold', 'fold', 50, 'fold', 'call', 'check', 60, 200],
    expect:
      'Fold or at most call once: a check-raise from a tight passive player beats top pair weak kicker.',
  },
  {
    name: 'river-caller',
    about: 'Top pair top kicker on a blank river, checked to, against a player who calls.',
    seats: six().map((seat) =>
      seat.id === 'e'
        ? {
            ...seat,
            style: 'Loose & passive',
            reads: [
              'Plays a lot of hands: plays 52% of 90 hands',
              'Mostly checks and calls: bets or raises 12% of 110 moves after the flop',
              'Hard to push off a hand: folds to 22% of 45 bets after the flop',
            ],
          }
        : seat,
    ),
    button: 3,
    hero: 'As Ks',
    board: 'Kh 7d 2c 9s 4d',
    moves: [
      'fold',
      'fold',
      'fold',
      50,
      'fold',
      'call',
      'check',
      60,
      'call',
      'check',
      'check',
      'check',
    ],
    expect: 'Bet for value: worse pairs call, and this player calls.',
  },
  {
    name: 'river-folder',
    about:
      'A missed flush draw on the river after betting flop and turn, against a player who folds.',
    seats: six().map((seat) =>
      seat.id === 'e'
        ? {
            ...seat,
            style: 'Tight & cautious',
            reads: [
              'Waits for real hands: plays 13% of 120 hands',
              'Folds under pressure: folds to 68% of 28 bets after the flop',
            ],
          }
        : seat,
    ),
    button: 3,
    hero: 'Js Ts',
    board: 'Ks 7s 2c 9d 4d',
    moves: [
      'fold',
      'fold',
      'fold',
      50,
      'fold',
      'call',
      'check',
      60,
      'call',
      'check',
      150,
      'call',
      'check',
    ],
    expect:
      'Bet as a bluff: jack high cannot win a showdown, the story is consistent, and this player folds.',
  },
]

/** The spot as a hand: the engine plays the moves, the cards are the spot's own. */
function build(spot: Spot): { hand: HandState; context: Parameters<typeof describeHand>[1] } {
  const hole = cards(spot.hero)
  const board = cards(spot.board)
  const fix = (hand: HandState): HandState => ({
    ...hand,
    community: board.slice(0, hand.community.length),
    players: hand.players.map((player) => (player.id === 'hero' ? { ...player, hole } : player)),
  })
  let hand = fix(
    startHand({
      seats: spot.seats.map(({ id, name, stack }) => ({ id, name, stack })),
      buttonIndex: spot.button,
      smallBlind: BB / 2,
      bigBlind: BB,
      rng: mulberry32(11),
    }),
  )
  for (const move of spot.moves) {
    hand = fix(
      typeof move === 'number'
        ? applyAction(hand, { type: hand.currentBet > 0 ? 'raise' : 'bet', amount: move })
        : applyAction(hand, { type: move }),
    )
  }
  if (hand.players[hand.toActIndex]?.id !== 'hero')
    throw new Error(`${spot.name}: not the hero's turn`)
  const table: TableContext = {
    venue: 'The Card Room',
    format: 'tournament',
    blindLevel: 2,
    status: 'playing',
    place: null,
    scoreHands: null,
    players: Object.fromEntries(
      spot.seats.map((seat) => [
        seat.id,
        { style: seat.style ?? 'Balanced', reads: seat.reads ?? [] },
      ]),
    ),
  }
  return {
    hand,
    context: {
      handNo: 12,
      heroId: 'hero',
      displayedEquity: heroEquity(hand, 'hero', mulberry32(3)),
      table,
    },
  }
}

async function answer(hand: unknown, style: string): Promise<string> {
  const { body, finished } = streamCoach(
    { ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY },
    hand,
    { style, notes: '' },
  )
  const text: string[] = []
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let rest = ''
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    rest += decoder.decode(value, { stream: true })
    const lines = rest.split('\n')
    rest = lines.pop() ?? ''
    for (const line of lines) {
      if (!line) continue
      const event = JSON.parse(line)
      if (event.type === 'text') text.push(event.text)
      if (event.type === 'error') text.push(`[${event.code}] ${event.message}`)
    }
  }
  const outcome = await finished
  return `${text.join('')}\n  (${outcome.totalMs} ms, ${outcome.inputTokens} in + ${outcome.cacheReadTokens} cached, ${outcome.outputTokens} out)`
}

async function main() {
  const args = process.argv.slice(2)
  const flag = (name: string) => {
    const at = args.indexOf(`--${name}`)
    return at >= 0 ? (args[at + 1] ?? '') : null
  }
  const dump = flag('dump')
  const dry = args.includes('--dry') || (!dump && !process.env.ANTHROPIC_API_KEY)
  const only = flag('spot')
  const style = flag('style') ?? 'standard'
  if (dump) mkdirSync(dump, { recursive: true })
  if (dry && !args.includes('--dry'))
    console.log('No ANTHROPIC_API_KEY: printing the spots only.\n')
  for (const spot of SPOTS) {
    if (only && spot.name !== only) continue
    const { hand, context } = build(spot)
    const described = describeHand(hand, context)!
    console.log(`== ${spot.name}: ${spot.about}`)
    console.log(`   ${described.brief}`)
    console.log(`   ${described.line.story}`)
    console.log(`   Made: ${described.hero?.madeHand ?? '-'}`)
    const beaten = described.hero?.beatenBy
    if (beaten) console.log(`   Beaten by ${beaten.holdings} of ${beaten.of} holdings`)
    console.log(`   Expected: ${spot.expect}`)
    if (dump) {
      // What the Worker would send, word for word: the system blocks and the one user message.
      const prefs = coachPrefs({ style, notes: '' })
      const prompt = {
        name: spot.name,
        about: spot.about,
        expect: spot.expect,
        system: coachSystem(prefs).map((block: { text: string }) => block.text),
        user: coachMessages(described, [], leadFor(described))[0].content,
      }
      writeFileSync(join(dump, `${spot.name}.json`), `${JSON.stringify(prompt, null, 2)}\n`)
      console.log(`   Written to ${join(dump, `${spot.name}.json`)}\n`)
      continue
    }
    if (dry) {
      console.log(`   Input: ${coachInput(described).length} characters\n`)
      continue
    }
    console.log(`   Coach: ${(await answer(described, style)).replace(/\n/g, '\n          ')}\n`)
  }
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
