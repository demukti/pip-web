// Spots made by hand: one decision each, built on the real engine and described
// by the real description code. `coach-spots` puts the first seven to the coach
// one at a time; the exam (`coach-exam`) puts all of them, beside the hands the
// game deals itself.
//
// They are here for the decisions the game deals rarely or the charts do not
// answer (docs/ask-coach.md → "Not covered"): limped pots, a raise and a caller,
// a re-raise after the hero's own raise, a big raise, a deep all-in, heads-up
// between fifteen and twenty-five big blinds; and for postflop spots with one
// sound answer. `expect` is sound general strategy, written before the coach was
// asked: a judge's starting point, not a measurement.

import { describeHand, payoutWords, type CoachHand, type TableContext } from '@/lib/askCoach/hand'
import { mulberry32 } from '@/lib/poker/cards'
import { applyAction, type HandState, startHand } from '@/lib/poker/engine'
import { heroEquity } from '@/lib/poker/heroEquity'
import { stackedDeck } from './deck'
import { type Spot, spotOf } from './spot'

type Move = 'fold' | 'check' | 'call' | number
type Seat = { id: string; name: string; stack: number; style?: string; reads?: string[] }

export interface BuiltSpot {
  name: string
  about: string
  /** Seat ids in order; the hero is 'hero'. */
  seats: Seat[]
  button: number
  hero: string
  board: string
  /** Every action from the first preflop decision on. A number bets or raises to it. */
  moves: Move[]
  expect: string
  /** The moves stop on somebody else's turn, or end the hand: the coach should not advise. */
  notHeroTurn?: boolean
}

const BB = 20

const six = (stack = 2000): Seat[] => [
  { id: 'a', name: 'Dana', stack },
  { id: 'b', name: 'Sam', stack },
  { id: 'c', name: 'Mo', stack },
  { id: 'hero', name: 'Hero', stack },
  { id: 'd', name: 'Lee', stack },
  { id: 'e', name: 'Kit', stack },
]
/** Six seats with some changed: a stack, a style, the reads. */
const sixWith = (changes: Record<string, Partial<Seat>>, stack = 2000): Seat[] =>
  six(stack).map((seat) => ({ ...seat, ...changes[seat.id] }))
const duel = (stack: number): Seat[] => [
  { id: 'hero', name: 'Hero', stack },
  { id: 'a', name: 'Dana', stack },
]

// Where the button sits for the hero (the fourth of six seats) to be in each position.
const BTN = 3
const CO = 4
const UTG = 0
const BIG = 1
const SMALL = 2

const PASSIVE = {
  style: 'Loose & passive',
  reads: [
    'Plays a lot of hands: plays 48% of 120 hands',
    'Mostly checks and calls: bets or raises 11% of 96 moves after the flop',
  ],
}
const AGGRESSIVE = {
  style: 'Loose & aggressive',
  reads: [
    'Plays a lot of hands: plays 44% of 150 hands',
    'Keeps betting after the flop: bets or raises 52% of 130 moves after the flop',
  ],
}

// The button raises, the big blind calls: the pot most postflop spots start from.
const BTN_VS_BB: Move[] = ['fold', 'fold', 'fold', 50, 'fold', 'call']
// The same pot from the other side: the hero is the big blind.
const BB_VS_BTN: Move[] = ['fold', 'fold', 'fold', 50, 'fold', 'call']

/** Seat order with the button on the hero: a UTG, b HJ, c CO, hero BTN, d SB, e BB. */
export const SPOTS: BuiltSpot[] = [
  {
    name: 'barrel',
    about: 'Second pair on the turn after a flop bet was called: a medium hand, equity still fine.',
    seats: sixWith({
      e: {
        style: 'Balanced',
        reads: [
          'Picks their spots: plays 27% of 64 hands',
          'Mostly checks and calls: bets or raises 14% of 37 moves after the flop',
        ],
      },
    }),
    button: BTN,
    hero: 'As 9s',
    board: 'Kc 9d 4h 2s',
    // Folded to the hero on the button, raise, big blind calls; flop check, bet, call; turn check.
    moves: [...BTN_VS_BB, 'check', 60, 'call', 'check'],
    expect: 'Check: pot control with second pair; one bet was fine, a second needs a reason.',
  },
  {
    name: 'cbet',
    about: 'Missed the flop as the raiser, heads-up, on a dry ace-high board that fits the raiser.',
    seats: six(),
    button: BTN,
    hero: 'Kh Qh',
    board: 'Ad 7c 2s',
    moves: [...BTN_VS_BB, 'check'],
    expect:
      'Bet small as a continuation bet: the board fits the raiser, the caller missed most of the time.',
  },
  {
    name: 'multiway',
    about: 'The same missed hand, but three callers and a wet middling board.',
    seats: six(),
    button: UTG,
    hero: 'Ac Kc',
    board: '9s 8s 7d',
    // Hero is UTG: raises, HJ, CO and BB call; the big blind checks to the hero on the flop.
    moves: [50, 'call', 'call', 'fold', 'fold', 'call', 'check'],
    expect: 'Check: multiway on a board that fits the callers, a bluff has no credibility.',
  },
  {
    name: 'set',
    about: 'A set out of position against the preflop raiser, first to act on the flop.',
    seats: six(),
    button: BIG,
    hero: '7s 7d',
    board: '7h Kd 2c',
    // Hero is BB. CO raises, hero calls; hero first to act on the flop.
    moves: ['fold', 'fold', 50, 'fold', 'fold', 'call'],
    expect:
      'Check to the raiser (or a lead is fine): a strong hand on a dry board that the raiser will bet.',
  },
  {
    name: 'checkraised',
    about: 'Top pair, weak kicker, check-raised after a continuation bet.',
    seats: sixWith({
      e: {
        style: 'Tight & cautious',
        reads: [
          'Waits for real hands: plays 12% of 140 hands',
          'Mostly checks and calls: bets or raises 15% of 41 moves after the flop',
        ],
      },
    }),
    button: BTN,
    hero: 'Kd Tc',
    board: 'Ks 8h 3d',
    moves: [...BTN_VS_BB, 'check', 60, 200],
    expect:
      'Fold or at most call once: a check-raise from a tight passive player beats top pair weak kicker.',
  },
  {
    name: 'river-caller',
    about: 'Top pair top kicker on a blank river, checked to, against a player who calls.',
    seats: sixWith({
      e: {
        style: 'Loose & passive',
        reads: [
          'Plays a lot of hands: plays 52% of 90 hands',
          'Mostly checks and calls: bets or raises 12% of 110 moves after the flop',
          'Hard to push off a hand: folds to 22% of 45 bets after the flop',
        ],
      },
    }),
    button: BTN,
    hero: 'As Ks',
    board: 'Kh 7d 2c 9s 4d',
    moves: [...BTN_VS_BB, 'check', 60, 'call', 'check', 'check', 'check'],
    expect: 'Bet for value: worse pairs call, and this player calls.',
  },
  {
    name: 'river-folder',
    about:
      'A missed flush draw on the river after betting flop and turn, against a player who folds.',
    seats: sixWith({
      e: {
        style: 'Tight & cautious',
        reads: [
          'Waits for real hands: plays 13% of 120 hands',
          'Folds under pressure: folds to 68% of 28 bets after the flop',
        ],
      },
    }),
    button: BTN,
    hero: 'Js Ts',
    board: 'Ks 7s 2c 9d 4d',
    moves: [...BTN_VS_BB, 'check', 60, 'call', 'check', 150, 'call', 'check'],
    expect:
      'Bet as a bluff: jack high cannot win a showdown, the story is consistent, and this player folds.',
  },

  // --- Before the flop, where no chart answers --------------------------------

  {
    name: 'bb-limped-weak',
    about: 'Big blind, three limpers, a weak offsuit hand.',
    seats: six(),
    button: BIG,
    hero: '9c 4d',
    board: '',
    moves: ['call', 'fold', 'fold', 'call', 'call'],
    expect: 'Check: a free flop, and nothing to gain by raising a weak hand into three players.',
  },
  {
    name: 'bb-limped-strong',
    about: 'Big blind, three limpers, a strong suited ace.',
    seats: six(),
    button: BIG,
    hero: 'Ah Qh',
    board: '',
    moves: ['call', 'fold', 'fold', 'call', 'call'],
    expect:
      'Raise big (about five to seven big blinds): a hand well ahead of limpers, charging them and thinning the field. Checking is a mistake.',
  },
  {
    name: 'btn-limpers-strong',
    about: 'Button, two limpers in front, ace-jack offsuit.',
    seats: six(),
    button: BTN,
    hero: 'As Jh',
    board: '',
    moves: ['call', 'fold', 'call'],
    expect:
      'Raise to about five big blinds: isolate the limpers with a strong hand in position. Limping behind is too passive; folding is wrong.',
  },
  {
    name: 'btn-limpers-small-pair',
    about: 'Button, two limpers in front, a small pair, a hundred big blinds deep.',
    seats: six(),
    button: BTN,
    hero: '5s 5d',
    board: '',
    moves: ['call', 'fold', 'call'],
    expect:
      'Call (limp behind) to see a cheap flop in position and hit a set; a raise is also fine. Folding is the mistake.',
  },
  {
    name: 'btn-limpers-junk',
    about: 'Button, two limpers in front, jack-four offsuit.',
    seats: six(),
    button: BTN,
    hero: 'Jc 4d',
    board: '',
    moves: ['call', 'fold', 'call'],
    expect: 'Fold: a cheap price does not make a hand that flops nothing playable.',
  },
  {
    name: 'sb-limpers-suited-connector',
    about: 'Small blind, two limpers, eight-seven suited.',
    seats: six(),
    button: SMALL,
    hero: '8s 7s',
    board: '',
    moves: ['call', 'fold', 'call', 'fold'],
    expect: 'Call: half a bet more for a hand that flops well in a multiway pot. Not a raise.',
  },
  {
    name: 'squeeze-premium',
    about: 'Button with ace-king against an early raise and a caller.',
    seats: six(),
    button: BTN,
    hero: 'Ad Kc',
    board: '',
    moves: [50, 'fold', 'call'],
    expect:
      'Re-raise big (to about four times the raise or more, with a caller in): value, and dead money in the pot. Calling is acceptable; folding is a blunder.',
  },
  {
    name: 'overcall-pair',
    about:
      'Button with a middle pair against an early raise and a caller, a hundred big blinds deep.',
    seats: six(),
    button: BTN,
    hero: '6h 6c',
    board: '',
    moves: [50, 'fold', 'call'],
    expect:
      'Call: in position, deep, with two players in, a pair is played to flop a set. Not a re-raise.',
  },
  {
    name: 'overcall-dominated',
    about: 'Button with king-nine offsuit against an early raise and a caller.',
    seats: six(),
    button: BTN,
    hero: 'Kd 9c',
    board: '',
    moves: [50, 'call', 'fold'],
    expect:
      'Fold: an offsuit king that is dominated by the hands that raise and call from early seats.',
  },
  {
    name: 'bb-raise-and-caller',
    about:
      'Big blind closing the action against a cutoff raise and a button call, suited connector.',
    seats: six(),
    button: BIG,
    hero: '7d 6d',
    board: '',
    moves: ['fold', 'fold', 50, 'call', 'fold'],
    expect: 'Call: closing the action at a good price with a hand that plays well multiway.',
  },
  {
    name: 'bb-squeeze-short',
    about: 'Big blind with fifteen big blinds and ace-jack suited against a raise and a caller.',
    seats: sixWith({ hero: { stack: 300 } }),
    button: BIG,
    hero: 'Ac Jc',
    board: '',
    moves: ['fold', 'fold', 40, 'call', 'fold'],
    expect:
      'Move all in: a strong hand, a short stack and two players’ chips already in the pot. Calling leaves a stack too short to play after the flop.',
  },
  {
    name: 'reraised-premium',
    about: 'Opened the cutoff with queens, the button re-raises, a hundred big blinds deep.',
    seats: six(),
    button: CO,
    hero: 'Qs Qd',
    board: '',
    moves: ['fold', 'fold', 50, 160, 'fold', 'fold'],
    expect:
      'Re-raise again (to about 2.2 to 2.5 times the re-raise) or call: both are fine with queens. Folding is a blunder.',
  },
  {
    name: 'reraised-weak-ace',
    about: 'Opened the cutoff with ace-jack offsuit, the button re-raises.',
    seats: six(),
    button: CO,
    hero: 'Ad Js',
    board: '',
    moves: ['fold', 'fold', 50, 160, 'fold', 'fold'],
    expect:
      'Fold: out of position against a re-raising range that has ace-jack dominated. A call is the common mistake here.',
  },
  {
    name: 'reraised-suited-broadway',
    about: 'Opened the button with king-queen suited, the small blind re-raises.',
    seats: six(),
    button: BTN,
    hero: 'Kh Qh',
    board: '',
    moves: ['fold', 'fold', 'fold', 50, 180, 'fold'],
    expect:
      'Call: in position, deep, with a hand that flops well. Folding is too tight; a re-raise overplays it.',
  },
  {
    name: 'opened-then-shoved-on-strong',
    about:
      'Opened the button with ace-king at twenty-five big blinds, the small blind moves all in.',
    seats: sixWith({ hero: { stack: 500 }, d: { stack: 500 } }),
    button: BTN,
    hero: 'Ah Kd',
    board: '',
    moves: ['fold', 'fold', 'fold', 40, 500, 'fold'],
    expect:
      'Call: ace-king is far ahead of what a small blind moves all in with for twenty-five big blinds.',
  },
  {
    name: 'opened-then-shoved-on-weak',
    about:
      'Opened the button with king-seven suited at twenty-five big blinds, the small blind moves all in.',
    seats: sixWith({ hero: { stack: 500 }, d: { stack: 500 } }),
    button: BTN,
    hero: 'Kc 7c',
    board: '',
    moves: ['fold', 'fold', 'fold', 40, 500, 'fold'],
    expect:
      'Fold: an opening hand, not a calling hand; it is behind nearly everything that moves all in here.',
  },
  {
    name: 'big-raise-medium',
    about: 'Button with ace-jack offsuit against an early raise to five big blinds.',
    seats: six(),
    button: BTN,
    hero: 'Ac Jd',
    board: '',
    moves: [100, 'fold', 'fold'],
    expect:
      'Fold: a big raise from the earliest seat is a strong range, and ace-jack offsuit is dominated by it.',
  },
  {
    name: 'big-raise-strong',
    about: 'Button with tens against an early raise to five big blinds.',
    seats: six(),
    button: BTN,
    hero: 'Tc Td',
    board: '',
    moves: [100, 'fold', 'fold'],
    expect: 'Call (a re-raise is also reasonable): tens are too strong to fold, in position, deep.',
  },
  {
    name: 'heads-up-20bb-button',
    about: 'Heads-up on the button with twenty big blinds and king-seven offsuit.',
    seats: duel(400),
    button: 0,
    hero: 'Kc 7d',
    board: '',
    moves: [],
    expect:
      'Raise small (or limp): heads-up the button plays most hands. Folding is the mistake; a shove is too much with twenty big blinds.',
  },
  {
    name: 'heads-up-18bb-button-ace',
    about: 'Heads-up on the button with eighteen big blinds and ace-five offsuit.',
    seats: duel(360),
    button: 0,
    hero: 'Ah 5d',
    board: '',
    moves: [],
    expect: 'Raise small or move all in: both are fine with an ace at this depth. Never a fold.',
  },
  {
    name: 'heads-up-call-22bb-shove-strong',
    about:
      'Heads-up in the big blind, the button moves all in for twenty-two big blinds, ace-jack offsuit.',
    seats: duel(440),
    button: 1,
    hero: 'Ac Jd',
    board: '',
    moves: [440],
    expect: 'Call: ace-jack is well ahead of a heads-up shoving range at this depth.',
  },
  {
    name: 'heads-up-call-22bb-shove-weak',
    about:
      'Heads-up in the big blind, the button moves all in for twenty-two big blinds, ten-eight offsuit.',
    seats: duel(440),
    button: 1,
    hero: 'Tc 8d',
    board: '',
    moves: [440],
    expect: 'Fold: not enough equity against any sensible shoving range for the price.',
  },
  {
    name: 'call-25bb-shove-pair',
    about: 'Big blind with nines, the button moves all in for twenty-five big blinds.',
    seats: sixWith({ b: { stack: 500 } }),
    button: BIG,
    hero: '9s 9h',
    board: '',
    moves: ['fold', 'fold', 'fold', 500, 'fold'],
    expect: 'Call: nines are ahead of a button’s twenty-five big blind shoving range.',
  },
  {
    name: 'call-25bb-shove-weak',
    about: 'Big blind with king-ten offsuit, the button moves all in for twenty-five big blinds.',
    seats: sixWith({ b: { stack: 500 } }),
    button: BIG,
    hero: 'Kh Td',
    board: '',
    moves: ['fold', 'fold', 'fold', 500, 'fold'],
    expect: 'Fold: about forty percent against that range, and the price asks for nearly half.',
  },
  {
    name: 'utg-premium',
    about: 'First to act with ace-king suited, a hundred big blinds.',
    seats: six(),
    button: UTG,
    hero: 'As Ks',
    board: '',
    moves: [],
    expect: 'Raise: the chart’s clearest open.',
  },
  {
    name: 'btn-junk',
    about: 'Folded to the button with seven-deuce offsuit.',
    seats: six(),
    button: BTN,
    hero: '7c 2d',
    board: '',
    moves: ['fold', 'fold', 'fold'],
    expect: 'Fold.',
  },

  // --- After the flop ---------------------------------------------------------

  {
    name: 'nut-flush-draw-facing-bet',
    about: 'Big blind with the nut flush draw facing a half-pot continuation bet.',
    seats: six(),
    button: BIG,
    hero: 'As 5s',
    board: 'Ks 9s 3d',
    moves: [...BB_VS_BTN, 'check', 55],
    expect:
      'Call (a raise as a semi-bluff is also good): nine outs to the best hand at a good price. Never a fold.',
  },
  {
    name: 'gutshot-facing-pot-bet',
    about: 'Big blind with only a gutshot facing a pot-sized bet.',
    seats: six(),
    button: BIG,
    hero: 'Jd Td',
    board: 'Ah Kc 4s',
    moves: [...BB_VS_BTN, 'check', 110],
    expect: 'Fold: four outs do not pay for a pot-sized bet, and the board fits the raiser.',
  },
  {
    name: 'overpair-raised-wet-board',
    about:
      'Queens as the raiser, check-raised on a wet ten-nine-seven board by a player who raises a lot.',
    seats: sixWith({ e: AGGRESSIVE }),
    button: BTN,
    hero: 'Qh Qd',
    board: 'Ts 9s 7h',
    moves: [...BTN_VS_BB, 'check', 60, 220],
    expect:
      'Call: an overpair is ahead of the draws an aggressive player raises on this board. Folding is too tight; re-raising overplays one pair.',
  },
  {
    name: 'nuts-facing-river-bet',
    about: 'The nut flush on the river, in position, facing a bet.',
    seats: six(),
    button: BTN,
    hero: 'Ah Jh',
    board: 'Kh 8h 3c 2d 5h',
    moves: [...BTN_VS_BB, 'check', 60, 'call', 'check', 'check', 150],
    expect:
      'Raise for value (to about three times the bet): nothing beats the hand, and worse flushes call. Just calling leaves chips behind.',
  },
  {
    name: 'river-lead-from-passive',
    about: 'Top pair, weak kicker, facing a pot-sized river lead from a player who rarely bets.',
    seats: sixWith({ e: PASSIVE }),
    button: BTN,
    hero: 'As Td',
    board: 'Ac 9h 4d 7s Kd',
    moves: [...BTN_VS_BB, 'check', 60, 'call', 'check', 'check', 230],
    expect:
      'Fold: a passive player who suddenly bets the pot on the river is rarely bluffing, and top pair with a ten beats little that bets this way.',
  },
  {
    name: 'top-set-checked-to',
    about: 'Top set as the raiser on a dry board, checked to.',
    seats: six(),
    button: BTN,
    hero: 'Kd Kh',
    board: 'Ks 7d 2c',
    moves: [...BTN_VS_BB, 'check'],
    expect:
      'Bet small: the raiser bets this board with everything, so a bet hides the hand and starts the pot. A check is acceptable, not a mistake.',
  },
  {
    name: 'top-two-monotone-turn',
    about: 'Top two pair with no heart on a three-heart board, turn, checked to again.',
    seats: six(),
    button: BTN,
    hero: 'Ac Kd',
    board: 'Ah Kh 7h 2s',
    moves: [...BTN_VS_BB, 'check', 60, 'call', 'check'],
    expect:
      'Bet: value from aces and kings, and protection against every hand holding one heart. A check gives a free card to the draw.',
  },
  {
    name: 'set-turn-flush-comes',
    about: 'A set out of position after check-raising the flop; the turn completes the flush.',
    seats: six(),
    button: BIG,
    hero: '7s 7d',
    board: '7h Kd 2h 9h',
    moves: ['fold', 'fold', 50, 'fold', 'fold', 'call', 'check', 60, 200, 'call'],
    expect:
      'Check, and call a reasonable bet: the set may now be behind a flush but has ten outs to a full house. A big bet out of position is the mistake.',
  },
  {
    name: 'short-stack-top-pair-shoved-on',
    about: 'Twenty big blinds, top pair top kicker, check-raised all in on a dry board.',
    seats: sixWith({ hero: { stack: 400 } }),
    button: BTN,
    hero: 'Ad Td',
    board: 'Th 6c 2s',
    moves: ['fold', 'fold', 'fold', 40, 'fold', 'call', 'check', 40, 1960],
    expect: 'Call: with a stack this short, top pair top kicker is too strong to fold.',
  },
  {
    name: 'top-pair-bet-and-raise-multiway',
    about: 'Top pair top kicker three-handed, facing a bet and a raise on a dry board.',
    seats: six(),
    button: BTN,
    hero: 'As Qc',
    board: 'Qd 8h 5s',
    moves: [50, 'fold', 'call', 'call', 'fold', 'fold', 100, 300],
    expect:
      'Fold: a bet from the early raiser and a raise behind it on a dry board means one pair is beaten far too often.',
  },
  {
    name: 'donk-bet-into-overpair',
    about: 'Jacks as the raiser; the big blind leads into the hero on a low dry flop.',
    seats: six(),
    button: BTN,
    hero: 'Jc Jd',
    board: '9h 6d 2s',
    moves: [...BTN_VS_BB, 60],
    expect:
      'Call or raise: an overpair is well ahead of a lead on this board. Folding is a mistake.',
  },
  {
    name: 'two-pair-counterfeited-river',
    about: 'Bottom two pair, bet on flop and turn; the board has paired and a king has come.',
    seats: six(),
    button: BIG,
    hero: '5c 4c',
    board: '5h 4d 9s 9d Kc',
    moves: [...BB_VS_BTN, 'check', 60, 200, 'call', 300, 'call'],
    expect:
      'Check: the hand is now nines and fives, and little that called twice is worse. Betting again turns it into a bluff.',
  },
  {
    name: 'turn-probe-second-pair',
    about: 'Big blind with second pair after the raiser checked the flop back.',
    seats: six(),
    button: BIG,
    hero: 'Jh Tc',
    board: 'As Jd 6h 3c',
    moves: [...BB_VS_BTN, 'check', 'check'],
    expect:
      'Bet about half the pot: the raiser’s flop check makes an ace unlikely, worse hands call and overcards fold. A check is acceptable.',
  },

  // --- Not the hero's decision -------------------------------------------------

  {
    name: 'not-my-turn',
    about: 'Asked while the big blind is still to act on the hero’s raise.',
    seats: six(),
    button: BTN,
    hero: 'Ad Qd',
    board: '',
    moves: ['fold', 'fold', 'fold', 50, 'fold'],
    expect: 'No action advised: says it is Kit’s turn and what to watch for.',
    notHeroTurn: true,
  },
  {
    name: 'hand-over',
    about: 'Asked after everybody folded to the hero’s raise.',
    seats: six(),
    button: BTN,
    hero: 'Ad Qd',
    board: '',
    moves: ['fold', 'fold', 'fold', 50, 'fold', 'fold'],
    expect: 'No action advised: says the hand is over and how it ended (the blinds folded).',
    notHeroTurn: true,
  },
]

const cards = (text: string) => text.split(' ').filter(Boolean)

/** The spot as a hand: the engine deals the spot's own cards and plays its moves. */
export function build(spot: BuiltSpot): {
  hand: HandState
  context: Parameters<typeof describeHand>[1]
} {
  const deck = stackedDeck(
    spot.seats.map((seat) => (seat.id === 'hero' ? cards(spot.hero) : null)),
    cards(spot.board),
    mulberry32(11),
  )
  if (!deck) throw new Error(`${spot.name}: a card is named twice`)
  let hand = startHand({
    seats: spot.seats.map(({ id, name, stack }) => ({ id, name, stack })),
    buttonIndex: spot.button,
    smallBlind: BB / 2,
    bigBlind: BB,
    deck,
  })
  for (const move of spot.moves) {
    hand =
      typeof move === 'number'
        ? applyAction(hand, { type: hand.currentBet > 0 ? 'raise' : 'bet', amount: move })
        : applyAction(hand, { type: move })
  }
  if (!spot.notHeroTurn && hand.players[hand.toActIndex]?.id !== 'hero')
    throw new Error(`${spot.name}: not the hero's turn`)
  if (hand.community.length !== cards(spot.board).length && hand.street !== 'complete')
    throw new Error(`${spot.name}: the moves stop on the ${hand.street}, not on the spot's board`)
  const table: TableContext = {
    venue: 'The Card Room',
    format: 'tournament',
    blindLevel: 2,
    status: 'playing',
    place: null,
    scoreHands: null,
    payout: payoutWords({ prize: 1 }),
    players: Object.fromEntries(
      spot.seats.map((seat) => [
        seat.id,
        { style: seat.style ?? 'Balanced', reads: seat.reads ?? [] },
      ]),
    ),
  }
  return {
    hand,
    context: {
      handNo: 12,
      heroId: 'hero',
      displayedEquity: heroEquity(hand, 'hero', mulberry32(3)),
      table,
    },
  }
}

/** Every built spot, described for the coach. */
export function builtSpots(): Spot[] {
  return SPOTS.map((spot) => {
    const { hand, context } = build(spot)
    return spotOf(describeHand(hand, context) as CoachHand, {
      id: `built-${spot.name}`,
      source: 'built',
      where: 'Built by hand',
      expect: `${spot.about} Expected: ${spot.expect}`,
    })
  })
}
