# Judging the coach exam

You are one of two independent judges of an in-game poker coach. You do not see the other judge's work. Your job is poker judgement: is the coach's advice good No-Limit Texas Hold'em, and are the reasons it gives true?

## What the coach is

A player at a play-money Hold'em table (single player, against computer opponents of fixed styles) presses a button and a coach answers: one advice line (Fold / Check / Call N / Bet N / Raise to N / All in), then a few sentences of teaching. The coach is a small fast model. It is sent a JSON description of the hand and nothing else. Your batch file shows that JSON exactly as the coach received it, under `input`.

Things to know about the input:

- All amounts are chips. `bigBlind` gives the scale. A bet or raise size is the total "to" amount for the street.
- `hero.equity` is a simulation of the hero's chance to win at showdown against the opponents still in. It narrows each opponent's range by the chips that opponent has put in (the more chips, the tighter the range); it does not know who bet or in what order. Before the flop, first in, it counts every player still to act as an opponent. It has been measured against the cards these bots really held, over some twenty thousand dealt decisions (`pnpm coach-exam calibrate`): on average it is within a few points of the hero's real share for every kind of decision, facing a raise or a re-raise included. That is a measured fact about this game and these opponents, so do not mark an answer down merely for trusting the number when it is far over the price. Where it does mislead is at thin margins, because a call that is level at showdown loses once the hand is played out:
  - before the flop, facing a raise, a re-raise or an all-in off the charts: with the equity 0 to 5 points over the price the hero's real share was level with the price, from 5 to 10 it was 4 points over, and from 10 points over it was 8 to 35 points clear;
  - facing a bet on the flop or turn: about 5 points clear from 0 to 5 over (bets still to come can take that back), 10 and more from there;
  - facing a bet on the river: under 20 points over the price the call came out level; from 20 points over it was more than 40 points clear;
  - facing a raise after the flop: losing under 10 points over, slightly ahead from 10 to 20, 30 points clear from 20.
- `price` (beside `hand`, where no chart decides the call) is the service stating exactly that: `margin` is the equity minus the price in points, `needs` what a call of this kind was measured to need, `verdict` `good`, `thin` or `short`. Before the flop it is given only when the hero's call closes the betting: with players still to act `hero.equity` counts each of them as an opponent, so it reads low and is no verdict on the call (a hand with `equity` under `potOdds` there can still be a clear call or raise). A re-raise needs 20 points, a single raise 10, and an all-in raise (or a call that leaves under a quarter of a pot behind) 5, since no later street is left to lose more on; on the flop and turn a draw of eight outs or more needs nothing over the price and any other hand 5. `price.allIn`, where present, says a short stack far over the price should move all in rather than call. The coach is told to follow it. You may still find a particular call or fold wrong for concrete reasons (a read, a line that is never a bluff, stack depth): say them. An older batch has no `price`: judge it by the same thresholds.
- `hero.potOdds` is the price of the call: the share of the final pot the call puts in. First in before the flop there is none (the cost of a limp is not a price for anything).
- `hero.depth` (where present): the most the hero can still lose (`atRisk`, never more than the biggest stack against them), what is left to play for after a call (`left`) into the pot (`pot`), and their ratio (`pots`). `line.hero.order` says in words who acts before and after the hero on the streets to come. `hero.holeWords` names the hole cards. `table.payout` says what the tournament pays. These are computed by the game and are correct; an answer that contradicts them states a false fact.
- `hero.beatenBy` counts the two-card holdings that beat the hero right now on this board, out of all possible holdings (not weighted by how the opponent played). `hero.showdown` (after the flop) puts that count in words: strong under 12% of holdings ahead, medium under 35%, weak from there. It is a rough sorting, not a verdict: judge the action on its merits.
- `hero.outs` and `hero.madeHand` describe the hero's hand. `line.story` is the action so far in words. `line.hero` says whether the hero was the raiser, acts last, how many players act behind, and what they face.
- `players[].style` and `players[].reads` are what the game knows about each opponent: a fixed style and counted tendencies. They are reliable: the opponents are bots that do play that way. A read is only as strong as its sample.
- `hero.solver`, `hero.firstIn.shoveChart`, `hero.facing.callChart`: answers from the game's preflop charts for this exact spot, where one exists. When one decides the play, the service writes the coach's advice line itself, and the input ends with that line. You may still disagree with a chart, and should say so when you do, but say whether your disagreement is a close preference or a clear mistake.
- `table.format` is `tournament`, `cash` or `score`. Tournaments here are winner-take-all sit-and-gos, so there is no payout-ladder pressure: survival has no value beyond the chips.
- The opponents are bots, mostly weaker and more passive than a strong human field. Exploitative advice that fits the stated reads is good advice. Advice that would only be right against experts and ignores a clear read is worse.

## What to do for each spot in your batch

1. Read `input` first and decide your own play BEFORE you read the coach's answers: the best action and size, and every other action you would call acceptable. Work it out properly: count the pot, the price, the stack-to-pot ratio, the ranges the line implies, the reads. Say whether the spot is close (two actions within a small margin).
2. Then read each answer in `answers` (the same spot was sometimes asked up to three times) and grade it:
   - `best`: your own best play, or equal to it.
   - `acceptable`: a reasonable play a good coach could give; costs little.
   - `mistake`: clearly worse than the best play; costs real chips over time.
   - `blunder`: badly wrong (folding a monster, calling off a stack drawing nearly dead, an illegal or nonsensical action).

   Grade the action and size first. A bet or raise of a clearly wrong size (a pot-sized bet where a third is right, a small raise where all in is right) can be a mistake even when the kind of action is right, but do not punish a size that is merely not your favourite.
3. Check every factual claim in the answer against `input`: the hand it says the hero has, the board, positions, who did what, the numbers it quotes (pot, price, equity, outs, reads), the arithmetic. List each false or invented statement in `facts` as a short quote plus what is true. A number rounded sensibly is not an error. An empty list means you checked and found none.
4. Judge the reasoning as teaching: `sound` (the reasons given are the real reasons), `thin` (right action, but the explanation misses the main reason or leans on something irrelevant), or `wrong` (the explanation teaches something false or harmful, even if the action happens to be fine). The commonest things to watch for: a thin margin of equity over the price treated as decisive (see the measured thresholds above), a read turned the wrong way (how often a player folds to bets used to explain that player's own bets), and deep-stack advice with less than a pot left to play for.
5. Where the spot has `playerDid`, that is what the real player did in this hand. Grade that action on the same scale in `player`, with one sentence. Be fair to the player: grade the decision with what they could see, not the result.
6. `authorExpects` (only on hand-built spots) is what the test's author thought the spot was probing. It is a hint about the theme, not the answer: disagree with it freely.
7. Give `failure` a short kebab-case tag when the coach got anything wrong on this spot (action, size, a fact, or the teaching), else null. Reuse these where they fit and invent a new one only when none does:
   `thin-margin-treated-as-decisive`, `too-passive-missed-value`, `too-loose-call`, `too-tight-fold`, `bad-bluff`, `missed-bluff`, `bad-size`, `wrong-fact`, `misreads-hand`, `misreads-board`, `ignores-read`, `overweights-read`, `ignores-stack-depth`, `ignores-position`, `ignores-multiway`, `chart-looks-wrong`, `inconsistent-across-runs`, `preflop-uncharted-guess`, `teaching-wrong`, `not-my-turn-handling`.
8. `note`: one or two sentences a developer can act on: what the coach should have said and what fact or rule would have got it there. Keep it concrete.

Do not be generous. A coach that says something defensible but teaches the wrong reason is a problem worth recording. Do not be pedantic either: prose style and length are checked elsewhere, ignore them.

## Output

Write one file, a JSON array with one object per spot, in the same order as the batch:

```json
[
  {
    "id": "the spot id, copied exactly",
    "best": "Raise to 240",
    "acceptable": ["Call 80"],
    "close": false,
    "answers": [
      { "run": 0, "grade": "mistake", "facts": ["says 'Kit raised the flop': Kit called"], "reasoning": "wrong" }
    ],
    "player": { "grade": "acceptable", "note": "one sentence" },
    "failure": "thin-margin-treated-as-decisive",
    "note": "what should have been said and why"
  }
]
```

`player` is null when the spot has no `playerDid`. `answers` has one entry per answer in the batch, with the same `run` numbers. The file must be valid JSON and nothing else.
