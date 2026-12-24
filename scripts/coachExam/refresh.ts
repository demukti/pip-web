// The game's own deal is not seeded (the store draws its cards itself), so the
// hands `dealSpots` deals differ every time it runs. A before-and-after needs
// the same hands: this brings a stored spot up to date instead, by filling in
// the facts added to the description since it was dealt, with the functions the
// game itself uses, from what the stored description already holds.
import { VENUES } from '@/config/venues'
import { outs } from '@/lib/askCoach/board'
import {
  type CoachHand,
  depthFacts,
  holeWords,
  payoutWords,
  showdownWords,
} from '@/lib/askCoach/hand'
import { orderWords } from '@/lib/askCoach/line'
import { cardFromString } from '@/lib/poker/cards'
import type { HandState } from '@/lib/poker/engine'
import type { Spot } from './spot'

/** The stored description with today's facts: depth, order, the cards in words, the prizes, the outs. */
export function refresh(spot: Spot): Spot {
  const described = spot.hand
  const hero = described.hero
  if (!hero) return spot
  // As much of the engine's hand as those facts read.
  const players = described.players.map((player) => ({
    id: player.playerId,
    name: player.name,
    stack: player.stack,
    status: player.status,
    committedThisStreet: player.committedThisStreet,
    committedThisHand: player.committedThisHand,
    hole: player.playerId === hero.playerId ? hero.holeCards.map(cardFromString) : [],
  }))
  const hand = {
    players,
    buttonIndex: Math.max(
      0,
      players.findIndex((player) => player.id === described.buttonPlayerId),
    ),
    street: described.street,
    bigBlind: described.bigBlind,
  } as unknown as HandState
  const me = hand.players.find((player) => player.id === hero.playerId)
  if (!me) return spot
  const positions = new Map(
    described.players.flatMap((player) =>
      player.position ? [[player.playerId, player.position] as [string, string]] : [],
    ),
  )
  const turn = !described.complete && described.currentPlayerToAct === hero.playerId
  const board = described.communityCards.map(cardFromString)
  const firstIn = !!hero.firstIn && (hero.toCall ?? 0) > 0
  const venue = VENUES.find((each) => each.name === described.table?.venue)
  const table = described.table
  const next: CoachHand = {
    ...described,
    hero: {
      ...hero,
      holeWords: described.variant === 'holdem' ? holeWords(me.hole) : null,
      depth: turn ? depthFacts(hand, me, hero.toCall, described.pot) : null,
      potOdds: firstIn ? null : hero.potOdds,
      outs: hero.outs ? outs(me.hole, board) : hero.outs,
      showdown: showdownWords(hero.beatenBy),
    },
    line: {
      ...described.line,
      hero: described.line.hero
        ? { ...described.line.hero, order: orderWords(hand, hero.playerId, positions) }
        : null,
    },
    table: table
      ? {
          ...table,
          payout: table.format === 'tournament' ? payoutWords(venue ?? { prize: 1 }) : null,
        }
      : null,
    brief: firstIn
      ? described.brief.replace(
          /Your turn: (\d+) to call, pot odds \d+%\./,
          'Your turn: first in, $1 to limp.',
        )
      : described.brief,
  }
  return { ...spot, hand: next }
}
