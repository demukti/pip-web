// Short stacks beside the hand (live-state/short.mjs and the two rules at the
// top of live-state/solver.mjs). Swept over every hand, seat and stack rather
// than asserted on a few: the coach folded queen-seven on the button heads-up
// (2026-12-06) in a spot no hand-picked case had looked at.
import test from 'ava'
import { describeHand } from '@/lib/askCoach/hand'
import { houseRaise, raiserRange, reshoveRow } from '@/lib/askCoach/reshove'
import {
  MAX_STACK,
  MIN_STACK,
  SHOVE_SEATS,
  type ShoveSeat,
  classIndex,
  nashFor,
  shoveEv,
} from '@/lib/drills/shoveRange'
import { cardFromString, mulberry32 } from '@/lib/poker/cards'
import { type Action, type HandState, applyAction, startHand } from '@/lib/poker/engine'
import { HANDS, HEADS_UP, OPEN, VS_OPEN } from '../live-state/chart.mjs'
import { COACH_SYSTEM, coachInput } from '../live-state/coach.mjs'
import { RESHOVE, RESHOVE_STEPS, SHOVE_AT_15 } from '../live-state/short.mjs'
import { leadFor, positionFor, solverFor } from '../live-state/solver.mjs'

const hands = HANDS.split(' ')
const classes = hands.map((hand) => classIndex(hand))
const combos = (h: string) => (h.length === 2 ? 6 : h.endsWith('s') ? 4 : 12)
type Row = { best: string; also: string; gap?: string }
const open = OPEN as Record<number, Record<string, Row>>
const headsUp = HEADS_UP as Record<string, Row>
const reshove = RESHOVE as Record<string, Record<number, string>>
const shoveAt15 = SHOVE_AT_15 as Record<string, string>

const legal = {
  canFold: true,
  canCheck: false,
  canCall: true,
  callAmount: 10,
  canRaise: true,
  minRaiseTo: 20,
  maxRaiseTo: 0,
}

/** The shove chart's answer as the game sends it (`firstInFacts` in lib/askCoach/hand). */
function shoveChart(seat: ShoveSeat, stackBb: number, hand: string) {
  if (stackBb > MAX_STACK) return null
  const stack = Math.max(MIN_STACK, Math.round(stackBb))
  const value = shoveEv(classIndex(hand), { seat, stack }, nashFor({ seat, stack }).call)
  return {
    stackBb: stack,
    verdict: Math.abs(value.ev) <= value.band ? 'close' : value.ev > 0 ? 'shove' : 'fold',
    shoveValueBb: Math.round(value.ev * 100) / 100,
  }
}

/** A first-in spot at any depth, as the game describes it. */
const firstIn = (seat: ShoveSeat, stackBb: number, handClass: string, playersDealt = 6) => ({
  currentPlayerToAct: 'hero',
  bigBlind: 10,
  hero: {
    playerId: 'hero',
    firstIn: {
      seat,
      stackBb,
      handClass,
      playersBehind: { utg: 5, mp: 4, co: 3, btn: 2, sb: 1 }[seat],
      playersDealt,
      shoveChart: shoveChart(seat, stackBb, handClass),
    },
  },
  availableActions: { ...legal, maxRaiseTo: Math.round(stackBb * 10) },
})

/** One raise in front of the hero, as the game describes it. */
const facing = (seat: string, opener: string, stackBb: number, handClass: string, two = false) => ({
  currentPlayerToAct: 'hero',
  bigBlind: 10,
  hero: {
    playerId: 'hero',
    firstIn: null,
    facing: {
      kind: 'raise',
      seat,
      opener,
      raiseToBb: 2.2,
      playersDealt: two ? 2 : 6,
      stackBb,
      handClass,
    },
  },
  availableActions: { ...legal, callAmount: 12, maxRaiseTo: Math.round(stackBb * 10) },
})

const sign = (letter: string) =>
  letter >= '1' && letter <= '5' ? 1 : 'abcde'.includes(letter) ? -1 : 0
/** A firm line: one play, not a choice between two. */
const firm = (line: string | null) => line !== null && !line.includes(' or ')
const isFold = (line: string | null) => line === 'Fold.'

test('the short-stack tables: every pairing and step, every row whole', (t) => {
  const order = ['utg', 'mp', 'co', 'btn', 'sb', 'bb']
  const pairs = order.flatMap((opener, at) =>
    order.slice(at + 1).map((hero) => `${hero}_vs_${opener}`),
  )
  t.deepEqual(Object.keys(reshove).sort(), [...pairs, 'heads_up'].sort())
  t.deepEqual(Object.keys(VS_OPEN).sort(), pairs.sort())
  t.deepEqual(RESHOVE_STEPS, [8, 10, 12, 14, 16, 18, 20, 22, 25])
  for (const [name, rows] of Object.entries(reshove)) {
    t.deepEqual(Object.keys(rows).map(Number), RESHOVE_STEPS, name)
    for (const row of Object.values(rows)) t.regex(row, /^[0-5a-e]{169}$/, name)
  }
  t.deepEqual(Object.keys(shoveAt15), [...SHOVE_SEATS])
  for (const row of Object.values(shoveAt15)) t.regex(row, /^[SF-]{169}$/)
})

test('the stored tables are the ones the solvers write', (t) => {
  // The fifteen big blind row is the shove chart's own verdict, hand for hand.
  for (const seat of SHOVE_SEATS)
    hands.forEach((hand, at) => {
      const verdict = shoveChart(seat, 15, hand)?.verdict
      t.is(shoveAt15[seat][at], verdict === 'shove' ? 'S' : verdict === 'fold' ? 'F' : '-', hand)
    })
  // And a reshove row solved again comes out as stored, six-handed and heads-up.
  const btn = { hero: 'btn', opener: 'co', stack: 14, raiseTo: houseRaise('co', false) } as const
  t.is(reshoveRow(btn, raiserRange(open[20].co, classes), classes), reshove.btn_vs_co[14])
  const two = {
    hero: 'bb',
    opener: 'sb',
    stack: 12,
    raiseTo: houseRaise('sb', true),
    headsUp: true,
  }
  t.is(
    reshoveRow({ ...two, hero: 'bb', opener: 'sb' }, raiserRange(headsUp.open, classes), classes),
    reshove.heads_up[12],
  )
})

test('the reshove table reads like poker', (t) => {
  const share = (name: string, step: number) =>
    hands.reduce((sum, h, at) => sum + (sign(reshove[name][step][at]) > 0 ? combos(h) : 0), 0) /
    1326
  for (const [name, rows] of Object.entries(reshove)) {
    for (const step of RESHOVE_STEPS) {
      t.is(sign(rows[step][hands.indexOf('AA')]), 1, `${name} ${step}`)
      t.not(sign(rows[step][hands.indexOf('72o')]), 1, `${name} ${step}`)
    }
    // A shorter stack reshoves more hands, and never a wild share of them.
    t.true(share(name, 8) > share(name, 25), name)
    t.true(share(name, 8) < 0.65 && share(name, 25) > 0.04, name)
  }
  // More against a later raise, and more from the big blind than the button.
  t.true(share('bb_vs_btn', 14) > share('bb_vs_co', 14))
  t.true(share('bb_vs_co', 14) > share('bb_vs_utg', 14))
  t.true(share('bb_vs_utg', 14) > share('btn_vs_utg', 14))
})

test('rule 1, first in: the shove chart’s fold is a fold only where no other chart plays the hand', (t) => {
  let headsUpFolds = 0
  for (const seat of SHOVE_SEATS)
    for (const two of seat === 'sb' ? [false, true] : [false])
      for (let stack = MIN_STACK; stack <= MAX_STACK; stack++)
        hands.forEach((hand, at) => {
          const spot = firstIn(seat, stack, hand, two ? 2 : 6)
          const line = leadFor(spot)
          const where = `${seat}${two ? ' heads-up' : ''} ${stack} ${hand}`
          const verdict = spot.hero.firstIn.shoveChart?.verdict
          if (verdict === 'shove') t.is(line, `All in, ${stack * 10}.`, where)
          if (verdict === 'close') t.is(line, 'All in or fold.', where)
          if (verdict !== 'fold') {
            t.is(solverFor(spot), null, where)
            return
          }
          const node = two ? headsUp.open : open[20][seat]
          const played = node.best[at] !== 'F' && (two || node.gap?.[at] !== '0')
          const pushFold = seat !== 'sb' && stack < 10
          if (played && !pushFold) {
            t.regex(line ?? '', /^(Limp|Raise) or fold\.$/, where)
            t.true(solverFor(spot)?.close, where)
          } else t.is(line, 'Fold.', where)
          if (two && stack === 14 && isFold(line)) headsUpFolds += combos(hand)
        })
  // Heads-up at fourteen big blinds the button folded half its hands; now only
  // the ones the heads-up chart folds too.
  t.true(headsUpFolds / 1326 < 0.1)
})

test('rule 2, first in: no firm play turns into a firm fold between one stack and the next', (t) => {
  for (const seat of SHOVE_SEATS)
    for (const hand of hands) {
      let before = leadFor(firstIn(seat, 15, hand))
      for (let stack = 15.5; stack <= 100; stack += 0.5) {
        const line = leadFor(firstIn(seat, stack, hand))
        if (firm(before) && firm(line))
          t.is(isFold(before), isFold(line), `${seat} ${hand} ${stack - 0.5} → ${stack}`)
        before = line
      }
    }
  // The button's twos: all in at twenty, a fold at twenty-five, close between.
  t.is(leadFor(firstIn('btn', 20, '22')), 'All in, 200.')
  t.is(leadFor(firstIn('btn', 23, '22')), 'All in or fold.')
  t.is(leadFor(firstIn('btn', 25, '22')), 'Fold.')
  t.regex(
    solverFor(firstIn('btn', 23, '22'))?.verdict ?? '',
    /at 20 big blinds .+ at 25 it is a fold/,
  )
})

test('rule 1, facing a raise: an all-in that beats folding is never a fold, one that loses is never advised', (t) => {
  for (const [name, rows] of Object.entries(reshove)) {
    const two = name === 'heads_up'
    const [seat, opener] = two ? ['bb', 'sb'] : name.split('_vs_')
    for (let stack = 6; stack < 25; stack += 0.5) {
      const low = RESHOVE_STEPS.findLast((each: number) => each <= stack) ?? RESHOVE_STEPS[0]
      const high = RESHOVE_STEPS.find((each: number) => each >= stack) ?? low
      hands.forEach((hand, at) => {
        const spot = facing(seat, opener, stack, hand, two)
        const line = leadFor(spot)
        const entry = solverFor(spot)
        const where = `${name} ${stack} ${hand}`
        const [a, b] = [sign(rows[low][at]), sign(rows[high][at])]
        t.truthy(entry, where)
        t.truthy(entry?.position, where)
        if (a > 0 && b > 0) {
          t.false((line ?? '').toLowerCase().includes('fold'), where)
          t.is(
            line,
            seat === 'bb' ? 'All in or call.' : `All in, ${Math.round(stack * 10)}.`,
            where,
          )
        } else {
          t.false((line ?? '').startsWith('All in,'), where)
          if (a < 0 && b < 0) t.false((line ?? '').includes('All in'), where)
        }
        // A firm fold needs the deep chart to fold the hand too, and never from the big blind.
        if (isFold(line)) {
          t.true(a < 0 && b < 0 && seat !== 'bb', where)
          const deep = (VS_OPEN as Record<string, Row>)[name]
          t.true(deep.best[at] === 'F' && deep.also[at] === '-', where)
        }
      })
    }
  }
})

// ---------------------------------------------------------------------------
// The three hands the investigation began with, dealt on the real engine.

function deal(
  seats: [string, number][],
  button: string,
  blinds: [number, number],
  hole: string,
  before: Action[] = [],
) {
  let hand: HandState = startHand({
    seats: seats.map(([id, stack]) => ({ id, name: id, stack })),
    buttonIndex: seats.findIndex(([id]) => id === button),
    smallBlind: blinds[0],
    bigBlind: blinds[1],
    rng: mulberry32(7),
  })
  // Put the hand in the hero's seat, trading its cards for wherever they were.
  const hero = hand.players.find((player) => player.id === 'hero')
  if (!hero) throw new Error('no hero')
  const want = hole.split(' ').map(cardFromString)
  const piles = [hand.deck, ...hand.players.filter((p) => p !== hero).map((p) => p.hole)]
  want.forEach((card, i) => {
    for (const pile of piles) {
      const at = pile.findIndex((each) => each.rank === card.rank && each.suit === card.suit)
      if (at >= 0) pile[at] = hero.hole[i]
    }
  })
  hero.hole = want
  for (const action of before) hand = applyAction(hand, action)
  return describeHand(hand, { handNo: 1, heroId: 'hero' })
}

test('queen-seven on the button heads-up at fourteen big blinds is a limp or a fold, never just a fold', (t) => {
  const hand = deal(
    [
      ['hero', 3_215_604],
      ['ingrid', 2_784_396],
    ],
    'hero',
    [100_000, 200_000],
    '7s Qh',
  )
  t.like(hand?.hero?.firstIn, { seat: 'sb', playersDealt: 2, stackBb: 13.9 })
  t.is(hand?.hero?.firstIn?.shoveChart?.verdict, 'fold')
  t.is(leadFor(hand), 'Limp or fold.')
  t.like(solverFor(hand), { play: 'limp', close: true, options: ['limp', 'fold'] })
  t.regex(solverFor(hand)?.position ?? '', /you act last/)
})

test('threes first in with four behind at seventeen big blinds stay a fold: both charts fold them', (t) => {
  const hand = deal(
    [
      ['sal', 1_543_605],
      ['hero', 1_022_297],
      ['ingrid', 1_677_102],
      ['laurent', 1_301_072],
      ['kenji', 455_924],
    ],
    'laurent',
    [30_000, 60_000],
    '3s 3h',
  )
  t.like(hand?.hero?.firstIn, { seat: 'mp', playersBehind: 4, stackBb: 17, shoveChart: null })
  t.is(leadFor(hand), 'Fold.')
  t.is(shoveAt15.mp[hands.indexOf('33')], 'F')
})

test('twos on the button against a raise at twenty-one big blinds: no all-in, a call or a fold', (t) => {
  const hand = deal(
    [
      ['sal', 2_259_141],
      ['hero', 843_855],
      ['ingrid', 1_161_468],
      ['laurent', 715_536],
      ['kenji', 1_020_000],
    ],
    'hero',
    [20_000, 40_000],
    '2h 2c',
    [{ type: 'raise', amount: 105_095 }, { type: 'fold' }],
  )
  t.like(hand?.hero?.facing, { kind: 'raise', seat: 'btn', opener: 'mp', stackBb: 21.1 })
  t.is(leadFor(hand), 'Call or fold.')
  const entry = solverFor(hand)
  t.regex(entry?.verdict ?? '', /^Not a hand to move all in with/)
  t.regex(entry?.note ?? '', /flop a set/)
  t.regex(entry?.position ?? '', /You have position on them/)
})

test('who acts last is said in every preflop spot where it is settled', (t) => {
  // Heads-up on the button with a shove-chart answer and no chart entry.
  const aces = firstIn('sb', 12, 'AA', 2)
  t.is(solverFor(aces), null)
  t.regex(positionFor(aces) ?? '', /you act last/)
  t.regex(JSON.parse(coachInput(aces)).position, /you act last/)
  // Not twice: an entry that carries it is the only place it is said.
  const sent = JSON.parse(coachInput(facing('btn', 'co', 14, 'AJo')))
  t.truthy(sent.solver.position)
  t.false('position' in sent)
  // Facing an all-in, which no chart entry answers.
  const shoved = facing('bb', 'btn', 9, 'A9o')
  const allIn = {
    ...shoved,
    hero: { ...shoved.hero, facing: { ...shoved.hero.facing, kind: 'shove' } },
  }
  t.regex(positionFor(allIn) ?? '', /out of position/)
  // First in at a longer table it depends on who calls: nothing.
  t.is(positionFor(firstIn('co', 30, 'AA')), null)
  t.is(positionFor(null), null)
  t.regex(COACH_SYSTEM, /"position" beside the hand/)
  t.regex(COACH_SYSTEM, /solver\.options/)
})

test('what has a chart and what does not, so a gap is a line here and not a surprise', (t) => {
  // Covered: first in at every depth, two-handed to six-handed.
  for (const stack of [6, 12, 15, 17, 22, 40, 100]) {
    t.truthy(leadFor(firstIn('btn', stack, '72o')) ?? solverFor(firstIn('btn', stack, '72o')))
    const two = firstIn('sb', stack, '72o', 2)
    t.truthy(leadFor(two) ?? solverFor(two), `heads-up ${stack}`)
  }
  // Covered: one raise in front at every depth.
  for (const stack of [5, 12, 24, 25, 60]) t.truthy(solverFor(facing('btn', 'co', stack, 'AJo')))
  // Not covered, and the model decides on the price (docs/ask-coach.md → "Not covered"):
  // a raise bigger than three and a half big blinds, and an all-in past fifteen.
  const big = facing('btn', 'co', 14, 'AJo')
  big.hero.facing.raiseToBb = 4
  t.is(solverFor(big), null)
  const deep = facing('bb', 'btn', 40, 'A9o')
  t.is(
    solverFor({ ...deep, hero: { ...deep.hero, facing: { ...deep.hero.facing, kind: 'shove' } } }),
    null,
  )
  // Nor anything the game does not name as first in or facing one player:
  // limpers at a longer table, a raise and a caller, a re-raise after the hero's own raise.
  t.is(
    solverFor({
      currentPlayerToAct: 'hero',
      hero: { playerId: 'hero', firstIn: null, facing: null },
    }),
    null,
  )
})
