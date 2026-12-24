import test from 'ava'
import { describeHand } from '@/lib/askCoach/hand'
import { mulberry32 } from '@/lib/poker/cards'
import { applyAction, type HandState, startHand } from '@/lib/poker/engine'

const context = { handNo: 1, heroId: 'hero' }

/** Three seats; with the button on seat 0 the hero is the button, One the small blind, Two the big blind. */
const deal = (buttonIndex = 0, seats = 3) =>
  startHand({
    seats: [
      { id: 'hero', name: 'Hero', stack: 1000 },
      { id: 'ai1', name: 'One', stack: 1000 },
      { id: 'ai2', name: 'Two', stack: 1000 },
    ].slice(0, seats),
    buttonIndex,
    smallBlind: 5,
    bigBlind: 10,
    rng: mulberry32(7),
  })

/** Plays the moves in order, each by whoever is to act. */
const play = (hand: HandState, ...moves: (string | number)[]) => {
  for (const move of moves) {
    hand =
      typeof move === 'number'
        ? applyAction(hand, { type: hand.currentBet > 0 ? 'raise' : 'bet', amount: move })
        : applyAction(hand, { type: move as 'fold' | 'check' | 'call' })
  }
  return hand
}

const line = (hand: HandState) => describeHand(hand, context)!.line

test('a single-raised pot, the hero the raiser in position, checked to on the flop', (t) => {
  const hand = play(deal(), 30, 'fold', 'call', 'check')
  t.deepEqual(line(hand), {
    story: 'Preflop: you (BTN) raised to 30, One (SB) folded, Two (BB) called. Flop: Two checked.',
    preflop: { raises: 1, aggressor: { playerId: 'hero', position: 'BTN', hero: true } },
    lastAggressor: { playerId: 'hero', position: 'BTN', hero: true, street: 'preflop' },
    streetUnbet: true,
    liveOpponents: 1,
    hero: {
      aggressor: true,
      betOn: ['preflop'],
      actsLast: true,
      order: 'On every street from here you act last: after Two (BB).',
      behind: 0,
      facing: null,
    },
  })
})

test('a check-raise after the hero’s own bet, and the initiative changing hands', (t) => {
  const hand = play(deal(), 30, 'fold', 'call', 'check', 40, 120)
  const facts = line(hand)
  t.is(
    facts.story,
    'Preflop: you (BTN) raised to 30, One (SB) folded, Two (BB) called. Flop: Two checked, you bet 40, Two raised to 120.',
  )
  t.deepEqual(facts.lastAggressor, { playerId: 'ai2', position: 'BB', hero: false, street: 'flop' })
  t.false(facts.streetUnbet)
  t.deepEqual(facts.hero, {
    aggressor: false,
    betOn: ['preflop', 'flop'],
    actsLast: true,
    order: 'On every street from here you act last: after Two (BB).',
    behind: 0,
    facing: {
      type: 'check-raise',
      by: { playerId: 'ai2', position: 'BB', hero: false },
      afterYourBet: true,
    },
  })
})

test('a limped pot out of position: no raiser, nobody with the initiative, the hero first to act', (t) => {
  const hand = play(deal(1), 'call', 'call', 'check')
  t.deepEqual(line(hand), {
    story: 'Preflop: One (BTN) limped, Two (SB) limped, you (BB) checked.',
    preflop: { raises: 0, aggressor: null },
    lastAggressor: null,
    streetUnbet: true,
    liveOpponents: 2,
    hero: {
      aggressor: false,
      betOn: [],
      actsLast: false,
      // The blinds act first after the flop and the button last, by name.
      order: 'On every street from here you act after Two (SB), and before One (BTN).',
      behind: 2,
      facing: null,
    },
  })
})

test('a three-bet pot: two raises, the re-raiser’s initiative, and a flop bet the hero did not start', (t) => {
  const hand = play(deal(), 30, 90, 'fold', 'call', 100)
  const facts = line(hand)
  t.is(
    facts.story,
    'Preflop: you (BTN) raised to 30, One (SB) raised to 90, Two (BB) folded, you called. Flop: One bet 100.',
  )
  t.deepEqual(facts.preflop, {
    raises: 2,
    aggressor: { playerId: 'ai1', position: 'SB', hero: false },
  })
  t.deepEqual(facts.hero?.facing, {
    type: 'bet',
    by: { playerId: 'ai1', position: 'SB', hero: false },
    afterYourBet: false,
  })
  t.false(facts.hero?.aggressor)
  t.true(facts.hero?.actsLast)
})

test('a raise over the hero’s bet from a player who had not checked is a raise, not a check-raise', (t) => {
  // The hero in the big blind calls the button's raise, leads the flop, and is raised.
  const hand = play(deal(1), 30, 'fold', 'call', 40, 120)
  const facts = line(hand)
  t.is(
    facts.story,
    'Preflop: One (BTN) raised to 30, Two (SB) folded, you (BB) called. Flop: you bet 40, One raised to 120.',
  )
  t.deepEqual(facts.hero, {
    aggressor: false,
    betOn: ['flop'],
    actsLast: false,
    order: 'On every street from here you act first: before One (BTN).',
    behind: 0,
    facing: {
      type: 'raise',
      by: { playerId: 'ai1', position: 'BTN', hero: false },
      afterYourBet: true,
    },
  })
  t.deepEqual(facts.preflop.aggressor, { playerId: 'ai1', position: 'BTN', hero: false })
})

test('a second barrel: the streets the hero bet, and the turn’s raise as the last aggression', (t) => {
  const hand = play(deal(), 30, 'fold', 'call', 'check', 40, 'call', 'check', 100, 300)
  const facts = line(hand)
  t.deepEqual(facts.hero?.betOn, ['preflop', 'flop', 'turn'])
  t.like(facts.hero?.facing, { type: 'check-raise', afterYourBet: true })
  t.deepEqual(facts.lastAggressor, { playerId: 'ai2', position: 'BB', hero: false, street: 'turn' })
})

test('the hero’s part is null once the hero folds or the hand is over; the story goes on', (t) => {
  const folded = play(deal(), 'fold')
  t.is(line(folded).hero, null)
  t.is(line(folded).story, 'Preflop: you (BTN) folded.')
  const over = play(deal(), 'fold', 'fold')
  t.true(describeHand(over, context)!.complete)
  t.is(line(over).hero, null)
  t.is(line(over).story, 'Preflop: you (BTN) folded, One (SB) folded.')
})

test('heads-up the button acts last after the flop and the big blind does not', (t) => {
  t.true(line(play(deal(0, 2), 'call', 'check')).hero?.actsLast)
  t.false(line(play(deal(1, 2), 'call', 'check')).hero?.actsLast)
})

test('an opponent all in is still a live opponent but no longer one to act after the hero', (t) => {
  // One (SB), short, shoves; Two calls; the hero calls. On the flop One has no decision left.
  const short = startHand({
    seats: [
      { id: 'hero', name: 'Hero', stack: 1000 },
      { id: 'ai1', name: 'One', stack: 300 },
      { id: 'ai2', name: 'Two', stack: 1000 },
    ],
    buttonIndex: 0,
    smallBlind: 5,
    bigBlind: 10,
    rng: mulberry32(7),
  })
  const hand = play(short, 'call', 300, 'call', 'call')
  const facts = line(hand)
  t.is(hand.street, 'flop')
  t.is(hand.players[1].status, 'allin')
  t.is(facts.liveOpponents, 2)
  t.true(facts.hero?.actsLast)
})

test('who still acts after the hero: the players behind on an unbet street, nobody once the bettor is reached', (t) => {
  // Six seats, the hero under the gun. Before the flop everybody is still to act, the big blind's option included.
  const table = startHand({
    seats: ['a', 'b', 'c', 'd', 'e'].map((id) => ({ id, name: id.toUpperCase(), stack: 1000 })),
    buttonIndex: 2,
    smallBlind: 5,
    bigBlind: 10,
    rng: mulberry32(7),
  })
  const hero = {
    ...table,
    players: table.players.map((p) => (p.id === 'a' ? { ...p, id: 'hero' } : p)),
  }
  t.is(line(hero).hero?.behind, 4)
  // The hero raises, c and e call; e (the big blind) checks the flop to the hero, c still behind.
  const flop = play(hero, 30, 'fold', 'call', 'fold', 'call', 'check')
  t.is(flop.street, 'flop')
  t.is(line(flop).hero?.behind, 1)
  t.false(line(flop).hero?.actsLast)
  // c bets, e calls, and the hero is to act with nobody left behind the bet.
  const bet = play(flop, 'check', 50, 'call')
  t.is(line(bet).hero?.behind, 0)
  t.like(line(bet).hero?.facing, { type: 'bet', afterYourBet: false })
  // e checks the turn, the hero is up and c has not acted: one still to act.
  const turn = play(bet, 'call', 'check')
  t.is(turn.street, 'turn')
  t.is(line(turn).hero?.behind, 1)
})

test('a hand with no log tells no story, and nothing in the line looks like a card', (t) => {
  const hand = deal()
  t.is(line({ ...hand, actions: [] }).story, 'Nobody has acted yet.')
  const played = play(deal(), 30, 'call', 'call', 'check', 'check', 40, 'call', 'call')
  const encoded = JSON.stringify(line(played))
  for (const player of played.players) {
    for (const card of player.hole) t.false(encoded.includes(`${card.rank}${card.suit}`))
  }
  for (const card of played.community) t.false(encoded.includes(`${card.rank}${card.suit}`))
  t.notRegex(encoded, /"[2-9TJQKA][cdhs]"/)
})

test('the order after the flop, said before the flop, against the players still to act too', (t) => {
  // Three-handed, the hero on the button and first in: both blinds act before
  // the hero on every later street, whoever calls.
  t.is(line(deal()).hero?.order, 'After the flop you act last: after One (SB) and Two (BB).')
  // The hero in the big blind, the button and small blind limped in: the small
  // blind acts first after the flop, the button last.
  t.is(
    line(play(deal(1), 'call', 'call')).hero?.order,
    'After the flop you act after Two (SB), and before One (BTN).',
  )
})
