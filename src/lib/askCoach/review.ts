// A decision from a hand already played, as the coach is told a live one.
//
// The review (docs/review.md) keeps every hand of a session as a record, and
// `stateBefore` deals one again through the engine up to any move. That state
// is what the live table holds when the player is to act, so `describeHand`
// takes it as it is and the coach answers "what should I do here?" about a
// hand from last night exactly as it does at the table. No second store of
// hands and no second description: upstream's record, the coach's own words.
//
// What a record does not hold is filled in here, and said plainly:
// - the equity shown at the time: estimated again, seeded so that the same
//   decision always describes the same (a follow-up sends the hand again only
//   when it changed, `session.ts`);
// - an opponent's style: the cast character's at this venue, in their usual
//   form (the form of the night is not recorded);
// - the reads: the career record as it stands today, which has later hands in
//   it. The bots do not change, so a longer count is a better read of the same
//   player, not a different one;
// - the run's status: always "playing". The session's end ("busted") would
//   have the coach say the run is over in place of advice.

import { LEVEL_MULTIPLIERS } from '@/config/blinds'
import { CAST, profileFor } from '@/config/cast'
import { styleFor } from '@/config/opponents'
import { venueById } from '@/config/venues'
import type { HandEvent, HandRecord } from '@/lib/handRecord'
import { mulberry32 } from '@/lib/poker/cards'
import type { HandState } from '@/lib/poker/engine'
import { heroEquity } from '@/lib/poker/heroEquity'
import { deriveReads, type SeatStats } from '@/lib/reads'
import { HERO_ID } from '@/lib/review/handState'
import { stateBefore } from '@/lib/review/seenMove'
import type { ReviewSession } from '@/lib/review/session'
import { type CoachHand, describeHand, payoutWords, readLine, type TableContext } from './hand'

/** The career records the reads come from: `castRecords` in the profile. */
type Careers = Record<string, { stats: Partial<SeatStats> } | undefined>

/** The parts of a session the coach's table context is made from. */
type Sitting = Pick<ReviewSession, 'venueId' | 'venueName' | 'cash' | 'owner' | 'room'>

/** The table as the coach is told it, for a hand out of `session`. */
export function reviewContext(
  session: Sitting,
  record: HandRecord,
  careers: Careers = {},
): TableContext {
  // A table built by the player or filled with picked bots has a placeholder in
  // the venue list that nothing plays (no blinds): it says nothing of this table.
  const listed = venueById(session.venueId)
  // Nor does the list speak for a multiplayer room: the seats there are people,
  // whatever their names, and the room pays by its own rules.
  const venue = listed?.bigBlind && !session.room ? listed : undefined
  const level = venue
    ? (LEVEL_MULTIPLIERS as readonly number[]).indexOf(record.bigBlind / venue.bigBlind)
    : -1
  return {
    venue: session.venueName,
    format: session.cash ? 'cash' : 'tournament',
    blindLevel: level + 1 || 1,
    status: 'playing',
    place: null,
    scoreHands: null,
    // A table the venue list does not know says nothing of prizes.
    payout: session.cash || !venue ? null : payoutWords(venue),
    players: Object.fromEntries(
      (record.seats ?? []).map((seat) => {
        const character =
          seat.id === HERO_ID || !venue ? null : CAST.find((each) => each.name === seat.name)
        const style = venue && character ? styleFor(profileFor(venue, character)) : null
        const reads = character ? deriveReads(careers[character.id]?.stats) : null
        return [seat.id, { style, reads: reads?.map(readLine) ?? [] }]
      }),
    ),
  }
}

/**
 * The hand as it stood before the player's own move at `eventIndex` of
 * `record`. Null when the move is not the player's, the session is somebody
 * else's, or the hand cannot be dealt again faithfully (`stateBefore`): the
 * coach is not offered then.
 */
export function reviewableState(
  session: Sitting,
  record: HandRecord,
  eventIndex: number,
): HandState | null {
  if (session.owner) return null
  const event = record.events[eventIndex]
  if (event?.kind !== 'action' || event.playerId !== HERO_ID) return null
  const state = stateBefore(record, eventIndex)
  return state?.variant === 'holdem' ? state : null
}

/** That decision as the coach is told it, with the state it was read from. */
export function reviewedDecision(
  session: Sitting,
  record: HandRecord,
  eventIndex: number,
  careers: Careers = {},
): { hand: CoachHand; state: HandState } | null {
  const state = reviewableState(session, record, eventIndex)
  if (!state) return null
  const hand = describeHand(state, {
    handNo: record.handNo,
    heroId: HERO_ID,
    displayedEquity: heroEquity(state, HERO_ID, mulberry32(record.handNo * 1000 + eventIndex)),
    table: reviewContext(session, record, careers),
  })
  return hand && { hand, state }
}

/**
 * What the player did, as a question to the coach: the review's own quick
 * question. The first answer is given without it, so the advice is the coach's
 * own and not a comment on the move.
 */
export function playedQuestion(event: HandEvent | undefined): string | null {
  if (event?.kind !== 'action') return null
  const did = {
    fold: 'folded',
    check: 'checked',
    call: `called ${event.amount ?? ''}`.trim(),
    bet: `bet ${event.amount ?? ''}`.trim(),
    raise: `raised to ${event.amount ?? ''}`.trim(),
    allin: 'went all in',
    draw: null,
  }[event.type]
  return did ? `I ${did} here. Was that a mistake?` : null
}
