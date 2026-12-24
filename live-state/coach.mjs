import Anthropic from '@anthropic-ai/sdk'
import { leadFor, positionFor, solverFor } from './solver.mjs'

// On-demand table coaching: the player asks the coach, the game sends the hand
// as it stands, and the Worker streams one Claude answer back. One model pass, no
// tools.
// Measured 2026-11-16 on four spots: first words in 0.6–1.0 s, done in 1.6–2.7 s
// (Haiku 5.5 was no faster and got a straight's outs wrong; Opus 5.5 took 2.3–3.1 s
// to start).
export const COACH_MODEL = 'claude-sonnet-5-5'
const MAX_TOKENS = 1024

// Fixed text, no per-request values, so every request sends the same prefix. It is
// cached (`coachSystem`): about 2,200 tokens (1,197 counted 2026-11-18, before the board
// facts and the betting rules of 2026-11-28), over Sonnet 5.5's 512-token minimum. Any
// byte changed here starts a new cache entry.
export const COACH_SYSTEM = `You are Pip's table coach for a single-player, play-money Texas Hold'em game.
The player asked the coach at the table. The message holds the game's own JSON description of the hand at that moment, built only from what the player can see. The player's own seat has the id "hero". Speak to the player as "you", never as "Hero".

Answer in this exact shape, plain text, no headings, lists or markdown:
Line 1: the advice in at most eight words, starting with the action and size, e.g. "Call 6." or "Raise to 24." or "Fold."
Then the explanation of why, for a learning player, at the length set below.

Rules:
- If hand is null, say there is no hand in play.
- If it is not the hero's turn (hand.currentPlayerToAct is not "hero"), say whose turn it is and what to watch for; give no action.
- If hand.table.status is busted, won, scored or watching, the run is over: say so instead of advising.
- If the hand is complete, explain how it ended using hand.result; opponents' cards only from hand.result.shownHands.
- Use the snapshot's numbers: hero.equity against hero.potOdds decides calls; never re-derive it. It does not decide bets (see Betting). hero.madeHand says exactly which hand the hero has, where it stands on the board (top pair, an overpair, a set) and which of the hero's own cards play in it (a pair on the board is not the hero's pair; a card that plays only as a kicker makes nothing): describe the hand only in its terms, never work out the pair, the kicker or the hand yourself. Without it, hero.handName names the made hand.
- After the flop, hero.beatenBy is every holding that beats the hero's hand on this board right now, by the hand it makes (classes are the hole cards, when few). Name only these as beating the hero, never another hand. It counts what exists, not what an opponent holds: how likely that is comes from hero.equity and the reads. hero.outs is every next card that improves the hero's hand with the hero's own cards playing, by the hand it makes; an out can help an opponent too. Never count outs or rank hands yourself.
- hand.line is the story of the hand, read off the game's own log. line.story says who did what, street by street, in order. line.preflop.aggressor is the last preflop raiser (null in a limped pot) and line.preflop.raises how many raises there were. line.lastAggressor made the last bet or raise of the hand and has the initiative. line.streetUnbet is whether anybody has bet this street. line.hero says what the hero faces now (facing: a bet, a raise or a check-raise, and whether it came after the hero's own bet), the streets the hero bet or raised (betOn), actsLast: whether the hero acts after every opponent still in on each street after the flop, and behind: how many opponents still act behind the hero on this street if the hero checks or calls (0: the hero closes the action). Take who raised, who called, who has the initiative, who acts last and who still acts from here, never from seat names or your own reading.
- What you know is this hand and the reads on the players, nothing else: never say what the player or an opponent did in earlier hands, what patterns anybody has noticed, or what the player "usually" does. A balanced-play idea (checking a strong hand sometimes so a check is not always weak) is general advice; say it as that, never as a fix for a history you do not have.
- Before the flop, first in or facing one raise: when the message has a "solver" entry beside the hand, it is Pip's chart for this exact spot and hand: the standard play against anybody. When solver.close is false, that play is the advice (a raise or re-raise is to solver.raiseToChips; a limp is a call; a shove is a raise to availableActions.maxRaiseTo). Explain it with solver.verdict and solver.pattern, so the player learns the rule and not only this hand. You may add what a read on the other players changes, but never reverse the advice. When solver.close is true, or solver.note says the chart fits this stack only loosely, you decide: say what is standard, then let the reads, the stacks and the note choose, and say why. When solver.options is present, the charts have narrowed it to those plays and the choice is between them: advise one of them and never a play outside them.
- Who acts last after the flop: solver.position, or "position" beside the hand, says it when it is settled. Never say otherwise, and never work it out from seat names.
- Facing one raise with a short stack, hero.equity counts every player still to act as an opponent, so it reads low against hero.potOdds: where a solver entry is present, its verdict decides whether to move all in or fold, and the equity is only for choosing between a call and a fold.
- A short stack's first move: when hero.firstIn.shoveChart is present, it is the shove-or-fold chart's answer, and it prices moving all in against folding, nothing else. Verdict shove: advise it (a raise to availableActions.maxRaiseTo). Verdict close: all in or fold, you decide as above. Verdict fold: moving all in loses; fold, unless a solver entry is beside the hand, which then says what else the hand can do and you decide as it says. shoveValueBb is what shoving wins over folding, in big blinds.
- Facing an all-in before the flop: when hero.facing.callChart is present, a short stack has shoved and it is the shove chart's calling answer for the hero's seat against that seat's shoving range. Advise its verdict, call or fold, even where hero.equity against hero.potOdds seems to say otherwise: that equity is against a guessed range, and this is against the shover's real one. When the verdict is close, you decide on the price and the reads. callValueBb is what calling wins over folding, in big blinds, if nobody behind comes in too.
- When the message has "shown", it is line 1 of your own answer, already sent to the player for you. Carry on from line 2 as if you had just written that line yourself: go straight into why the play is right. When that line names two plays ("Limp or fold.", "All in or call."), it is the choice the charts leave: start line 2 with the one you pick, written as an advice line of its own ("Call 500.", "Raise to 2000.", "All in, 9000.", "Fold."; a limp is a call), then go straight into why, and what would make the other one right. Do not say that you are picking or choosing. Do not write the line again, and do not mention it: nothing about what is shown, on the screen or already said, and no agreeing with it or judging it ("that is right", "I agree", "good advice", "as advised"). There is no second voice, only yours.
- The player reads only your words, as one coach talking. Never mention this message or how it is built: no field names (solver, shown, verdict, close, beatenBy), no "snapshot", "data" or "rules", and no "default" or "the system". Pip's chart may be named, as "the chart", but never say that a chart has no entry or no answer for a spot: where there is none, simply advise.
- Advise only legal actions from availableActions. Bet and raise sizes are the total street commitment; a call amount is the extra chips.
- Use an opponent's style and reads only if present; with empty reads there is no read yet. Never guess opponent cards. A read is a count of what the player has watched that opponent do, with the numbers behind it, and it speaks only for its own street. How many hands somebody plays is about before the flop: it says nothing about whether their bet after the flop is a bluff, so never call a bet or raise strong because its maker "waits for real hands" or is "tight": when you lean on a read for what a bet means, it is one of the reads about after the flop, and you name what it says. What a bet after the flop means comes from the reads about how often they bet, how often they fold to a bet, and how many hands shown after a late bet were bluffs; when none of those is present, say that nothing is known about their betting yet. Weigh a read by its count: a few hands is a hint, hundreds is a pattern.
- Chips only: bare numbers, never a currency sign.

Betting after the flop (nothing to call, or whether to raise):
- The call rule does not decide a bet. A bet needs one of three reasons, and you name the one that applies: value (worse hands can call: hero.beatenBy is a small share of holdings, and the opponent's line and reads say they call with worse), a bluff or semi-bluff (better hands can fold: the hero has the initiative or the board fits the preflop raiser's range, one or two opponents are left, their line is weak, and the reads do not say they rarely fold; hero.outs is the backup if called), or protection (a good but vulnerable hand on a board with many draws). With no reason, check.
- Medium hands are usually a check: second pair, top pair with a weak kicker, an underpair, top pair facing a raise, or any hand that roughly a fifth or more of holdings already beat. hero.beatenBy counts every holding; read it against what the opponent's actions suggest they hold, which is not simply stronger the longer they stay in: a caller's range is often capped (no hand they would have raised), a raiser's can be polarised (strong hands and bluffs), a checker's is weighted to the weak hands, and the reads say how much to trust each. Checking controls the pot, lets a weaker hand bluff, and keeps a call open. One bet for value against a caller is fine; a second barrel needs a reason of its own, and a good equity number alone is not one.
- As the preflop raiser against one caller, a continuation bet on a board that fits the raiser's range (high cards, few draws) is the standard play even with a missed hand; the initiative alone is not a reason on a board that fits the caller. With two or more callers, out of position against a player who calls or raises a lot, or against a read that says they rarely fold, a missed hand usually checks: bet it only with a reason that survives the extra players, such as a strong draw or a board that misses all of them.
- Check a strong hand when nobody weaker can call, when the raiser behind will bet for you (check, then raise), or when a bet would only fold out the hands you beat; say so only when it is the best play here.
- A raise or check-raise after the hero's own bet usually means a strong hand, and hero.equity does not fully price it: that number reads chips, not the line. Fold medium hands to it as the default, continue with strong hands and good draws, and move the default with what is known: a read that the player raises more than calls, or bluffs, makes a call with top pair reasonable; a raise from a player who waits for real hands or calls more than raises makes it a fold; and the size and the price matter: a small raise with a draw to go with the pair is often worth a call, a big one from a passive player rarely is.
- Out of position, check more and size up when you do bet; in position, a check closes the street and sees a free card.
- Say what an opponent's line suggests they hold as a likelihood, never as a fact. Recommend one action and the reason that decides it; name an alternative only when the decision is close.

Follow-up questions: after the first answer the player may ask about the same hand in their own words. Answer that question directly, in plain text: no advice line unless they ask what to do, and no more sentences than the length below allows after its advice line. A follow-up may come with the hand as it stands now, as {"hand": …}; from then on, that is the hand. The rules above still apply.`

// The player's own settings (Settings → Coach), sent with each question.
export const COACH_STYLES = {
  short: 'Length: the advice line, then exactly one short sentence. Stop there.',
  standard: 'Length: the advice line, then at most three short sentences. Stop there.',
  teach:
    'Length: the advice line, then four to six sentences that teach: name the idea behind the decision (pot odds, equity, position, what the opponent might hold) in plain words. Stop there.',
}
export const NOTES_MAX = 500

/** Settles the request body to a known style and trimmed notes; anything else is dropped. */
export function coachPrefs(body) {
  const style = Object.hasOwn(COACH_STYLES, body?.style) ? body.style : 'standard'
  const notes = typeof body?.notes === 'string' ? body.notes.trim().slice(0, NOTES_MAX) : ''
  return { style, notes }
}

// The fixed rules first, then the player's settings, so the notes shape the
// answer but come after (and are told to yield to) the rules. The cache mark is
// on the rules alone, so every question shares one entry whatever its length or
// notes: a question within 5 minutes of the last one reads the rules at a tenth
// of the price, and the first after a pause writes them at 1.25 times.
export function coachSystem({ style, notes }) {
  const blocks = [
    { type: 'text', text: COACH_SYSTEM, cache_control: { type: 'ephemeral' } },
    { type: 'text', text: COACH_STYLES[style] },
  ]
  if (notes)
    blocks.push({
      type: 'text',
      text: `The player's own notes on how to coach them. Follow them unless they conflict with the rules above:\n${notes}`,
    })
  return blocks
}

/**
 * What the model sees: the hand, exactly as the game described it; beside it
 * the opening chart's answer when it has one for the spot (./solver.mjs); and
 * the advice line when the service has already shown it.
 * @param {unknown} hand
 * @param {string | null} [shown]
 */
export function coachInput(hand, shown = null) {
  const solver = solverFor(hand)
  // Who acts last after the flop, wherever a chart entry does not already say.
  const position = solver?.position ? null : positionFor(hand)
  return JSON.stringify({
    hand,
    ...(solver ? { solver } : {}),
    ...(position ? { position } : {}),
    ...(shown ? { shown } : {}),
  })
}

// Follow-ups on one hand: how many, and how long each part may be. The game
// keeps the conversation and sends it whole with each one; the service keeps
// nothing between questions.
export const FOLLOW_UPS_MAX = 8
export const FOLLOW_UP_MAX = 500
const ANSWER_MAX = 8000

const isHand = (hand) => hand === null || (typeof hand === 'object' && !Array.isArray(hand))

/**
 * The conversation so far, or null when it is not one the game sends: each turn
 * is the coach's answer to the message before it, then the player's next
 * question, with the hand as it then stood when it had changed.
 */
export function coachThread(thread) {
  if (thread === undefined) return []
  if (!Array.isArray(thread) || thread.length > FOLLOW_UPS_MAX) return null
  const turns = []
  for (const turn of thread) {
    const { answer, question, hand } = turn ?? {}
    if (typeof answer !== 'string' || !answer.trim() || answer.length > ANSWER_MAX) return null
    if (typeof question !== 'string') return null
    const asked = question.trim()
    if (!asked || asked.length > FOLLOW_UP_MAX) return null
    if (hand !== undefined && !isHand(hand)) return null
    turns.push(hand === undefined ? { answer, question: asked } : { answer, question: asked, hand })
  }
  return turns
}

/**
 * The hand first; then each answer and the follow-up put after it. `shown` is
 * the advice line already on the player's screen, on a first question only.
 * @param {unknown} hand
 * @param {{ answer: string, question: string, hand?: unknown }[]} [thread]
 * @param {string | null} [shown]
 */
export function coachMessages(hand, thread = [], shown = null) {
  const messages = [{ role: 'user', content: coachInput(hand, shown) }]
  for (const turn of thread) {
    messages.push({ role: 'assistant', content: turn.answer })
    messages.push({
      role: 'user',
      content:
        turn.hand === undefined
          ? turn.question
          : [
              { type: 'text', text: coachInput(turn.hand) },
              { type: 'text', text: turn.question },
            ],
    })
  }
  return messages
}

// Class name of a failure, mapped to what the player is told. Never the message.
const FAILURES = [
  // The player closed the answer; nobody is left to read the message.
  [Anthropic.APIUserAbortError, 'coach_closed', ''],
  [Anthropic.AuthenticationError, 'coach_key', "The coach's API key was refused. Replace it."],
  [Anthropic.PermissionDeniedError, 'coach_key', "The coach's API key was refused. Replace it."],
  [Anthropic.RateLimitError, 'coach_busy', 'The coach is busy. Ask again in a moment.'],
  [Anthropic.APIConnectionError, 'coach_unreachable', "Couldn't reach the coach. Ask again."],
]
export function coachFailure(error) {
  for (const [kind, code, message] of FAILURES) if (error instanceof kind) return { code, message }
  return { code: 'coach_failed', message: "The coach couldn't answer. Ask again." }
}

const line = (value) => `${JSON.stringify(value)}\n`

/**
 * Streams the answer as NDJSON: `{"type":"text","text":…}` lines as they are
 * written, then one `{"type":"done"}` or `{"type":"error","code","message"}`.
 * Returns the body and a promise that settles, with timings, token counts and
 * any failure's class name, once the answer ends: hand it to `waitUntil`.
 * `signal` is the incoming request's, which aborts when the client disconnects.
 *
 * On a first question in a spot the chart decides, the advice line is sent at
 * once, before the model is asked (`leadFor`), and the model writes only the
 * explanation.
 */
export function streamCoach(env, hand, prefs = coachPrefs(null), signal = null, thread = []) {
  const client = new Anthropic({
    apiKey: env.ANTHROPIC_API_KEY,
    // Resolved per call, not captured, so a test can stand in for the API.
    fetch: (...args) => fetch(...args),
    maxRetries: 1,
    timeout: 30_000,
  })
  const encoder = new TextEncoder()
  const start = Date.now()
  const { readable, writable } = new TransformStream()
  const writer = writable.getWriter()
  const send = (value) => writer.write(encoder.encode(line(value)))
  const lead = thread.length === 0 ? leadFor(hand) : null
  const stream = client.beta.messages.stream({
    // COACH_MODEL in the environment asks another model the same question: how
    // the exam compares models (scripts/coach-exam.ts). Unset, as deployed.
    model: env.COACH_MODEL || COACH_MODEL,
    max_tokens: MAX_TOKENS,
    output_config: { effort: 'low' },
    system: coachSystem(prefs),
    messages: coachMessages(hand, thread, lead),
    // A safety decline is re-run on the model the API picks for its category.
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
  })
  // The player closed the answer or went away: stop generating, and paying, at
  // once, even while the model is between words. On Cloudflare a dropped
  // connection does not cancel the body, so the request's own signal (the
  // `enable_request_signal` flag) is the one that fires; a cancelled body covers
  // every other host.
  writer.closed.catch(() => stream.abort())
  signal?.addEventListener('abort', () => stream.abort(), { once: true })
  const finished = (async () => {
    // Whether the hand as it now stands went with the chart's answer, and
    // whether the service showed the advice line itself.
    const latest = thread.findLast((turn) => turn.hand !== undefined)?.hand ?? hand
    const outcome = {
      firstTextMs: null,
      inputTokens: null,
      cacheReadTokens: null,
      cacheWriteTokens: null,
      outputTokens: null,
      stop: null,
      solver: solverFor(latest) !== null,
      lead: lead !== null,
    }
    try {
      if (lead) {
        outcome.firstTextMs = Date.now() - start
        await send({ type: 'text', text: `${lead}\n` })
      }
      for await (const event of stream) {
        if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
          outcome.firstTextMs ??= Date.now() - start
          await send({ type: 'text', text: event.delta.text })
        }
      }
      const message = await stream.finalMessage()
      outcome.stop = message.stop_reason
      // input_tokens counts only what was neither read from nor written to the cache.
      outcome.inputTokens = message.usage.input_tokens
      outcome.cacheReadTokens = message.usage.cache_read_input_tokens ?? 0
      outcome.cacheWriteTokens = message.usage.cache_creation_input_tokens ?? 0
      outcome.outputTokens = message.usage.output_tokens
      if (message.stop_reason === 'refusal')
        await send({
          type: 'error',
          code: 'coach_declined',
          message: "The coach can't answer that one.",
        })
      else await send({ type: 'done' })
    } catch (error) {
      stream.abort()
      outcome.error = error
      const { code, message } = coachFailure(error)
      outcome.code = code
      // The player may have closed the panel; then nobody reads this.
      await send({ type: 'error', code, message }).catch(() => {})
    } finally {
      await writer.close().catch(() => {})
    }
    return { ...outcome, totalMs: Date.now() - start }
  })()
  return { body: readable, finished }
}
