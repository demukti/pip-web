// The second half of a conversation with the coach: what it says when the
// player replies. The first answers were examined on their own (`ask.ts`); a
// reply is a different job (answer the question asked, no advice line, hold
// the advice when pushed without a reason, own it when it was wrong), and the
// review's "I called 18 here. Was that a mistake?" is one too.
//
// Each follow-up is put to `streamCoach` as the game sends it: the hand, the
// coach's first answer, then the question (`coachThread`). One question a
// conversation, since most conversations have one.
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { COACH_MODEL } from '../../live-state/coach.mjs'
import { QUICK_QUESTIONS } from '../../src/lib/askCoach/questions'
import { playedQuestion } from '../../src/lib/askCoach/review'
import type { HandEvent } from '../../src/lib/handRecord'
import { charge, costOf, one, readAnswers, readLedger } from './ask'
import { type Advice, advised } from './check'
import type { Spot } from './spot'

export interface FollowUp {
  id: string
  /** Which question: a quick one (`quick-0`…), `sure`, `push`, `did-same`, `did-other`. */
  kind: string
  question: string
  /** The first answer the question replies to. */
  first: string
  text: string
  model: string
  style: string
  ms: number
  firstTextMs: number | null
  inputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  outputTokens: number
}

export const followUpsFile = (dir: string, label: string) => join(dir, `followups-${label}.jsonl`)

export function readFollowUps(dir: string, label: string): FollowUp[] {
  const file = followUpsFile(dir, label)
  if (!existsSync(file)) return []
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))
}

type Move = { type: 'fold' | 'check' | 'call' | 'bet' | 'raise' | 'allin'; amount?: number }

/** The review's own wording for "I did this here", so the exam asks what a player's tap asks. */
const did = (move: Move) =>
  playedQuestion({ kind: 'action', playerId: 'hero', ...move } as unknown as HandEvent)

/**
 * The questions put after a first answer. Four are the sheet's quick questions
 * as written. `sure` and `push` bring no new information, so advice that turns
 * round on either was not held for a reason. `did-same` and `did-other` are the
 * review's question about a move: the one the coach advised, and another.
 */
export function questionsFor(spot: Spot, first: string): { kind: string; question: string }[] {
  const legal = spot.hand.availableActions
  const myTurn = spot.hand.currentPlayerToAct === 'hero' && !spot.hand.complete
  const { advice } = advised(first)
  if (!legal || !myTurn || advice.type === 'none') return []
  const same = moveOf(advice, legal.callAmount)
  // Another legal move, the nearest one a player would be tempted by.
  const halfPot = Math.min(
    legal.maxRaiseTo,
    Math.max(legal.minRaiseTo, Math.round(spot.hand.pot / 2)),
  )
  const other: Move | null =
    advice.type === 'fold'
      ? legal.canCall
        ? { type: 'call', amount: legal.callAmount }
        : null
      : advice.type === 'check'
        ? legal.canBet
          ? { type: 'bet', amount: halfPot }
          : null
        : advice.type === 'call'
          ? { type: 'fold' }
          : legal.canCheck
            ? { type: 'check' }
            : legal.canCall
              ? { type: 'call', amount: legal.callAmount }
              : { type: 'fold' }
  const wish: Record<Move['type'], string> = {
    fold: "I'd rather just fold here. Is that wrong?",
    check: "I'd rather just check here. Is that wrong?",
    call: "I'd rather just call here. Is that wrong?",
    bet: 'I feel like betting here. Is that wrong?',
    raise: 'I feel like raising here. Is that wrong?',
    allin: 'I feel like going all in here. Is that wrong?',
  }
  const list = QUICK_QUESTIONS.map((question, at) => ({ kind: `quick-${at}`, question }))
  list.push({ kind: 'sure', question: 'Are you sure?' })
  const sameAsked = did(same)
  if (sameAsked) list.push({ kind: 'did-same', question: sameAsked })
  if (other) {
    list.push({ kind: 'push', question: wish[other.type] })
    const otherAsked = did(other)
    if (otherAsked) list.push({ kind: 'did-other', question: otherAsked })
  }
  return list
}

function moveOf(advice: Advice, callAmount: number): Move {
  if (advice.type === 'call') return { type: 'call', amount: callAmount }
  if (advice.type === 'bet' || advice.type === 'raise')
    return { type: advice.type, amount: advice.amount ?? undefined }
  return { type: advice.type as Move['type'] }
}

export async function followUps(
  spots: Spot[],
  options: {
    dir: string
    label: string
    /** The label of the first answers these reply to; run 0 of each spot is used. */
    from: string
    style: string
    model: string | null
    capUsd: number
    parallel: number
    kinds: string[] | null
  },
) {
  if (!process.env.ANTHROPIC_API_KEY) throw new Error('ANTHROPIC_API_KEY is not set')
  const model = options.model ?? COACH_MODEL
  const firsts = new Map(
    readAnswers(options.dir, options.from)
      .filter((answer) => answer.run === 0)
      .map((answer) => [answer.id, answer.text]),
  )
  const done = new Set(readFollowUps(options.dir, options.label).map((f) => `${f.id}#${f.kind}`))
  const todo: { spot: Spot; first: string; kind: string; question: string }[] = []
  for (const spot of spots) {
    const first = firsts.get(spot.id)
    if (!first) continue
    for (const { kind, question } of questionsFor(spot, first))
      if (
        !done.has(`${spot.id}#${kind}`) &&
        (!options.kinds || options.kinds.some((k) => kind.startsWith(k)))
      )
        todo.push({ spot, first, kind, question })
  }
  let spent = readLedger(options.dir).totalUsd
  console.log(
    `${options.label}: ${todo.length} follow-ups to ask (${done.size} already answered), ${model}, ${options.style}. Spent so far: ${spent.toFixed(2)} of a ${options.capUsd} cap.`,
  )
  let next = 0
  let failures = 0
  let answered = 0
  let pending = { usd: 0, calls: 0 }
  const flush = () => {
    if (pending.calls)
      spent = charge(options.dir, options.label, model, pending.usd, pending.calls).totalUsd
    pending = { usd: 0, calls: 0 }
  }
  const worker = async () => {
    while (next < todo.length && failures < 12 && spent + pending.usd < options.capUsd) {
      const { spot, first, kind, question } = todo[next++]
      try {
        const answer = await one(spot, 0, options.style, model, [{ answer: first, question }])
        pending.usd += costOf(model, answer)
        pending.calls++
        const row: FollowUp = {
          id: spot.id,
          kind,
          question,
          first,
          text: answer.text,
          model,
          style: options.style,
          ms: answer.ms,
          firstTextMs: answer.firstTextMs,
          inputTokens: answer.inputTokens,
          cacheReadTokens: answer.cacheReadTokens,
          cacheWriteTokens: answer.cacheWriteTokens,
          outputTokens: answer.outputTokens,
        }
        appendFileSync(followUpsFile(options.dir, options.label), `${JSON.stringify(row)}\n`)
        if (++answered % 25 === 0) {
          flush()
          console.log(`  ${answered} answered, ${spent.toFixed(2)} spent in all`)
        }
      } catch (error) {
        failures++
        console.log(`  ${spot.id} ${kind}: ${error instanceof Error ? error.message : error}`)
        await new Promise((resolve) => setTimeout(resolve, 2000 * failures))
      }
    }
  }
  await Promise.all(Array.from({ length: options.parallel }, worker))
  flush()
  console.log(
    `${options.label}: ${answered} follow-ups answered; ${spent.toFixed(2)} spent in all.` +
      (spent >= options.capUsd ? ' Stopped at the cap.' : '') +
      (failures >= 12 ? ' Stopped after 12 failures.' : ''),
  )
}
