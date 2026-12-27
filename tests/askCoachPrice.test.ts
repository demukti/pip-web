import test from 'ava'
import { coachInput } from '../live-state/coach.mjs'
import { NEEDS, priceFor } from '../live-state/price.mjs'

/** A hand as the game describes it, pared to what the price reads. */
const hand = (over: Record<string, unknown> = {}, hero: Record<string, unknown> = {}) => ({
  complete: false,
  street: 'flop',
  currentPlayerToAct: 'hero',
  hero: { playerId: 'hero', equity: 0.4, potOdds: 0.25, toCall: 50, facing: null, ...hero },
  line: { hero: { facing: { type: 'bet' } } },
  ...over,
})

test('price: the margin over the price, and whether it is what this call needs', (t) => {
  // 40% against 25% facing a flop bet: 15 points over, 5 needed.
  t.like(priceFor(hand()), { margin: 15, needs: NEEDS.bet, verdict: 'good' })
  // 3 points over with a made hand: over the price, and not by enough.
  t.like(priceFor(hand({}, { equity: 0.28 })), { margin: 3, needs: NEEDS.bet, verdict: 'thin' })
  // The same 3 points with a draw of eight outs: the plain price decides.
  t.like(priceFor(hand({}, { equity: 0.28, outs: { cards: 8 } })), {
    needs: NEEDS.draw,
    verdict: 'good',
  })
  t.like(priceFor(hand({}, { equity: 0.28, outs: { cards: 5 } })), { verdict: 'thin' })
  t.like(priceFor(hand({}, { equity: 0.2 })), { margin: -5, verdict: 'short' })
})

test('price: a river bet, a raise and a preflop call each need more than a flop bet', (t) => {
  // The same 15 points over the price.
  t.like(priceFor(hand({ street: 'river' })), { needs: NEEDS.riverBet, verdict: 'thin' })
  t.like(priceFor(hand({ line: { hero: { facing: { type: 'check-raise' } } } })), {
    needs: NEEDS.raise,
    verdict: 'thin',
  })
  const preflop = (raises: number, behind = 0) => ({
    street: 'preflop',
    line: { preflop: { raises }, hero: { facing: null, behind } },
  })
  t.like(priceFor(hand(preflop(1))), { needs: NEEDS.preflop, verdict: 'good' })
  t.like(priceFor(hand(preflop(1), { equity: 0.3 })), { margin: 5, verdict: 'thin' })
  // A re-raise asks for more: 15 over is thin against it.
  t.like(priceFor(hand(preflop(2))), { needs: NEEDS.reraise, verdict: 'thin' })
  // 9.7 points rounds to 10 and is still under what the call needs.
  t.like(priceFor(hand(preflop(1), { equity: 0.347 })), { margin: 10, verdict: 'thin' })
  // Somebody still to act behind: the estimate counts them, so no price is given.
  t.is(priceFor(hand(preflop(1, 2))), null)
})

test('price: nothing where there is no call to price, or a chart already answers', (t) => {
  t.is(priceFor(null), null)
  t.is(priceFor(hand({ complete: true })), null)
  t.is(priceFor(hand({ currentPlayerToAct: 'ai1' })), null)
  t.is(priceFor(hand({}, { toCall: 0, potOdds: null })), null)
  // First in: the game sends no price for a limp.
  t.is(priceFor(hand({ street: 'preflop' }, { potOdds: null, toCall: 10 })), null)
  t.is(priceFor(hand({}, { equity: null })), null)
  // A chart beside the hand, or the shove chart's calling answer, decides alone.
  t.is(priceFor(hand(), { verdict: 'call' }), null)
  t.is(priceFor(hand({}, { facing: { callChart: { verdict: 'fold' } } })), null)
})

test('coachInput: the price goes beside the hand, and only when there is one', (t) => {
  const priced = JSON.parse(coachInput(hand()))
  t.like(priced.price, { margin: 15, verdict: 'good' })
  const unpriced = JSON.parse(coachInput(hand({ currentPlayerToAct: 'ai1' })))
  t.false('price' in unpriced)
})

test('price: a short stack far over the price before the flop is told to move all in', (t) => {
  const short = (over: Record<string, unknown> = {}, depth: Record<string, unknown> = {}) =>
    hand(
      {
        street: 'preflop',
        line: { preflop: { raises: 1 }, hero: { facing: null, behind: 0 } },
        availableActions: { canRaise: true },
        ...over,
      },
      { equity: 0.44, potOdds: 0.2, depth: { atRiskBb: 9.8, left: 400, ...depth } },
    )
  t.regex(priceFor(short())?.allIn ?? '', /^Only 9.8 big blinds are at risk/)
  // Deeper, the call that is itself all in, no raise allowed, or after the flop: no note.
  t.false('allIn' in (priceFor(short({}, { atRiskBb: 30 })) ?? {}))
  t.false('allIn' in (priceFor(short({}, { left: 0 })) ?? {}))
  t.false('allIn' in (priceFor(short({ availableActions: { canRaise: false } })) ?? {}))
  t.false('allIn' in (priceFor(short({ street: 'flop' })) ?? {}))
  // Against a re-raise nobody folds: no note.
  t.false(
    'allIn' in
      (priceFor(short({ line: { preflop: { raises: 2 }, hero: { facing: null, behind: 0 } } })) ??
        {}),
  )
  // Over the price, but not far over: the plain verdict.
  t.false('allIn' in (priceFor({ ...short(), hero: { ...short().hero, equity: 0.35 } }) ?? {}))
})

test('price: an all-in raise before the flop needs only a little over the price', (t) => {
  // Ace-king against an all-in re-raise: 64% against 45%, 19 points over.
  const shoved = (over: Record<string, unknown> = {}, hero: Record<string, unknown> = {}) =>
    hand(
      {
        street: 'preflop',
        players: [
          { playerId: 'hero', status: 'active' },
          { playerId: 'v', status: 'allin' },
        ],
        line: {
          preflop: { raises: 2 },
          hero: { behind: 0, facing: { type: 'raise', by: { playerId: 'v' } } },
        },
        ...over,
      },
      { equity: 0.64, potOdds: 0.45, ...hero },
    )
  t.like(priceFor(shoved()), { margin: 19, needs: NEEDS.shove, verdict: 'good' })
  // The same re-raise with chips behind it is a re-raise: 19 is not 20.
  t.like(
    priceFor(
      shoved({
        players: [
          { playerId: 'hero', status: 'active' },
          { playerId: 'v', status: 'active' },
        ],
      }),
    ),
    { needs: NEEDS.reraise, verdict: 'thin' },
  )
  // Not all in, but a call leaves a tenth of a pot behind: the same thing.
  t.like(
    priceFor(
      shoved(
        {
          players: [
            { playerId: 'hero', status: 'active' },
            { playerId: 'v', status: 'active' },
          ],
        },
        { depth: { left: 30, pots: 0.1, atRiskBb: 14 } },
      ),
    ),
    { needs: NEEDS.shove, verdict: 'good' },
  )
  // Under the price it is still a fold.
  t.like(priceFor(shoved({}, { equity: 0.4 })), { verdict: 'short' })
})

test('price: an all-in raise after the flop needs less than one with chips behind', (t) => {
  // Ace-ten on a paired board for the last 23 chips: 27% against 11%, 16 over.
  const raised = (status: string, depth?: Record<string, unknown>) =>
    hand(
      {
        players: [
          { playerId: 'hero', status: 'active' },
          { playerId: 'v', status },
        ],
        line: { hero: { facing: { type: 'check-raise', by: { playerId: 'v' } } } },
      },
      { equity: 0.27, potOdds: 0.11, ...(depth ? { depth } : {}) },
    )
  t.like(priceFor(raised('allin')), { margin: 16, needs: NEEDS.raiseAllIn, verdict: 'good' })
  // The hero's own last chips, the raiser still with some: the same thing.
  t.like(priceFor(raised('active', { pots: 0 })), { needs: NEEDS.raiseAllIn, verdict: 'good' })
  // With a street's worth of chips still to play, it is a raise: 16 is not 20.
  t.like(priceFor(raised('active', { pots: 1.4 })), { needs: NEEDS.raise, verdict: 'thin' })
})

test('price: a chart that leaves call or fold gets the price, any other chart decides alone', (t) => {
  const preflop = {
    street: 'preflop',
    line: { preflop: { raises: 1 }, hero: { facing: { type: 'raise' }, behind: 0 } },
  }
  const leaves = (options: string[]) => ({ play: options[0], close: true, options })
  // 40% against 25% in the big blind against one raise: 15 over, 10 needed.
  t.like(priceFor(hand(preflop), leaves(['call', 'fold'])), {
    margin: 15,
    needs: NEEDS.preflop,
    verdict: 'good',
  })
  t.like(priceFor(hand(preflop, { equity: 0.31 }), leaves(['call', 'fold'])), { verdict: 'thin' })
  // All in or call, all in or fold: the chart has priced the all-in, and it decides.
  t.is(priceFor(hand(preflop), leaves(['shove', 'call'])), null)
  t.is(priceFor(hand(preflop), leaves(['shove', 'fold'])), null)
})
