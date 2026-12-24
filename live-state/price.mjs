// Is this call worth it? The equity the game estimates, set against the price,
// with the margin a call of this kind has been measured to need.
//
// The rule used to be "hero.equity against hero.potOdds decides calls", and the
// model applied it to the point: 48% against a 47.5% price was a call for a
// whole stack. The estimate is a good one. Measured against the cards the
// opponents really held, over the decisions the game dealt (`pnpm coach-exam
// calibrate`, 2026-12-24), it is within a few points of the truth for every
// kind of decision. What is wrong is treating any margin as enough:
//
//   - Before the flop, facing a raise, a re-raise or an all-in with no chart for
//     the spot: with the estimate 0 to 5 points over the price, the hero's real
//     share at showdown was level with the price, and 4 points over it from 5
//     to 10. Level at showdown loses, because the hand is then played with
//     chips behind and often out of position. From 10 points over, it was 8 to
//     35 points clear.
//   - Facing a bet on the flop or turn: 5 points clear from 0 to 5 over, which
//     the bets still to come can take back; 10 and more from there.
//   - Facing a bet on the river: with the estimate anywhere under 20 points over
//     the price the call came out level (67 decisions), and a river call wins
//     or loses outright. From 20 points over it was 44 points clear.
//   - Facing a raise after the flop: losing under 10 points over, 8 clear from
//     10 to 20 with streets still to play, 30 clear from 20.
//
// Both runs together: about 20,000 dealt decisions, eight venues.
//
// So the service says it, as a fact the model reads off, where no chart
// already decides the call.

/** Points of equity over the price a call needs before it wins, by what is faced. */
export const NEEDS = { preflop: 10, bet: 5, riverBet: 20, raise: 20 }

/**
 * @typedef {object} Price
 * @property {number} margin Equity minus the price, in points. Negative: under the price.
 * @property {number} needs The margin this kind of call needs.
 * @property {'good' | 'thin' | 'short'} verdict good: at or over what it needs; thin: over the price by less than that; short: under the price.
 * @property {string} why What makes this kind of call need that margin, in words the coach can use.
 */

const WHY = {
  preflop:
    'before the flop the hand still has to be played with chips behind: an equity only just over the price is level at showdown and loses from there, most of all acting first',
  bet: 'with cards to come a bet can follow on the next street, so an equity only just over the price is not enough',
  riverBet:
    'on the river a call wins or loses outright, and a bet there is rarely a medium hand: without a wide margin the call has come out no better than break-even',
  raise:
    'a raise after the flop is a narrower, stronger range than the chips alone show, so the equity has to be well over the price',
}

/**
 * The price of the call the hero faces, or null when there is nothing to call,
 * no estimate, or a chart that already answers the spot (`solver`, or the shove
 * chart's calling answer): there the chart decides and a second verdict beside
 * it would only argue with it.
 * @param {any} hand
 * @param {object | null} [solver]
 * @returns {Price | null}
 */
export function priceFor(hand, solver = null) {
  const hero = hand?.hero
  if (!hero || hand.complete || hand.currentPlayerToAct !== hero.playerId) return null
  if (solver || hero.facing?.callChart) return null
  const { equity, potOdds, toCall } = hero
  if (typeof equity !== 'number' || typeof potOdds !== 'number' || !(toCall > 0)) return null
  const faced = hand.line?.hero?.facing?.type
  const kind =
    hand.street === 'preflop'
      ? 'preflop'
      : faced === 'raise' || faced === 'check-raise'
        ? 'raise'
        : hand.street === 'river'
          ? 'riverBet'
          : 'bet'
  const margin = Math.round((equity - potOdds) * 100)
  const needs = NEEDS[kind]
  return {
    margin,
    needs,
    verdict: margin >= needs ? 'good' : margin >= 0 ? 'thin' : 'short',
    why: WHY[kind],
  }
}
