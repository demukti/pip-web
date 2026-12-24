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

import { describeHand } from '@/lib/askCoach/hand'
import {
  coachInput,
  coachMessages,
  coachPrefs,
  coachSystem,
  streamCoach,
} from '../live-state/coach.mjs'
import { leadFor } from '../live-state/solver.mjs'
import { build, SPOTS as ALL_SPOTS } from './coachExam/built'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

// The seven postflop spots this harness was written for; the exam asks them all.
const SPOTS = ALL_SPOTS.slice(0, 7)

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
