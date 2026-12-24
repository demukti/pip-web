// What an answer can be held to without a judge: the advice is a legal action,
// it is one of the plays the charts left, it is the same advice each time the
// same hand is asked, it keeps to the length the player set, and it reads as
// one coach talking (no field names, no currency, no markdown). Whether the
// advice is good poker is the judges' question, not this file's.
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { type Answer, readAnswers } from './ask'
import type { Spot } from './spot'

export interface Advice {
  type: 'fold' | 'check' | 'call' | 'bet' | 'raise' | 'allin' | 'none'
  amount: number | null
}

const ACTION = /^(fold|check|call|bet|raise|re-raise|all[ -]in|shove|move all in|limp)\b(.*)$/i

/** The play a line of advice names, or `none` when it names no action. */
export function adviceOf(line: string): Advice {
  const found = line.trim().match(ACTION)
  if (!found) return { type: 'none', amount: null }
  const word = found[1].toLowerCase()
  // The size is the first number in the line's first sentence: "Raise to 170.", "Bet 300 as a bluff."
  const size = found[2].split(/[.!?](\s|$)/)[0].match(/\d[\d,]*/)
  const amount = size ? Number(size[0].replace(/,/g, '')) : null
  const type =
    word === 'limp'
      ? 'call'
      : word === 're-raise'
        ? 'raise'
        : word.startsWith('all') || word === 'shove' || word.startsWith('move')
          ? 'allin'
          : (word as Advice['type'])
  return { type, amount }
}

/**
 * The advice an answer gives. Where the service's line left a choice ("Limp or
 * fold."), the pick is the line under it.
 */
export function advised(text: string): { advice: Advice; choice: boolean } {
  const lines = text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  const first = lines[0] ?? ''
  const choice = /\bor\b/i.test(first) && first.length < 40
  if (!choice) return { advice: adviceOf(first), choice }
  // The pick opens the next line, sometimes with the reason after it on the same line.
  return { advice: adviceOf(lines[1] ?? ''), choice }
}

/** Why the advice is not a legal action in this hand, or null. */
function illegal(spot: Spot, advice: Advice): string | null {
  const legal = spot.hand.availableActions
  if (!legal) return null
  const me = spot.hand.players.find((player) => player.playerId === 'hero')
  const allIn = (me?.stack ?? 0) + (me?.committedThisStreet ?? 0)
  const { type, amount } = advice
  if (type === 'none') return 'no action named'
  if (type === 'fold') return legal.canCheck ? 'folds when a check is free' : null
  if (type === 'check') return legal.canCheck ? null : 'checks when there is a bet to call'
  if (type === 'call') {
    if (!legal.canCall) return 'calls when there is nothing to call'
    return amount !== null && amount !== legal.callAmount
      ? `calls ${amount}, the call is ${legal.callAmount}`
      : null
  }
  if (type === 'allin') {
    if (
      !legal.canRaise &&
      !legal.canBet &&
      !(legal.canCall && legal.callAmount >= (me?.stack ?? 0))
    )
      return 'moves all in when no raise is possible'
    return amount !== null && amount !== legal.maxRaiseTo && amount !== allIn
      ? `all in for ${amount}, all in is ${legal.maxRaiseTo}`
      : null
  }
  if (type === 'bet' && !legal.canBet)
    return legal.canRaise ? 'says bet where it is a raise' : 'bets when no bet is possible'
  if (type === 'raise' && !legal.canRaise)
    return legal.canBet ? 'says raise where it is a bet' : 'raises when no raise is possible'
  if (amount === null) return `${type} with no size`
  if (amount < legal.minRaiseTo) return `${type} to ${amount}, the least is ${legal.minRaiseTo}`
  if (amount > legal.maxRaiseTo) return `${type} to ${amount}, the most is ${legal.maxRaiseTo}`
  return null
}

const LIMITS: Record<string, number> = { short: 1, standard: 3, teach: 6 }

/** Sentences after the advice line (and after the pick, where there was a choice). */
function sentences(text: string, choice: boolean): number {
  const lines = text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  let body = lines.slice(1).join(' ')
  if (choice) body = body.replace(/^[^.!?]*[.!?]\s*/, '')
  // A decimal point or an abbreviation is not the end of a sentence.
  return body.split(/(?<=[.!?])\s+(?=[A-Z"“(])/).filter((part) => part.trim()).length
}

const LEAKS: [RegExp, string][] = [
  [
    /\b(solver|shown|verdict|beatenBy|firstIn|callChart|shoveChart|potOdds|toCall|madeHand)\b/,
    'a field name',
  ],
  [
    /\b(snapshot|the data|the rules|the system|by default|the default)\b/i,
    'how the message is built',
  ],
  [/\bno (entry|answer)\b/i, 'says a chart has no entry'],
  [/[$€£]/, 'a currency sign'],
  [/\bHero\b/, 'calls the player "Hero"'],
  [/(^|\n)\s*([#*-] |\d+\. )|\*\*/, 'markdown'],
  [/\b(as advised|as shown|i agree|that is right|good advice)\b/i, 'a second voice'],
]

/** The same play: the same kind of action, and for a bet or raise a size within a quarter. */
const same = (a: Advice, b: Advice) =>
  a.type === b.type &&
  (a.amount === null ||
    b.amount === null ||
    Math.abs(a.amount - b.amount) <= 0.25 * Math.max(a.amount, b.amount))

export function check(spots: Spot[], options: { dir: string; label: string; style: string }) {
  const answers = readAnswers(options.dir, options.label)
  const bySpot = new Map<string, Answer[]>()
  for (const answer of answers) bySpot.set(answer.id, [...(bySpot.get(answer.id) ?? []), answer])
  const limit = LIMITS[options.style] ?? 3
  const rows = []
  const counts = {
    spots: 0,
    answers: 0,
    illegal: 0,
    offChart: 0,
    unstable: 0,
    long: 0,
    leaks: 0,
    advised: 0,
  }
  for (const spot of spots) {
    const mine = (bySpot.get(spot.id) ?? []).sort((a, b) => a.run - b.run)
    if (mine.length === 0) continue
    counts.spots++
    const myTurn = spot.hand.currentPlayerToAct === 'hero' && !spot.hand.complete
    const problems: string[] = []
    const plays: Advice[] = []
    for (const answer of mine) {
      counts.answers++
      const { advice, choice } = advised(answer.text)
      plays.push(advice)
      if (!myTurn) {
        if (advice.type !== 'none') {
          counts.advised++
          problems.push(`run ${answer.run}: advises an action when it is not the player's turn`)
        }
      } else {
        const why = illegal(spot, advice)
        if (why) {
          counts.illegal++
          problems.push(`run ${answer.run}: ${why}`)
        }
        if (choice && spot.lead) {
          // The pick has to be one of the two plays the line named.
          const options = spot.lead.replace(/\.$/, '').split(/ or /i).map(adviceOf)
          if (!options.some((option) => option.type === advice.type)) {
            counts.offChart++
            problems.push(`run ${answer.run}: picks ${advice.type}, the charts left "${spot.lead}"`)
          }
        }
      }
      const count = sentences(answer.text, choice)
      if (myTurn && count > limit) {
        counts.long++
        problems.push(`run ${answer.run}: ${count} sentences, the length allows ${limit}`)
      }
      for (const [pattern, what] of LEAKS)
        if (pattern.test(answer.text)) {
          counts.leaks++
          problems.push(`run ${answer.run}: ${what}`)
        }
    }
    const stable = plays.every((play) => same(play, plays[0]))
    if (myTurn && !stable) {
      counts.unstable++
      problems.push(
        `not the same advice each time: ${plays.map((p) => `${p.type}${p.amount ? ` ${p.amount}` : ''}`).join(' | ')}`,
      )
    }
    rows.push({
      id: spot.id,
      category: spot.category,
      lead: spot.lead,
      plays: plays.map((p) => `${p.type}${p.amount ? ` ${p.amount}` : ''}`),
      stable,
      actual: spot.actual
        ? `${spot.actual.type}${spot.actual.to ? ` ${spot.actual.to}` : ''}`
        : null,
      problems,
    })
  }
  writeFileSync(
    join(options.dir, `checks-${options.label}.json`),
    `${JSON.stringify(rows, null, 1)}\n`,
  )
  console.log(`${options.label}: ${counts.answers} answers on ${counts.spots} spots`)
  console.log(`  not a legal action:            ${counts.illegal} answers`)
  console.log(`  outside the charts' choice:    ${counts.offChart} answers`)
  console.log(`  advice when not the turn:      ${counts.advised} answers`)
  console.log(`  over the length:               ${counts.long} answers`)
  console.log(`  field names, currency, etc.:   ${counts.leaks} answers`)
  console.log(`  not the same advice each time: ${counts.unstable} spots`)
  const flagged = rows.filter((row) => row.problems.length)
  for (const row of flagged.slice(0, 40))
    console.log(`  - ${row.id} [${row.category}]: ${row.problems.join('; ')}`)
  if (flagged.length > 40)
    console.log(`  … and ${flagged.length - 40} more in checks-${options.label}.json`)
}
