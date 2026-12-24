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
  // 3 points over: over the price, and not by enough.
  t.like(priceFor(hand({}, { equity: 0.28 })), { margin: 3, verdict: 'thin' })
  t.like(priceFor(hand({}, { equity: 0.2 })), { margin: -5, verdict: 'short' })
})

test('price: a river bet, a raise and a preflop call each need more than a flop bet', (t) => {
  // The same 15 points over the price.
  t.like(priceFor(hand({ street: 'river' })), { needs: NEEDS.riverBet, verdict: 'thin' })
  t.like(priceFor(hand({ line: { hero: { facing: { type: 'check-raise' } } } })), {
    needs: NEEDS.raise,
    verdict: 'thin',
  })
  t.like(priceFor(hand({ street: 'preflop', line: { hero: { facing: null } } })), {
    needs: NEEDS.preflop,
    verdict: 'good',
  })
  t.like(priceFor(hand({ street: 'preflop', line: { hero: { facing: null } } }, { equity: 0.3 })), {
    margin: 5,
    verdict: 'thin',
  })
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
