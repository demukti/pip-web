'use client'

import { createContext, useContext } from 'react'
import { type AskCoachSession, askCoach } from '@/lib/askCoach/session'
import type { HandState } from '@/lib/poker/engine'

/**
 * Which conversation the coach's button, card and sheet speak for. At the live
 * table it is the one conversation about the hand being played (`askCoach`),
 * and nothing provides this. The review provides its own for a hand already
 * played (`components/review/ReviewCoach.tsx`): a conversation of its own, the
 * hand as it stood before the move, and what the player then did.
 */
export interface CoachScope {
  session: AskCoachSession
  reviewed?: {
    /** The hand when the player was to act: what the sheet pins at its top. */
    state: HandState
    /** "I called 80 here. Was that a mistake?": the first quick question. */
    question: string | null
  }
}

export const CoachScopeContext = createContext<CoachScope>({ session: askCoach })
export const useCoachScope = () => useContext(CoachScopeContext)
