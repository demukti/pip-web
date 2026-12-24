'use client'

import { type ReactNode, useMemo, useRef, useState } from 'react'
import { AskCoachButton, AskCoachCard } from '@/components/table/AskCoach'
import { type CoachScope, CoachScopeContext } from '@/components/table/coachScope'
import type { CoachHand } from '@/lib/askCoach/hand'
import { playedQuestion, reviewableState, reviewedDecision } from '@/lib/askCoach/review'
import { AskCoachSession } from '@/lib/askCoach/session'
import type { HandRecord } from '@/lib/handRecord'
import type { ReviewSession } from '@/lib/review/session'
import { useProfile } from '@/store/profile'

/*
 * The coach in the review (docs/ask-coach.md, "On a reviewed hand"). On a move
 * of your own the bulb sits in the corner of your panel, where it is at the
 * table, and asks the coach what it would have done there: the same question,
 * the same card and the same conversation as live, about the hand as it stood
 * before you moved. What you then did leads the sheet's quick questions.
 *
 * `ReviewTable` is upstream's, so everything lives here and it takes two
 * nodes: the button for the panel's corner and the card for over your row.
 * Both are null on any other step, in somebody else's game, and on a hand
 * that cannot be dealt again faithfully.
 */

/**
 * A key pressed in the coach's conversation (its text box, its list of quick
 * questions) is the coach's: the review's Space, arrows, j and k would walk
 * the hand away behind it, and the answer with it.
 */
export const keysAreTheCoachs = (target: EventTarget | null) =>
  target instanceof Element &&
  target.closest('textarea, input, [role="dialog"], [role="menu"]') !== null

/** A move's place in the session, as the one number a conversation is kept under. */
const keyOf = (handIndex: number, eventIndex: number) => handIndex * 1000 + eventIndex

export function useReviewCoach(
  session: ReviewSession,
  handIndex: number,
  record: HandRecord | undefined,
  /** The move on screen: the event the step has just played. */
  eventIndex: number,
  /** A shared hand or a plain playback: no coach. */
  off: boolean,
): { button: ReactNode; card: ReactNode } {
  // The hand is described when the player asks, not on every step: the
  // estimate behind it is a few hundred dealt boards.
  const describe = useRef<() => CoachHand | null>(() => null)
  const [coach] = useState(
    () => new AskCoachSession(undefined, undefined, () => describe.current()),
  )

  const state = useMemo(
    () => (off || !record ? null : reviewableState(session, record, eventIndex)),
    [off, session, record, eventIndex],
  )
  describe.current = () =>
    state && record
      ? (reviewedDecision(session, record, eventIndex, useProfile.getState().castRecords)?.hand ??
        null)
      : null

  const question = playedQuestion(record?.events[eventIndex])
  const scope = useMemo<CoachScope | null>(
    () => (state ? { session: coach, reviewed: { state, question } } : null),
    [coach, state, question],
  )
  if (!scope) return { button: null, card: null }
  const key = keyOf(handIndex, eventIndex)
  return {
    button: (
      <CoachScopeContext.Provider value={scope}>
        <AskCoachButton hand={key} />
      </CoachScopeContext.Provider>
    ),
    card: (
      <CoachScopeContext.Provider value={scope}>
        <AskCoachCard hand={key} />
      </CoachScopeContext.Provider>
    ),
  }
}
