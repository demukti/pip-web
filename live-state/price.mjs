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
//   - Before the flop, an all-in raise or a call that leaves under a quarter of
//     a pot behind: 5. No street is left to lose more on, so the estimate only
//     has to clear the price by the room its own error needs.
//   - Facing a bet on the flop or turn: 5 points clear from 0 to 5 over and 10
//     and more from there. What that average hides is the kind of hand. A draw
//     (eight outs or more) wins more bets when it lands, so the plain price
//     decides it: asked for a margin of 5, the model folded an open-ended
//     straight draw getting 2.5 to 1 with six pots behind. A made hand with
//     few outs pays more bets when it is behind: with no margin asked, the
//     model called a second barrel with third pair and a re-raiser's bet with
//     an underpair, both hands a player's own judged mistakes. So a draw needs
//     nothing over the price and any other hand 5.
//   - Facing a bet on the river: with the estimate anywhere under 20 points over
//     the price the call came out level (67 decisions), and a river call wins
//     or loses outright. From 20 points over it was 44 points clear.
//   - Facing a raise after the flop: losing under 10 points over, 8 clear from
//     10 to 20 with streets still to play, 30 clear from 20.
//
//     When the raise is for all the chips that can go in, no street is left:
//     the share at showdown is the whole result, and that was 8 clear from 10
//     over. Asked for 20, every model folded ace-ten on a paired board for its
//     last 6 big blinds at 27% against a price of 11% (the exam of 2026-12-27,
//     both judges). So an all-in raise after the flop asks for 10.
//
//   - Where the reshove chart leaves "call or fold" it says the price decides,
//     and the call closes the betting, so the price is sent there too. On the
//     20 such hands of 2026-12-27 both judges' own play was the call on every
//     one at 9 points over or more and the fold on every one under; without
//     the verdict the models folded six of the eleven calls, and picked
//     differently between asks.
//
//   - Facing a re-raise before the flop after the hero's own raise: 4 to 7
//     points clear from 10 to 15 over, 11 to 18 from 15 to 20, 18 from 20.
//     These are the calls both judges called mistakes in a player's own hands
//     (ace-six, king-ten and queen-nine offsuit against a re-raise): ahead
//     often enough at showdown, dominated and out of position on the way
//     there. So a re-raise asks for 20, like a raise after the flop.
//
// Both runs together: about 20,000 dealt decisions, eight venues.
//
// So the service says it, as a fact the model reads off, where no chart
// already decides the call.

/** Points of equity over the price a call needs before it wins, by what is faced. */
export const NEEDS = {
  preflop: 10,
  reraise: 20,
  shove: 5,
  bet: 5,
  draw: 0,
  riverBet: 20,
  raise: 20,
  raiseAllIn: 10,
}

/**
 * Pots left to play for under which a call before the flop is a call for
 * everything: what is behind goes in on any flop.
 */
export const ALL_IN_POTS = 0.25

/** Outs from which a hand facing a bet is a draw: an open-ended straight draw has eight. */
export const DRAW_OUTS = 8

/** Big blinds at risk under which a strong hand facing a raise moves all in instead of calling. */
export const SHORT_BB = 15

/**
 * @typedef {object} Price
 * @property {number} margin Equity minus the price, in points. Negative: under the price.
 * @property {number} needs The margin this kind of call needs.
 * @property {'good' | 'thin' | 'short'} verdict good: at or over what it needs; thin: over the price by less than that; short: under the price.
 * @property {string} why What makes this kind of call need that margin, in words the coach can use.
 * @property {string} [allIn] Before the flop on a short stack with a hand well over the price: why it moves all in instead of calling.
 */

const WHY = {
  shove:
    'the raise is for all the chips, or as good as: nothing is left to be bet off the hand afterwards, so the equity only has to clear the price with a little room for the estimate',
  reraise:
    'a re-raise before the flop is a narrow, strong range and the pot is already big: a hand only somewhat over the price is often dominated and has to be played for a large part of the stack',
  preflop:
    'before the flop the hand still has to be played with chips behind: an equity only just over the price is level at showdown and loses from there, most of all acting first',
  bet: 'a made hand with few cards to improve pays more bets when it is behind, so an equity only just over the price is not enough',
  draw: 'a draw wins more bets when it lands, so the plain price decides: an equity at or over it is a call',
  riverBet:
    'on the river a call wins or loses outright, and a bet there is rarely a medium hand: without a wide margin the call has come out no better than break-even',
  raise:
    'a raise after the flop is a narrower, stronger range than the chips alone show, so the equity has to be well over the price',
  raiseAllIn:
    'the raise is for all the chips that can go in, so no later bet can cost more: the equity has to clear the price by the room a raiser’s stronger range needs, and no further',
}

/**
 * The price of the call the hero faces, or null when there is nothing to call,
 * no estimate, or a chart that already answers the spot (`solver`, or the shove
 * chart's calling answer): there the chart decides and a second verdict beside
 * it would only argue with it. A chart that leaves "call or fold" does not
 * answer it, and gets the price.
 *
 * Null also before the flop while anybody is still to act behind the hero. The
 * estimate counts each of them as an opponent, so on the button against one
 * raise it is a three-way number set beside a heads-up price: pocket tens came
 * out "short" there and the coach folded them (the exam of 2026-12-24, second
 * pass). Only a call that closes the betting has a price that means something.
 * @param {any} hand
 * @param {object | null} [solver]
 * @returns {Price | null}
 */
export function priceFor(hand, solver = null) {
  const hero = hand?.hero
  if (!hero || hand.complete || hand.currentPlayerToAct !== hero.playerId) return null
  // A chart that leaves "call or fold" has priced the all-in and nothing else:
  // it says itself that the price decides between the two.
  const callOrFold =
    Array.isArray(solver?.options) &&
    solver.options.length === 2 &&
    solver.options.includes('call') &&
    solver.options.includes('fold')
  if ((solver && !callOrFold) || hero.facing?.callChart) return null
  const { equity, potOdds, toCall } = hero
  if (typeof equity !== 'number' || typeof potOdds !== 'number' || !(toCall > 0)) return null
  const faced = hand.line?.hero?.facing?.type
  if (hand.street === 'preflop' && (hand.line?.hero?.behind ?? 0) > 0) return null
  // An all-in raise, or a call that leaves next to nothing behind, has no
  // later streets: the margins a re-raise and a raise need are for chips still
  // to be played. Asked for 20 points, the model folded ace-king to an all-in
  // of 25 big blinds at 64% against a price of 45% (the exam of 2026-12-24).
  // Played out, such calls won from the price up: +2.1 ± 1.9 big blinds at 0 to
  // 5 over, +1.1 ± 0.9 from 5 to 20 (92 calls), and lost under it.
  const raiser = hand.line?.hero?.facing?.by?.playerId
  const shoved =
    hand.players?.find((p) => p.playerId === raiser)?.status === 'allin' ||
    (hero.depth && hero.depth.pots < ALL_IN_POTS)
  const kind =
    hand.street === 'preflop'
      ? shoved
        ? 'shove'
        : (hand.line?.preflop?.raises ?? 0) >= 2
          ? 'reraise'
          : 'preflop'
      : faced === 'raise' || faced === 'check-raise'
        ? shoved
          ? 'raiseAllIn'
          : 'raise'
        : hand.street === 'river'
          ? 'riverBet'
          : (hero.outs?.cards ?? 0) >= DRAW_OUTS
            ? 'draw'
            : 'bet'
  // The verdict from the exact margin: 9.7 points is not the 10 a call needs.
  const exact = (equity - potOdds) * 100
  const margin = Math.round(exact)
  const needs = NEEDS[kind]
  // A short stack well over the price, with a raise allowed and chips left
  // after a call: calling plays a flop with too little behind to fold a miss.
  // The rules said so and the model called anyway (ace-queen at ten big blinds
  // against a raise and a caller, the exam of 2026-12-24), so it is a fact here.
  const depth = hero.depth
  const short =
    // Against one raise only: a re-raiser rarely folds, so there is no pot to win.
    kind === 'preflop' &&
    hand.availableActions?.canRaise &&
    depth &&
    depth.left > 0 &&
    depth.atRiskBb <= SHORT_BB &&
    exact >= 20
  return {
    margin,
    needs,
    verdict: exact >= needs ? 'good' : exact >= 0 ? 'thin' : 'short',
    why: WHY[kind],
    ...(short
      ? {
          allIn: `Only ${depth.atRiskBb} big blinds are at risk and the hand is far over the price: moving all in wins what is already in the pot whenever they fold, and beats calling to play a flop with so little behind.`,
        }
      : {}),
  }
}
