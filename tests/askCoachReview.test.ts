import test from 'ava'
import { CAST } from '@/config/cast'
import { venueById } from '@/config/venues'
import { describeHand, payoutWords } from '@/lib/askCoach/hand'
import { playedQuestion, reviewContext, reviewedDecision } from '@/lib/askCoach/review'
import { heroDecision } from '@/lib/coach'
import type { HandEvent, HandRecord } from '@/lib/handRecord'
import { type AiProfile, decideAction } from '@/lib/poker/ai/policy'
import { cardToString, mulberry32 } from '@/lib/poker/cards'
import {
  applyAction,
  type HandState,
  isHandComplete,
  legalActions,
  potSize,
  startHand,
} from '@/lib/poker/engine'
import { heroEquity } from '@/lib/poker/heroEquity'
import { emptySeatStats } from '@/lib/reads'

// The coach on a hand already played (docs/ask-coach.md, "On a reviewed hand").
// What has to hold: a decision rebuilt from the record is described word for
// word as the live table described it, nobody else's cards go out, the same
// decision always describes the same, and the review never tells the coach the
// run is over.

const AI: AiProfile = { tightness: 0.2, aggression: 0.5, bluff: 0.1, iterations: 40, skill: 0.6 }
const avatar = { seed: 'x', backgroundColor: 'b6e3f4' }
const PUB = venueById('pub')!
const NAMES = ['Hero', ...CAST.slice(0, 5).map((each) => each.name)]
const SITTING = { venueId: PUB.id, venueName: PUB.name, cash: false }

/**
 * A hand played out and recorded as the store records it (`tests/seenMove`),
 * keeping the live state before each of the hero's moves to hold the rebuilt
 * one against.
 */
function play(seed: number, stacks: number[]) {
  const rng = mulberry32(seed)
  const seats = stacks.map((stack, i) => ({ id: i ? `ai${i}` : 'hero', name: NAMES[i], stack }))
  let state = startHand({
    seats,
    buttonIndex: seed % seats.length,
    smallBlind: PUB.smallBlind,
    bigBlind: PUB.bigBlind,
    rng,
  })
  const map = (of: 'stack' | 'committedThisStreet') =>
    Object.fromEntries(state.players.map((p) => [p.id, p[of]]))
  const buttonId = seats[state.buttonIndex].id
  const start = { stacks: map('stack'), committed: map('committedThisStreet'), pot: potSize(state) }
  const events: HandEvent[] = []
  const live = new Map<number, HandState>()
  while (!isHandComplete(state)) {
    const prev = state
    const actor = prev.players[prev.toActIndex]
    const call = legalActions(prev)?.callAmount ?? 0
    const action = decideAction(prev, AI, rng)
    state = applyAction(prev, action)
    if (actor.id === 'hero') live.set(events.length, prev)
    events.push({
      kind: 'action',
      playerId: actor.id,
      playerName: actor.name,
      type: action.type,
      amount:
        action.type === 'call'
          ? call
          : action.type === 'bet' || action.type === 'raise'
            ? action.amount
            : undefined,
      decision: heroDecision(prev, actor.id, call),
      pot: potSize(state),
      stacks: map('stack'),
      committed: map('committedThisStreet'),
    })
    if (state.community.length > prev.community.length) {
      events.push({ kind: 'board', label: 'Board', cards: state.community.slice() })
    }
  }
  const record: HandRecord = {
    handNo: seed,
    smallBlind: PUB.smallBlind,
    bigBlind: PUB.bigBlind,
    events,
    community: state.community.slice(),
    reveals: [],
    seats: seats.map((s) => ({ id: s.id, name: s.name, avatar })),
    hole: state.players.map((p) => ({ playerId: p.id, cards: p.hole.slice() })),
    buttonId,
    start,
    summary: '',
  }
  return { record, live, final: state }
}

const TABLES = [
  [1000, 1000, 1000, 1000, 1000, 1000],
  [90, 1500, 300, 45, 2000],
  [400, 15, 700],
  [500, 260],
]

test('a reviewed decision is described as the live table described it', (t) => {
  let checked = 0
  for (let seed = 1; seed <= 60; seed++) {
    const { record, live } = play(seed, TABLES[seed % TABLES.length])
    for (const [i, state] of live) {
      const reviewed = reviewedDecision(SITTING, record, i)
      if (!reviewed) {
        t.fail(`hand ${seed}, event ${i}: not rebuilt`)
        continue
      }
      const asLive = describeHand(state, {
        handNo: record.handNo,
        heroId: 'hero',
        displayedEquity: heroEquity(state, 'hero', mulberry32(record.handNo * 1000 + i)),
        table: reviewContext(SITTING, record),
      })
      t.deepEqual(reviewed.hand, asLive, `hand ${seed}, event ${i}`)
      // It is the player's turn, in an unfinished hand, with their own cards.
      t.is(reviewed.hand.currentPlayerToAct, 'hero')
      t.false(reviewed.hand.complete)
      t.is(reviewed.state.players[reviewed.state.toActIndex].id, 'hero')
      checked++
    }
  }
  t.true(checked > 60, `${checked} decisions checked`)
})

test('a reviewed decision carries nobody else’s cards, and is the same every time', (t) => {
  let checked = 0
  for (let seed = 1; seed <= 30; seed++) {
    const { record, live, final } = play(seed, TABLES[0])
    const theirs = final.players
      .filter((p) => p.id !== 'hero')
      .flatMap((p) => p.hole.map(cardToString))
    for (const i of live.keys()) {
      const first = JSON.stringify(reviewedDecision(SITTING, record, i)?.hand)
      // The board to come is not in it either: only what was on the table then.
      const later = record.community.slice(live.get(i)!.community.length).map(cardToString)
      for (const card of [...theirs, ...later]) t.false(first.includes(`"${card}"`), card)
      t.is(JSON.stringify(reviewedDecision(SITTING, record, i)?.hand), first)
      checked++
    }
  }
  t.true(checked > 20)
})

test('only the player’s own moves in their own session are offered', (t) => {
  const { record, live } = play(3, TABLES[0])
  const mine = [...live.keys()][0]
  const theirs = record.events.findIndex((e) => e.kind === 'action' && e.playerId !== 'hero')
  const board = record.events.findIndex((e) => e.kind === 'board')
  t.truthy(reviewedDecision(SITTING, record, mine))
  t.is(reviewedDecision(SITTING, record, theirs), null)
  if (board >= 0) t.is(reviewedDecision(SITTING, record, board), null)
  t.is(reviewedDecision(SITTING, record, record.events.length), null)
  // Somebody else's game, where "hero" is them.
  t.is(reviewedDecision({ ...SITTING, owner: { handle: 'x', name: 'X' } }, record, mine), null)
  // A hand that cannot be dealt again faithfully.
  t.is(reviewedDecision(SITTING, { ...record, start: undefined }, mine), null)
  t.is(reviewedDecision(SITTING, { ...record, mystery: true }, mine), null)
})

test('the table context: the venue, the cast’s styles, today’s reads, never the run’s end', (t) => {
  const { record } = play(5, TABLES[0])
  const doris = CAST[0]
  const plenty = { ...emptySeatStats(), handsDealt: 200, vpipHands: 120, pfrHands: 10 }
  const context = reviewContext(SITTING, record, { [doris.id]: { stats: plenty } })
  t.is(context.venue, PUB.name)
  t.is(context.format, 'tournament')
  t.is(context.status, 'playing')
  t.is(context.place, null)
  t.is(context.payout, payoutWords(PUB))
  t.is(context.blindLevel, 1)
  // The hero has no style and no reads; a cast character has both.
  t.deepEqual(context.players.hero, { style: null, reads: [] })
  t.truthy(context.players.ai1.style)
  t.true(context.players.ai1.reads.length > 0)
  // A character with no career record yet has a style and no reads.
  t.truthy(context.players.ai2.style)
  t.deepEqual(context.players.ai2.reads, [])
  // The third level of the blinds, read off the hand's own blinds.
  t.is(reviewContext(SITTING, { ...record, bigBlind: PUB.bigBlind * 3 }).blindLevel, 3)
  // A cash table pays nothing for a place; a table the list does not know says nothing.
  t.like(reviewContext({ ...SITTING, cash: true }, record), { format: 'cash', payout: null })
  const custom = reviewContext({ venueId: 'custom', venueName: 'Kitchen', cash: false }, record)
  t.like(custom, { venue: 'Kitchen', blindLevel: 1, payout: null })
  t.is(custom.players.ai1.style, null)
  // A multiplayer room: people, whatever they are called. No style, no reads, no prizes.
  const room = reviewContext(
    { ...SITTING, room: { code: 'ABCD', kind: 'friends' } as never },
    record,
    { [doris.id]: { stats: plenty } },
  )
  t.deepEqual(room.players.ai1, { style: null, reads: [] })
  t.is(room.payout, null)
})

test('what the player did, as the review’s quick question', (t) => {
  const action = (type: string, amount?: number) =>
    ({ kind: 'action', playerId: 'hero', playerName: 'Hero', type, amount }) as HandEvent
  t.is(playedQuestion(action('call', 80)), 'I called 80 here. Was that a mistake?')
  t.is(playedQuestion(action('raise', 240)), 'I raised to 240 here. Was that a mistake?')
  t.is(playedQuestion(action('bet', 60)), 'I bet 60 here. Was that a mistake?')
  t.is(playedQuestion(action('fold')), 'I folded here. Was that a mistake?')
  t.is(playedQuestion(action('check')), 'I checked here. Was that a mistake?')
  t.is(playedQuestion(action('allin')), 'I went all in here. Was that a mistake?')
  t.is(playedQuestion({ kind: 'board', label: 'Flop', cards: [] }), null)
  t.is(playedQuestion(undefined), null)
})
