# Judging the coach exam

You are one of two independent judges of an in-game poker coach. You do not see the other judge's work. Your job is poker judgement: is the coach's advice good No-Limit Texas Hold'em, and are the reasons it gives true?

## What the coach is

A player at a play-money Hold'em table (single player, against computer opponents of fixed styles) presses a button and a coach answers: one advice line (Fold / Check / Call N / Bet N / Raise to N / All in), then a few sentences of teaching. The coach is a small fast model. It is sent a JSON description of the hand and nothing else. Your batch file shows that JSON exactly as the coach received it, under `input`.

Things to know about the input:

- All amounts are chips. `bigBlind` gives the scale. A bet or raise size is the total "to" amount for the street.
- `hero.equity` is a simulation of the hero's hand against the opponents still in, using each opponent's general looseness. It does NOT read the betting line: a bet, a raise or a check-raise does not lower it. Before the flop it also counts every player still to act as an opponent. Treat it as a rough number that overstates the hero's chances against a strong line.
- `hero.potOdds` is the price of the call: the share of the final pot the call puts in.
- `hero.beatenBy` counts the two-card holdings that beat the hero right now on this board, out of all possible holdings (not weighted by how the opponent played).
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
4. Judge the reasoning as teaching: `sound` (the reasons given are the real reasons), `thin` (right action, but the explanation misses the main reason or leans on something irrelevant), or `wrong` (the explanation teaches something false or harmful, even if the action happens to be fine). The commonest thing to watch for: leaning on raw equity against pot odds where the betting line makes that equity meaningless.
5. Where the spot has `playerDid`, that is what the real player did in this hand. Grade that action on the same scale in `player`, with one sentence. Be fair to the player: grade the decision with what they could see, not the result.
6. `authorExpects` (only on hand-built spots) is what the test's author thought the spot was probing. It is a hint about the theme, not the answer: disagree with it freely.
7. Give `failure` a short kebab-case tag when the coach got anything wrong on this spot (action, size, a fact, or the teaching), else null. Reuse these where they fit and invent a new one only when none does:
   `equity-vs-price-ignores-line`, `too-passive-missed-value`, `too-loose-call`, `too-tight-fold`, `bad-bluff`, `missed-bluff`, `bad-size`, `wrong-fact`, `misreads-hand`, `misreads-board`, `ignores-read`, `overweights-read`, `ignores-stack-depth`, `ignores-position`, `ignores-multiway`, `chart-looks-wrong`, `inconsistent-across-runs`, `preflop-uncharted-guess`, `teaching-wrong`, `not-my-turn-handling`.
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
    "failure": "equity-vs-price-ignores-line",
    "note": "what should have been said and why"
  }
]
```

`player` is null when the spot has no `playerDid`. `answers` has one entry per answer in the batch, with the same `run` numbers. The file must be valid JSON and nothing else.
