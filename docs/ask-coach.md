# The coach

Coaching on the hand in front of you, inside the game, only when you ask. Press the
lightbulb in the corner of your own panel (A on a keyboard) and an answer streams into
a card over your own hand: the first line is the advice ("Call 6."), then why. A hand
you don't ask about costs nothing and sends nothing.

In code it is `askCoach` (`src/lib/askCoach/`), never plain `coach`: upstream's
`lib/coach.ts` is the Second opinion read (docs/review.md), a different thing. The
player sees "Coach"; it was called "Ask Pip" until 2026-11-16, renamed because the
answer is not Pip talking.

Status (2026-11-16): live on the fork's `main`, follow-ups included. Each push to
`main` deploys the game and the Worker together (`deploy-pip-tutor.yaml`, a new Worker
version each time: `wrangler deployments list --config live-state/wrangler.jsonc`
shows the live one). Deploy the Worker by hand only alongside the game
it serves: a game with follow-ups needs a Worker that reads `thread`, or each
follow-up is answered as the first question again. It replaces
the ChatGPT coaching ("Pip Live"), which is archived at the tag `archive/chatgpt-live`
with its docs in [archive/](./archive/live-coaching.md). The poker rules are
unchanged; the engine gained one pure helper, `showsHoleCards`.

Why it replaced ChatGPT: ChatGPT answers took 12–17 seconds (measured 2026-11-16),
and almost none of that was the service (every read 22–62 ms). The model worked twice
per question, once to decide to fetch the hand and once to answer. The coach sends the
hand with the question and answers in one model pass: first words in about a second.

## How it flows

1. The player presses the lightbulb (`src/components/table/AskCoach.tsx`). The game
   describes the hand at that moment (`src/lib/askCoach/table.ts` → `hand.ts`): only
   what the player can see, plus the table around it (venue, level, each seat's
   style line and "Your reads", derived as `PlayerDialog` derives them, each read
   with the count behind it: "Waits for real hands: plays 14% of 212 hands". The
   coach is told a read speaks only for its own street, so a tight player's bet is
   not strong for being theirs; see docs/game-flow.md → "Reads").
2. `AskCoachSession` (`session.ts`) sends `POST /coach` with this browser's token and
   `{ hand, settings }` (`connection.ts`), and for a follow-up `thread` too (see
   [Follow-ups](#follow-ups)).
3. The Worker (`live-state/worker.mjs`) checks the question's shape (at most 64 KB,
   `hand` an object or `null`, `thread` as `coachThread` takes it), then asks the Durable Object (`devices.mjs`), which
   checks the token and the rate (6 questions a rolling minute, across every browser).
4. `live-state/coach.mjs` streams one Claude answer back as NDJSON: `text` lines, then
   one `done` or `error` (with a message fit to show the player). The game reads the
   body to its very end: a body left half-read keeps the request open, and the Worker
   then never finishes or logs it.
5. Acting on the advice, asking again, the next deal or leaving the table aborts the
   model call at once, so the rest is never generated or billed. Closing the card does
   not: the answer keeps arriving, hidden, so the button can bring it back. On Cloudflare a dropped connection does not
   cancel the response body, so the incoming request's own signal does it; that needs
   the `enable_request_signal` compatibility flag in `wrangler.jsonc`. A cancelled body
   is the second trigger, for any other host.

Nothing runs in the background: the game store has no coach code at all. One
subscription, started in `AppBoot`, remembers what the store forgets (a spectator's
finishing place and the deal's last equity estimate) so the description can be built
when asked.

## Signing in

The service has one owner. Settings → Coach asks once for the service URL and the
owner key; the service answers with a token for this browser, and the browser keeps
only that (localStorage `pip.ask-coach.v1`: the URL and the token, never the key).
Signed out, the table shows no button at all.

- A browser stays signed in until 30 days after its last question.
- At most 5 browsers; signing in a sixth signs out the one used longest ago.
- **Sign out** in Settings revokes that browser's token on the service.
- Rotating `OWNER_KEY` signs every browser out on the next request.
- The service stores each token's SHA-256 hash, never the token or the key.

A refused token (expired, signed out elsewhere, key rotated) signs the browser out and
Settings says why.

## The model

`claude-opus-5-6` since 2026-12-28 (`claude-sonnet-5-6` from 2026-12-24,
`claude-sonnet-5-5` before), effort `low`, at most 2048 tokens (1024 until 2026-12-24),
with the API's server-side refusal fallback (`fallbacks: "default"`, beta
`server-side-fallback-2026-07-01`). [The second exam](#the-second-exam-2026-12-27) chose
it: fewer mistakes in the advice, better replies to follow-up questions, and first words
at 0.9 s at the median where Sonnet 5.6 had them at 2.7 s (it thinks only on the hands
that need it; the card shows "Reading the table…" meanwhile, and a chart's advice line
still arrives at once). It costs 1.7 cents an answer against 1.0. `COACH_MODEL` in the
Worker's environment overrides the model without a code change; set it to
`claude-sonnet-5-6` to go back. `COACH_EFFORT` does the same for the
effort (`low` unless set), which is how the exam compares one.

The first choice, measured on four made-up spots (2026-11-16):

| Model | First words | Whole answer | Note |
| --- | --- | --- | --- |
| Sonnet 5.5, low effort | 0.7–1.0 s | 1.7–2.2 s | Chosen: cleanest advice |
| Sonnet 5.5, thinking off | 0.6–1.1 s | 1.6–2.7 s | No faster in practice |
| Haiku 5.5, thinking off | 0.9–1.7 s | 1.7–2.7 s | Gave the wrong outs for a straight draw |
| Opus 5.5, low effort | 2.3–3.1 s | 3.4–4.3 s | Good, slowest |

About 2,480 tokens in and 100–220 out (2026-11-18, with the charts): roughly 0.7 cents a
question before caching. A follow-up sends the whole conversation again, about 200
tokens more each time. Since 2026-11-28 the rules are about 1,900 tokens (the betting
rules and the story's description), which the cache carries, and the hand is about 120
tokens smaller on a hand with ten actions: the story in words replaced the raw action
log (measured in characters, `pnpm coach-spots --dry`).

**Caching.** The fixed rules (`COACH_SYSTEM`, 1,197 tokens by the API's count,
2026-11-18; about 1,900 by character count since 2026-11-28) carry the only cache mark, so every question shares one entry, whatever its
length setting or notes. The entry lasts 5 minutes from its last use. A question within
5 minutes of the last one reads the rules for about 0.01 cents instead of 0.24, so it
costs about a third less. The first question after a pause writes them for about 0.06
cents extra. Caching pays once more than about one question in five reads the entry.
The hand, the conversation and the settings are not cached: most questions get no
follow-up, and writing the whole first question to save about 0.2 cents on a follow-up
would cost more than it saves. Sonnet 5.5 caches nothing under 512 tokens, so if the
rules are ever cut below that, take the mark off. A changed byte in the rules starts a
new entry; that is expected after an edit. `ask_coach_answer` logs `cacheReadTokens`
and `cacheWriteTokens`.

**What the model sees.** Fixed rules (`COACH_SYSTEM`): the answer's shape; no advice
when it is not the hero's turn or the run is over; the description's own equity, pot
odds and hand name rather than its own arithmetic; the opening chart's play or the shove
chart's for a first move before the flop ([The opening chart](#the-opening-chart)); after
the flop, the board facts for what beats the hero and the outs ([After the
flop](#after-the-flop-the-board-facts)); the story of the hand for who raised, who has
the initiative, what the hero faces and who acts last ([The story of the
hand](#the-story-of-the-hand)); the betting rules for why a bet is made at all
([Betting after the flop](#betting-after-the-flop-the-rules)); legal
actions only; reads only when present; never a guessed card; chips without a currency
sign; nothing about earlier hands, which the coach does not have. Then the player's
length, then the player's notes, told to yield to the rules. The user message is
`{ hand }`, exactly as the game sent it (at showdown every face-up hand is named, the
losers' too: unnamed, the model ranked a losing straight itself and corrected itself
mid-answer, "Wait, correction", 2026-11-18), with `solver` beside it when the chart answers
the spot and `shown` when the service has already written the advice line. The rules end with how to answer a
follow-up: the question itself, in plain words, no advice line unless asked what to
do, within the length's sentences.

## The opening chart

Folded round to you before the flop, the coach is handed a chart's answer for your exact
seat, stack and hand, so the advice is a known baseline and not what the model
remembers. Added 2026-11-18. It covers that one decision (about half of all first
preflop decisions, by a count over 2,400 simulated hands at six venues); every other
spot is still the model's judgment on the game's own equity and pot odds.

**It is a baseline, not a way to beat Pip.** The chart says what holds up against
anybody. Nothing in it is tuned to how Pip's own opponents play, on purpose: advice bent
to one pool of players stops being true at the next table. Adjusting to opponents is
the coach's job, out loud, from the reads the table shows ("the standard play is a
raise; these two call everything, so with a hand this close, folding is fine").

**Two charts, by stack.** The game names the spot in `hero.firstIn`
(`firstInFacts` in `hand.ts`): the chart seat (by players behind, the engine's
`firstInSpot`), the stack in big blinds against the biggest behind, and the hand class.

- **Fifteen big blinds or fewer:** the game adds `shoveChart`, from the shove chart Pip
  already teaches (`lib/drills/shoveRange`): shove, fold or close, and what shoving is
  worth. Its fold is not always the answer: see [Short stacks](#short-stacks-two-rules).
- **Above fifteen:** the service looks the spot up in Pip's opening chart
  (`live-state/chart.mjs`, read by `live-state/solver.mjs`) and sends the model a `solver`
  entry beside the hand. Heads-up the small blind is the button, a different game with
  its own chart (below; from fifteen to sixty big blinds it is a starting point and the
  model decides), and with more than five players behind the entry says to play
  tighter than the six-handed chart.

**What the chart holds.** For five seats at ten stack steps (20 to 100 big blinds; the
nearest answers), one answer a hand: the play (raise, shove, limp from the small blind,
or fold), another play worth the same if there is one, the best of the rest, and how
much better the play is than that, as one of six sizes. The coach is given words, never
decimals: "folding gives up about a quarter of a big blind". A hand with nothing clearly
worse is **close**.

**How it was built** (`pnpm coach-chart`, `scripts/coach-chart.ts`): from published
six-handed solver ranges and Pip's own shove solver, and it is neither of them.

- Values are read between the solved depths, so the steps are Pip's own.
- Shoving is an option the published ranges never consider. Up to 30 big blinds Pip's
  solver prices it against equilibrium callers, and it is the play where it beats
  everything else by a tenth of a big blind (a quarter from the small blind). At 20 big
  blinds that is the button's small pairs and a few suited broadways, and most aces
  and pairs from the small blind.
- Two plays within a twentieth of a big blind are the same choice.
- At the deep steps a second, independent solver is asked whether it opens the hand; a
  disagreement would make the hand close. There are none: every hand the two disagree
  on was already close.
- The raise size is the house's: 2 big blinds up to the 35 step and 2.5 above, and half
  a big blind more from the small blind.

The source ranges sit in `private/sets/` on the machine that builds the chart, which git
ignores. A clone does not need them: the chart is checked in.

**Facing a raise, and heads-up** (added 2026-11-18, second step). The game also names
`hero.facing` (`facingFacts` in `hand.ts`): exactly one player in ahead of you before the
flop and you have not acted. That is one raise with nobody else in (no limper before
it, no caller after it, the raiser not all in), or the small blind's limp heads-up.
`VS_OPEN` in the chart file answers the first for all fifteen seat pairings, and
`HEADS_UP` answers two-handed play: the small blind's first move, and the big blind
against its raise or its limp. By the same count these are about a fifth of first
preflop decisions, the largest gap the opening chart left.

These come from published ranges solved at 100 big blinds without rake, which have
frequencies and no values, so they keep less: the play taken most often, and a second
one when it is taken at least 30% of the time, which makes the hand close. There is no
"how much it matters" for them. And they are one depth, so the service is strict about
where they apply: from 60 big blinds (the smaller of the two stacks) they decide like the
opening chart; from 25 to 60 the entry is marked close, its verdict is worded as a
starting point, and a `note` says the chart fits loosely and to re-raise only a hand
worth getting all in with, so the model decides (the first live hand in this range
re-raised 6-5 suited with a third of the stack, straight off the deep chart); under 25 the reshove table answers instead ([Short stacks](#short-stacks-two-rules)), and against a raise of more than 3.5 big blinds there is
no entry. A re-raise is sized at three times the raise, four from the blinds. The entry
also says who acts last after the flop (`position`): on the first live facing-a-raise
hand the model called the cutoff out of position against a hijack raise, so it is now
told and not left to work it out from seat names.

**Pot odds are on the chips the call can win** (2026-11-29). When a bigger stack is all
in, `hero.potOdds` leaves out the part of the bet the hero cannot match (`winnablePot` in
`lib/coach.ts`, the same pot the read on the finished hand prices). Against the whole
bet, a 94,000 call into a 147,000 shove read as 37% where it is 47%.

**Calling an all-in** (added 2026-11-18). When the one raise in front of you is all in,
`hero.facing` is a `shove`. If the smaller of the two stacks is fifteen big blinds or
fewer, the game adds `callChart` (`callFacts` in `hand.ts`, over `shoveCall` in
`lib/drills/shoveRange`, which the read on the finished hand scores the same call by) from the shove chart it
already teaches: the equilibrium calling range for your seat against the equilibrium
shoving range for the shover's. Its verdict is call, fold or close (the range mixes the
hand, or the call's value is inside the chart's sampling margin), with what calling wins
over folding if nobody behind comes in too. This is Pip's own data and exact for the
depth, so there is no loose zone (the sampling margin is used for the verdict and not
sent: on the first live call the model quoted it as the size of the edge): a deeper all-in simply has no `callChart`, and the
model decides it on equity and the price as before. The rules tell the model the
verdict outranks the equity-against-pot-odds comparison here, because that equity is
against a guessed range and this is against the shover's real one.

**Who decides, and the instant advice line.** The line says what the charts prove and no
more, in one of three forms (2026-12-06):

| Form | When | Line 1 | The model |
| --- | --- | --- | --- |
| One play | every chart that covers the spot agrees | "Fold.", "Raise to 25." | explains, never reverses |
| A choice | the charts rule a play out, or call it close, and do not pick | "Limp or fold.", "All in or call." | starts line 2 with the one it picks ("Call 500."), then why |
| Nothing | no chart | the model's own | decides |

A choice names only the plays left, never the one ruled out: why a shove is out is for
the text under it. Before this a close hand had no line at all, and a line was one play
even where the chart had priced only part of the answer, so the text under it argued
with it ("the chart's answer is fold… calling is a close alternative").

Where the play is clearly the standard one,
the chart decides: the service sends the advice line itself ("Raise to 25.", `leadFor`)
before the model has been asked, and gives it to the model as `shown`: line 1 of the
model's own answer, to be carried on from as if it had written it. (Until 2026-12-05 the
rule said the line was "already on the player's screen" and to "agree with it", and the
answers said so: they referred to what was shown and read as a reply to somebody else's
opinion. The rules now also forbid naming the message's fields or a "default".) Where the hand is close, the model decides and writes the line
as usual. The same goes for the shove chart's shove and fold, and for its call and fold
against somebody else's all-in. On a follow-up the
service never writes a line. The entry also carries the **pattern** ("the weakest
offsuit king the CO plays at this depth is KTo; K9o is first played from the BTN"), so
an answer teaches a rule and not one hand.

## Short stacks: two rules

On 2026-12-06 the coach told a player to fold queen-seven on the button heads-up with
fourteen big blinds. Nothing was miscounted: the shove chart said shoving loses, and
"shoving loses" was shown as "Fold.". An investigation of that tournament found the
same flaw behind every odd answer, and `live-state/solver.mjs` now keeps two rules.

**1. A chart speaks only for the plays it priced.** The shove chart prices an all-in
against a fold and nothing else.

- *Shoving loses* takes the all-in away. It is a fold only if no other chart plays the
  hand. First in with fifteen big blinds or fewer, a hand the opening chart clearly
  raises or limps at twenty (heads-up: the heads-up chart) gets "Raise or fold." or
  "Limp or fold." and an entry that says why (`notAShove`). Outside the small blind
  that starts at ten big blinds (`PUSH_FOLD_BELOW`); under it, all in or fold stands.
- *Shoving wins* is a floor: folding is wrong, and a call may still be better.

**2. A firm line needs the charts either side of the stack to agree.** The opening
chart answers from its nearest step, and the shove chart's fifteen is read as the step
under twenty (`SHOVE_AT_15`). Where the two steps around a stack part on playing the
hand at all, it is close (`acrossTheJoin`): twos on the button were all in at 22 big
blinds and a fold at 23, and are now "All in or fold." between the two steps.

**The reshove table** (`RESHOVE` in `live-state/short.mjs`, written by `pnpm
coach-short`). One raise in front and under twenty-five big blinds had no chart, and
the model's one rule there, equity against pot odds, cannot see an all-in: asked 80
times it never advised one, folded ace-jack on the button and called off a fifth of a
ten big blind stack with twos. The table prices moving all in against folding for all
fifteen seat pairings and heads-up, at nine depths from 8 to 25 big blinds
(`lib/askCoach/reshove.ts`): the raiser holds what the opening chart plays from that
seat at its shortest steps, and who calls is solved by the fictitious play the shove
chart uses. Read at the steps either side of the stack, under rule 1:

| The all-in | Outside the big blind | Big blind |
| --- | --- | --- |
| beats folding at both steps | "All in, N." | "All in or call." (it closes the action at a price) |
| loses at both | "Fold." if the deep chart folds the hand too, else "Call or fold." | "Call or fold." |
| close | "All in or fold." | no line |

It is solved against the smallest raise (2 big blinds, 2.5 from the small blind),
which leaves the least to win, so a bigger raise only makes an all-in better than it
says. Unlike the opening chart it needs nothing outside the repository to rebuild.

**Who acts last is said in every preflop spot where it is settled**: heads-up, and
facing a raise or an all-in. An entry carries `position`; where there is no entry the
service sends `position` beside the hand (`positionFor`). An answer with no chart
entry had called the heads-up button "out of position".

**Not covered** (the model decides, on the price): a raise of more than 3.5 big blinds;
an all-in for more than fifteen; limpers at a table of three or more; a raise and a
caller; a re-raise after the hero's own raise; heads-up first in between fifteen and
twenty-five, where the shove is not priced. `tests/askCoachShort.test.ts` lists them,
so a gap is a line there and not a surprise.

**Known and left alone.** `hero.equity` before the flop counts every player still to
act as an opponent (`showdownField`, upstream's), so facing a raise it reads low
against the pot odds; the rules now say so and give the all-in-or-fold question to the
table. Since 2026-12-24 it is measured ([The price of a call](#the-price-of-a-call)):
the estimate is within a few points of the truth, and first in no price is sent beside
it at all. The opening chart's values come from ranges solved with rake, which a
tournament does not have, so its small pairs are on the tight side (threes fold first
in with four behind up to 85 big blinds). Both need measuring before they are changed.

**What it costs an answer.** Nothing: the chart is 40 KB inside the Worker, a lookup is
under a tenth of a millisecond, and no storage is read. In a clear spot the first words
no longer wait for the model at all. The question grows by about 400 tokens (the rules
by about 290, the entry by about 95; measured in characters, 2026-11-18). `ask_coach_answer` logs `solver` (the hand went
with an entry) and `lead` (the service wrote the advice line).

## After the flop: the board facts

From the flop on, while the hero is still in the hand, the game adds two facts beside
the hand name and equity (`src/lib/askCoach/board.ts`, added 2026-11-19). Before them,
everything the model said about the board was its own reasoning, and that is where its
mistakes were: Haiku miscounted a straight draw's outs in testing, and on a live hand
Sonnet said a straight would beat a full house. They are the counterpart to the
opening chart: the game works the poker out and the model explains it.

- **`hero.madeHand`:** the made hand said exactly, and which of the hero's own cards
  are in it (`src/lib/askCoach/made.ts`, Hold'em only, from the flop on). Added 2026-11-19 after the model, given only `handName`
  ("Pair"), twice told a player with A5 on 4 T 8 8 they had "a pair of aces": the pair
  is the board's eights and the ace only a kicker. Now it reads "A pair of eights. The
  eights are on the board, not from your cards. Your ace (As) and five (5c) play only
  as kickers." The brief says the hand the same way ("You have a pair of eights.").
  Since 2026-11-28 it also says where a pair or three of a kind stands, in the words a
  player learns them by: "A pair of kings, top pair.", "second pair", "middle pair",
  "bottom pair", "an overpair to the board", "an underpair: the board has one card
  above it", "a set" or "trips". The betting rules turn on exactly these words (top
  pair with a weak kicker is a medium hand; a set is strong), so the game says them
  rather than leaving the model to place the pair against the board.
- **`hero.beatenBy`:** every holding that beats the hero's hand on this board right now,
  grouped by the hand it makes, strongest first, with the count out of every holding the
  hero can't rule out. A group lists its hole-card classes ("KK", "KJ", "AKs" when only
  the suited ones do it) when there are at most eight, and only its count past that
  (any two hearts for a flush). A chop is not a beat. Tens full on J J T K is beaten by
  12 of 1,035: J-J, K-K, K-J and J-T, and no straight.
- **`hero.outs`:** on the flop and turn, the next cards that move the hero up a made
  hand, grouped by that hand, with the hero's own cards playing: a card that pairs the
  board for everyone is not an out. A group gives its `suit` when it is one suit (a
  flush draw is "any heart") and its `ranks` otherwise. Null on the river.

They count what exists, not what an opponent holds: the rules say how likely an opponent
is to hold one is for the equity and the reads, so a short list of strong hands doesn't
make the model timid. Neither names a card: they are counts, classes, ranks and suits, so
nothing in them looks like the deck (`tests/askCoachBoard.test.ts` holds that). They
are absent before the flop, once the hand is over, after the hero folds, and while a
Mystery Card is face down.

**What it costs.** About a quarter of a millisecond in the browser, only when the player
asks: 1,035 holdings and 46 cards through `rank7`'s fast evaluator. Left out on purpose:
the hands behind now that could pass the hero later. The equity already weighs them, and
listing them is where the question would start to grow.

## The story of the hand

From 2026-11-28 the description carries `hand.line` (`src/lib/askCoach/line.ts`) in
place of the raw action log it used to send (`actionHistory`, one record per action).
It is read off the engine's own log through the pure helpers the table's AI reads its
own story with (`lib/poker/ai/line.ts`: `preflopAggressor`, `checkRaised`), so the
coach and the bots agree on who raised.

- **`line.story`:** who did what, street by street, in order, in words: "Preflop: Dana
  (HJ) raised to 30, you (CO) called, Sam (BB) called. Flop: Sam checked, Dana bet 60,
  you called, Sam folded. Turn: Dana checked." The hero is "you"; a preflop call of the
  big blind is a limp. It holds everything the raw log held, in about half the
  characters, and in the order a player would tell it.
- **`line.preflop`:** how many raises there were (0 is a limped pot, 2 a three-bet
  pot) and the last preflop raiser.
- **`line.lastAggressor`:** who made the last bet or raise of the hand, and on which
  street: who has the initiative.
- **`line.streetUnbet`** and **`line.liveOpponents`**.
- **`line.hero`:** whether the hero has the initiative, the streets the hero bet or
  raised (`betOn`: a flop bet after a preflop raise is a continuation bet, a turn bet
  after it a second barrel), `actsLast` (whether the hero acts after every opponent
  still in, on each street after the flop), `behind` (how many opponents are still
  to act behind the hero on this street, should the hero check or call; added 2026-11-29
  after the model, with only `actsLast` to go on, called the hero "first to act among
  the players left" once the big blind had checked), and `facing`: what the hero owes now, a
  bet, a raise or a check-raise, who made it, and whether it came after the hero's own
  bet. Null once the hero folds or the hand is over; the story goes on, for explaining
  a finished hand.

Why: the model was handed the log and left to work the story out of it, and that is
where it slipped. On a live hand (2026-11-18) it called the cutoff out of position
against a hijack raise with every position in the log in front of it; the chart's
`position` field fixed that one spot, and this fixes the rest of them. A check-raise,
a three-bet pot, who holds the initiative and who closes the street are facts the log
determines completely, so the game states them and the rules tell the model to take
them from here and nowhere else. Nothing in the line names a card
(`tests/askCoachLine.test.ts`).

**Not in it, on purpose:** an opponent's range. What a call or a raise says about a
hand is a likelihood, and the rules tell the model to say it as one, from this hand's
story and the reads only. And nothing about earlier hands: the coach has no memory of
how the player or anybody else played before this deal, and the rules say so, so it
cannot claim the table has noticed a pattern or prescribe a play to fix a history it
does not have. A balanced-play idea (checking a strong hand sometimes) is given as
general advice.

## The price of a call

Until 2026-12-24 the call rule was one sentence: "hero.equity against hero.potOdds
decides calls". The model applied it to the point: 48% against a 47.5% price was a
call for a whole stack. The exam ([The exam](#the-exam)) put 28 wrong actions down to
a thin margin treated as decisive, the largest single cause of bad advice.

The estimate itself is good. `pnpm coach-exam calibrate` deals hands at eight venues
and sets the equity the coach is sent beside the hero's real share against the cards
the bots hold (two runs, about 20,000 decisions). It is within a few points of the
truth for every kind of decision, a re-raise included: `heroEquity` narrows each
opponent's range by the chips that opponent has put in (`opponentSelectivity`). What
was wrong was treating any margin as enough. The hero's real share over the price, by
how far the estimate was over it:

| Call | 0 to 5 over | 5 to 10 | 10 to 20 | 20 and more |
| --- | --- | --- | --- | --- |
| Before the flop, off the charts (2,272 decisions) | level | +4 | +8 to +14 | +19 to +34 |
| A bet on the flop or turn (813) | +5 | +11 | +15 | +24 to +49 |
| A bet on the river (133) | level, 0 to 20 over (67) | | | +44 |
| A raise after the flop (148) | slightly losing, 0 to 10 over (36) | | +8 (33) | +30 |

Level at showdown loses once the hand is played out, so the service states the verdict
as a fact (`live-state/price.mjs`, `priceFor`): `price: { margin, needs, verdict, why }`
beside the hand, wherever the hero has a call to make and no chart already answers it.
`verdict` is `good`, `thin` (over the price, not by enough) or `short`, taken from the
exact margin (9.7 points is not 10). `needs` by kind of call (`NEEDS`):

| Kind | Needs | Why that number |
| --- | --- | --- |
| Before the flop, one raise, the hero's call closes the betting | 10 | Level under 5, +4 from 5 to 10 |
| Before the flop, a re-raise | 20 | The same estimate is 4 to 7 points clear at 10 to 15 over; the player's own judged mistakes were calls of re-raises at 9 to 16 over |
| Before the flop, the raiser is all in, or a call leaves under a quarter of a pot behind (`ALL_IN_POTS`) | 5 | No later street is left to lose more on. Asked for the re-raise's 20, the model folded ace-king to an all-in of 25 big blinds at 64% against 45%. Played out, such calls won from the price up (+2.1 ± 1.9 at 0 to 5 over, 30 calls) and lost under it |
| A bet on the flop or turn, with a draw of eight outs or more (`DRAW_OUTS`) | 0 | A draw wins more bets when it lands. Asked for 5, the model folded an open-ended straight draw at 2.5 to 1 with six pots behind |
| A bet on the flop or turn, any other hand | 5 | A made hand with few outs pays more bets when it is behind. Asked for nothing, the model called a second barrel with third pair and a re-raiser's bet with an underpair |
| A bet on the river | 20 | Level under 20 |
| A raise after the flop | 20 | Losing under 10, slightly ahead to 20 |
| A raise after the flop that is all in, or a call that leaves under a quarter of a pot behind (since 2026-12-27) | 10 | No street is left, so the share at showdown is the whole result, and that was 8 clear from 10 over. Asked for 20, every model folded ace-ten on a paired board for its last 6 big blinds at 27% against 11% ([The second exam](#the-second-exam-2026-12-27)) |

**No price before the flop with players still to act.** `hero.equity` counts every
player behind as an opponent, so on the button against one raise it is a three-way
number and reads low: pocket tens came out "short" and the model folded them. There the
message carries no `price` and the rules say the number is not a verdict on the call.

**A chart that leaves "Call or fold."** (since 2026-12-27) gets the price too. The
reshove chart prices the all-in against a fold and says of these hands "a call or a
fold, on the price and the position", and the call closes the betting, so the price
means what it says. On the 20 such hands of the second exam both judges' own play was
the call on every one at 9 points over the price or more and the fold on every one
under; without the verdict the models folded six of the eleven calls, and picked
differently between asks. Any other chart entry still decides alone.

**`price.allIn`.** Against one raise, with a raise allowed, at most 15 big blinds at
risk (`SHORT_BB`), chips left after a call and the equity 20 points or more over the
price, the fact adds a sentence: the play is all in. The rules already said so, and the
model called with ace-queen at ten big blinds.

The rules tell the model what each verdict means. Good is a call or, with a strong
hand, a raise. Thin is a fold against a re-raise, against a raise after the flop, on
the river without a read that this opponent bluffs, and on the flop or turn with a made
hand that has few outs; before the flop against one raise it is a call with a pair or a
suited hand when more than about five pots are left or the hero acts last, and a fold
with an offsuit hand acting first. Short is a fold, except a draw of eight outs or more
with over two pots left. The first version of these rules (thin is "close") was read as
a fold everywhere: seven-six suited closing the betting in the big blind at 8 over, an
open-ended straight draw on the flop. The thresholds are measured against these bots; a
harder field would need them measured again.

**Played out.** A share at showdown is not chips, so `pnpm coach-exam calibrate
--played` makes the hero call the first priced call of each dealt hand and plays the
hand to its end: the result in big blinds, against the nothing a fold costs (6,975
calls, 2026-12-24). It bears the thresholds out and moves none of them:

| Call | Under the bar | Over it |
| --- | --- | --- |
| A re-raise, offsuit hand | 0 to 10 over: -3.5 ± 4.7 (41). 10 to 20: -0.8 ± 2.5 (81) | 20 to 30: +5.3 ± 2.1 (82) |
| One raise, closing the betting | 0 to 10 over: -0.5 ± 0.4 (622) | 10 to 20: +1.1 ± 0.6 (524) |
| One raise, players still to act, equity under the price | -1.1 to -1.8 (1,827); suited hands level, offsuit -1.3 to -2.0 | |
| A bet on the flop or turn | -10 to +20 over: level, every bin within one standard error of nothing (602) | 20 and more: +5.1 ± 1.1 (284) |
| A raise after the flop | 0 to 10 over: -14 ± 8 (9). 10 to 20: -2.2 ± 6.4 (18) | 20 and more: +5.8 ± 4.3 (39) |
| A bet on the river | 0 to 20 over: +3.4 ± 2.4 (25), too few to move the bar | 20 and more: +13.2 ± 2.8 (31) |

A thin call against one raise is worth half a big blind either way, so what the rules
say about it (a pair or a suited hand with chips behind calls) is convention and not a
measured edge: suited hands at 0 to 10 over did no better than offsuit ones (-0.9 ± 0.8
against -0.4 ± 0.4). The hero's later streets are played by the game's own bot, which a
person with a coach need not match.

**`hero.showdown`** (`showdownWords`, `src/lib/askCoach/hand.ts`) says in a sentence how
the hand stands against every possible holding: strong under 12% of holdings ahead,
medium under 35%, weak from there. The betting rules used to give the model a threshold
on `hero.beatenBy` to apply itself; without one it bet medium hands "for value" (ace-four
playing a double-paired board). It is a sorting of the count, not a likelihood, and the
rules keep saying so.

With it came four facts the model had been working out for itself, and getting wrong
(`src/lib/askCoach/hand.ts`, `line.ts`, 2026-12-24):

- **`hero.depth`:** the most the hero can still lose (`atRisk`, never more than the
  biggest stack left against the hero), what is left to play for after a call (`left`)
  into the pot (`pot`), their ratio (`pots`), and the same in a sentence (`words`). The
  judges found deep-stack advice with less than a pot behind on 57 hands, the hero's
  whole stack given as the risk against a short stack on 28, and "calling puts you all
  in" with chips left on 24. The rules add a depth rule: under one pot left there is
  no pot to control.
- **`line.hero.order`:** who acts before and after the hero on the streets to come, by
  name, on every hand: "After the flop you act after Lee (SB) and Kit (BB), and before
  Mo (BTN)." `actsLast` is false whenever anybody acts behind, and from it the model
  called the cutoff "out of position against the blinds" (59 hands).
- **`hero.holeWords`:** "king-five suited", "pocket tens". From the card codes the model
  mislabelled suited and offsuit hands (11 hands).
- **`table.payout`:** what the tournament pays, from the venue's prizes (`payoutWords`).
  Nearly every table is winner-take-all, and the coach argued for folding "to survive"
  (12 hands).

And one fact was taken away: first in before the flop, `hero.potOdds` is null and the
brief says "first in, 10 to limp". The cost of a limp beside an equity counted against
every player still to act read "you need 40% and have 14%", by which no hand could
open (37 hands).

What it costs: the rules grew from about 11,500 to 17,900 characters (the reads, the
betting reasons and the call rule were rewritten at the same time), which the cache
carries (3,680 tokens became 5,619), and the hand by about 300 tokens. See [The exam](#the-exam) for what it did to
the answers and to the wait.

## Betting after the flop (the rules)

Until 2026-11-28 the only decision rule the model had was the call rule, equity against
pot odds, and nothing said what decides a bet. Played against that, "equity 78%,
nothing to call" with second pair on the turn reads as a bet, and so does the same
hand on the river: the model bet medium hands every street because the number was
good, rarely bet a missed flop as the raiser (no rule said a continuation bet is
standard), and had no words for pot control, bluff-catching or checking a strong hand.
These were the player's observations; the inputs bore them out, and the spot harness
below reproduces each one.

The rules now carry a short betting block, general poker and not Pip's bots (the
bots' code was read only to learn what facts the engine already derives; nothing here
is tuned to how they fold):

- A bet needs one of three reasons, named in the answer: value (worse hands call),
  a bluff or semi-bluff (better hands fold, and the story is credible: initiative, a
  board that fits the raiser's range, few opponents, a weak line from them, reads that
  do not say they never fold), or protection. With no reason, check.
- Medium hands (second pair, a weak kicker, an underpair, top pair facing a raise;
  since 2026-12-24 `hero.showdown` says which) are usually a check: pot control, let a weaker hand bluff, keep a call open. One bet for
  value against a caller is fine; a second barrel needs its own reason, and a good
  equity number alone is not one.
- The preflop raiser's continuation bet against one caller on a board that fits the
  raiser is the standard play even with a missed hand; the initiative alone is not a
  reason on a board that fits the caller. With two or more callers, or against a read
  that says they rarely fold, a missed hand checks.
- A strong hand checks when nobody weaker can call, when the raiser behind will bet,
  or when a bet only folds out the hands it beats; said only when it is the best play.
- A raise or check-raise after the hero's own bet usually means a strong hand, and the
  equity number does not fully price it (it reads chips, not the line): fold medium
  hands as the default, continue with strong hands and good draws, and move the
  default with the reads and the size.
- Out of position check more; in position a check closes the street.
- An opponent's line suggests a likelihood, never a fact. One action, the reason that
  decides it; an alternative only when the decision is close.

`hero.beatenBy`'s share of holdings is the absolute strength the rules lean on (top
pair on a dry board is beaten by about a twentieth of holdings; second pair by about a
sixth; a missed draw by most), and `hero.equity` stays the number against what these
opponents likely hold. The two together are what the model had before; what is new is
being told which question each answers, and (after an independent review, 2026-11-29)
that the share counts every holding and is to be read against what the opponent's
actions suggest, which is not simply stronger the longer they stay in: a caller's range
is often capped, a raiser's can be polarised, a checker's is weighted weak. The same
review tightened two rules: a continuation bet is standard against one caller, not "one
or two", and with more callers a missed hand usually checks; and a check-raise is a
default to fold medium hands to, moved by the reads, the size and the price, not a
verdict. The equity number reads chips in, not the line, so it does not fully price one.

**The spot harness.** `pnpm coach-spots` (`scripts/coach-spots.ts`) builds seven fixed
postflop spots with the real engine and description (a second barrel with second pair,
a continuation bet after missing, the same missed hand multiway, a set out of position,
top pair weak kicker check-raised, top pair on the river against a caller, a missed
draw on the river against a folder) and prints what the model sees (`--dry`) or, with
`ANTHROPIC_API_KEY`, the coach's answer to each, about a cent a spot. Run it at two
commits to compare. `--dump <dir>` writes the exact prompt per spot (the system blocks
and the one user message) as JSON, for a run through something other than the Worker's
own API call. It is not a test and not in the gate: a model's answer is not a fact to
assert.

## The player's settings

Settings → Coach → How the coach answers, kept in this browser under
`pip.ask-coach-settings.v1` and sent with each question, so a change applies to the
next one:

- **Length:** Short (the call and one line), Standard (the call and why, at most three
  sentences, the default) or Teach me (the idea behind it, four to six). The picker
  shows the labels only, with the picked one explained in a line under it: labels
  with subtitles ran past the picker's edge on an iPhone 16 Pro. Each ends with
  "Stop there.": without it, Standard ran to five sentences in the first browser test.
- **How do you want to be coached?** Up to 500 characters in the player's own words.
  The service also trims and caps it, and ignores an unknown length.

## The button and the card

**The button** is a lightbulb in the bottom-left corner of your own panel, on a phone
and a desktop alike: under the thumb, beside the panel's other corner controls (hand
rankings and last hand, which upstream put there because "anywhere else on the felt
they look dropped"), and away from "< Venues". The slot is upstream's `HeroPanel`
`corners.bottomLeft`, which only a multiplayer room's turn clock uses, so the table
passes one prop and upstream's panel is unchanged. It shows only when this browser
is signed in and the table is Hold'em. It started in the stage's top-left corner,
right under "< Venues": a mis-tap away from leaving the table.

**What it does.** Nothing kept: it asks. An answer kept for this deal and closed: it
brings the card back without asking (a dot on the bulb says one is waiting; the bulb
pulses while one is still being written). A failed answer is never brought back:
pressing asks again. With the card open, asking again is the card's ↻. Once there
are follow-ups, nothing starts over: closed, the button brings the card back; open, it
opens the conversation; and the card has no ↻.

**Closing and dropping.** Esc, the card's ✕ or a tap on the table away from it closes
the card and keeps the answer. Taps on controls do not count as away: pressing Raise
keeps the advice in view while you size the bet. The answer is dropped, and a model
call still running is stopped, when you commit an action (fold, check, call, or a
confirmed bet or raise: `heroActions` counts your entries in `hand.actions`), at the
next deal, and when the table closes.

**Keys** (desktop only, by upstream's `KEYBOARD_QUERY`): A does what the button does,
Q does what the card's Reply does (open or closed, whenever the card would offer it:
it opens the conversation), Esc closes the card. Q sits right above A: A asks, Q asks
more. Both are free in `lib/tableKeys.ts` (F, C, X, Space, R, 1–4, Enter, Esc, ?), and
`tests/askCoachHooks.test.ts` fails if upstream ever claims either. Neither is added to
upstream's `?` list, which its test holds to that file; the bulb's tooltip says A and
the Reply button shows a small Q. Keys go through upstream's `keysReachTable`, so
nothing fires while typing or while a dialog is open: Esc in the raise sizer closes
only the sizer.

**The card** lies over the hero's row
(cards and panel), anchored to its foot, as tall as the row (at least 12rem, scrolling
past that), on desktop and phone alike. It never covers a seat, the board or the pot;
what it hides is what the advice already speaks for. The first version opened under
the button and hid an opponent's seat.

The hero's row is wrapped in a positioned box that sets no z-index, so the card (z-40)
lies over the hand's result banner (z-30) and under the end-of-run overlay. A z-index
on the wrapper made a stacking context and put the banner over the card at showdown.

The button and the card sit apart, so they share one answer (`session.ts`, no React).

## Follow-ups

The card's **Reply** opens the conversation on that deal
(`src/components/table/AskCoachChat.tsx`): full screen on a phone, so the keyboard
and its dictation mic have room, and a panel in the middle of a wider screen. Voice
is the keyboard's own dictation (Apple's, on iPhone and Mac), never the browser's
speech API, which sends the audio to Google in Chrome and does not exist in Firefox.

- **The hand** stays pinned at the top, live: your cards, the board, the pot and the
  price to call.
- **The conversation** scrolls under it: what you asked on the right (the bulb's own
  question shows as "What should I do here?"), the coach's answers on the left.
- **The question box** at the foot grows with what you type or dictate. Enter sends,
  Shift+Enter starts a new line. It takes the focus on opening only with a mouse:
  on a phone the keyboard waits for a tap, so it doesn't cover the conversation you
  opened to read.
- **Quick questions** sit behind the small ? button left of the box, out of the way
  until wanted. A tap asks one as written. They are a plain list in
  `src/lib/askCoach/questions.ts`: add your own there.
- **Closing** (✕, Esc, or a click outside on a wide screen) goes back to the table
  with the card open on the latest answer. The conversation ends with the card's:
  acting, the next deal or leaving the table drops it and stops an answer still
  being written. A half-typed question survives closing the sheet.

**What is sent.** The game keeps the conversation; the service keeps nothing between
questions. Each follow-up sends `thread`: one turn per follow-up, each the coach's
answer to the message before it and the question put after it. The model sees the
hand, then each answer as an assistant turn and each question as a user turn. A
question asked while an opponent was to act can go stale as the table moves, so a
turn carries `hand` too when the hand changed since the coach last saw it, and the
rules tell the model the newest hand stands.

**What the rules ask of a reply** (since [the second exam](#the-second-exam-2026-12-27)):
the question itself, no advice line unless asked; a play is called a mistake only when
it is clearly worse, and a close one is called close, with which way the coach leans (a
price that is good is not close); a question that does not fit the hand ("Why not
raise?" where no raise is possible) is told so in a few words; and a plan for a later
street keeps to the facts: the hero's outs are never the cards to fear, no hand is
ranked that the message has not ranked, and nobody plans to fold with less than a pot
left.

**Limits** (`FOLLOW_UPS_MAX`, `FOLLOW_UP_MAX`, held equal on both sides by a test): 8
follow-ups a deal, 500 characters each; the sheet says when two or fewer are left.
A failed follow-up is replaced by the next one, or put again as it was with "Try
again"; a failed first answer is asked again, never replied to. Follow-ups count
against the same 6 questions a minute.

**On an iPhone** the sheet is sized to the visual viewport (`visualViewport`), not the
screen: Safari lays the keyboard over the page without resizing it, so a sheet sized
to the screen would put the question box under the keys. The box's text is 16px, or
iOS zooms the page in on focus.

## On a reviewed hand

The same button, card and sheet sit in upstream's review (`/game/review`, docs/review.md)
on every move of your own, so a hand from last night can be asked about as it could at
the table. Nothing of the review is copied: the hand comes from upstream's record of it.

| Part | Where | What it does |
| --- | --- | --- |
| The decision | `src/lib/askCoach/review.ts` | `reviewableState` deals the hand again up to your move with upstream's `stateBefore` (the real engine); `reviewedDecision` hands that state to `describeHand`, so the coach is told the hand in the same words as live. `tests/askCoachReview.test.ts` holds the two descriptions equal over 60 dealt hands |
| The conversation | `src/components/review/ReviewCoach.tsx` | An `AskCoachSession` of its own (never the live table's), keyed by hand and move. The hand is described when you ask, not on every step |
| The scope | `src/components/table/coachScope.ts` | A context naming which conversation the button, card and sheet speak for. Nothing provides it at the table (the default is the live one); the review provides its own, with the state the sheet pins and the quick question |
| The mount | `ReviewTable.tsx` (upstream's) | Three small edits: the button in `HeroPanel`'s `corners`, the card inside the hero's row, and the review's keys kept out of the coach's sheet |

**What the coach is asked** is "What should I do here?", as live, without what you then
did, so the advice is its own and not a comment on your move. What you did is the first
quick question in the sheet ("I called 18 here. Was that a mistake?", `playedQuestion`),
and the review's own grade stays on screen above the card: two opinions, side by side.

**What a record does not hold** is filled in, and each is a known difference from live:

- the equity: estimated again, seeded by hand and move so the same decision always
  describes the same (a follow-up sends the hand again only when it changed);
- an opponent's style: the cast character's at this venue in their usual form, matched
  by name (the form of the night is not recorded); none at a table of your own making
  or in a multiplayer room, where the seats are people;
- the reads: the career record as it stands today, later hands included. The bots do not
  change, so it is a longer count of the same player;
- the run: always "playing", never the session's end.

**Not offered** on anybody else's move, in somebody else's game (`session.owner`), on a
shared hand or a plain playback, on a hand that cannot be dealt again faithfully
(`stateBefore` returns null: an old record without its deal, a mystery hand), and
signed out. Stepping to another move drops the answer, as acting does at the table.

**Known rough edge:** the coach is not told the hand is over, so a follow-up can end
with advice for the streets to come ("play carefully from here").

## Setup

From the repository root, in your own terminal (never paste a key into chat).

1. Log in to Cloudflare with the scopes this needs:

   ```sh
   corepack pnpm exec wrangler login --scopes account:read user:read workers_scripts:write workers_tail:read pages:write
   ```

2. Deploy the Worker and set its two secrets. `OWNER_KEY` is at least 32 random
   characters; `ANTHROPIC_API_KEY` comes from the Claude Console (platform.claude.com
   → API keys), in the organization that holds the credits:

   ```sh
   corepack pnpm exec wrangler deploy --config live-state/wrangler.jsonc
   corepack pnpm exec wrangler secret put OWNER_KEY --config live-state/wrangler.jsonc
   corepack pnpm exec wrangler secret put ANTHROPIC_API_KEY --config live-state/wrangler.jsonc
   ```

   `/health` answers `{"ok":true,"service":"pip-live-state"}`. The Worker keeps its
   ChatGPT-era name (`pip-live-state`) and Durable Object class (`LiveState`), so the
   URL, the secrets and the object carry over; the object deletes its old records on
   first use.

3. Set `ALLOWED_ORIGINS` in `wrangler.jsonc` to the game's exact origins
   (`http://localhost:3000` for development, the Pages origin for the hosted game).

4. Build the hosted game with the service URL, so Settings fills it in:

   ```sh
   NEXT_PUBLIC_ASK_COACH_URL=https://pip-live-state.tizav.workers.dev corepack pnpm build
   corepack pnpm exec wrangler pages deploy out --project-name pip-tutor-tizav --branch main
   ```

   Only the URL is public build configuration; no key goes in the build.

5. Open the game, Settings → Coach, enter the owner key, sit at a Hold'em table and
   press the lightbulb.

Without `ANTHROPIC_API_KEY`, `/coach` answers 503 `coach_off` and the card says the coach
isn't set up. A refused API key shows as "The coach's API key was refused. Replace it."

**Automated deployment.** `.github/workflows/deploy-pip-tutor.yaml` runs on pushes to
`main` (or by hand) only in `demukti/pip-web` and only while `PIP_TUTOR_ENABLED=true`.
It runs `pnpm test:types` and `pnpm ava 'tests/askCoach*.test.ts'` (seconds), builds the
game with `NEXT_PUBLIC_ASK_COACH_URL`, deploys the Worker, then Pages. It does not run the
full gate (about 11 minutes on a runner), so run `pnpm test:all` before pushing. It
needs the secrets `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` (Workers Scripts
Edit and Cloudflare Pages Edit) and the variable `PIP_PAGES_PROJECT`. Upstream's
deploy-and-release workflow is gated to `playpip/pip-web`.

## Logs

Read them with `corepack pnpm exec wrangler tail --config live-state/wrangler.jsonc
--format json`. Two lines, allow-listed fields only, never the hand, the settings, the
answer, a token or a key:

- `ask_coach_request`, one per request (not `/health`): `requestId`, `method`, `path`,
  `status`, `ms`, `colo`, `hasBearer`, and an exception's class name if one escaped.
  For `/coach` it is written when the answer starts.
- `ask_coach_answer`, when an answer ends, with the same `requestId`: `model`,
  `firstTextMs`, `totalMs`, `inputTokens` (only the part neither read from nor written to
  the cache), `cacheReadTokens`, `cacheWriteTokens`, `outputTokens`, `stop`, and on
  failure `code`
  and the exception's class name. `coach_closed` with `APIUserAbortError` means the
  answer was dropped mid-way (the player acted, asked again, the deal moved on or the
  player left) and the model call was stopped.

Before the rename (2026-11-16) these were `ask_pip_request` and `ask_pip_answer`;
before that, the ChatGPT era wrote `pip_live_request` and `pip_live_coach`.

A slow answer: compare `firstTextMs` (the model) with the request's `ms` (the service
until the answer started). The browser's own timing is in DevTools → Network.

## The exam

`pnpm coach-exam` (`scripts/coach-exam.ts`, `scripts/coachExam/`) puts several hundred
hands to the coach through `streamCoach` itself, so a change to the rules, the facts or
the model is judged on the range of decisions a player meets. `coach-spots` is its
first seven hands.

| Step | What it does |
| --- | --- |
| `spots` | Builds the hands: 48 made by hand for kinds of decision, hands dealt by the real game at eight venues, and with `--history` every decision in a player's exported hands. No model call. The game's own deal is not seeded, so to compare with an earlier run pass its file as `--keep-sim`: the same hands, their descriptions brought up to date (`refresh.ts`) |
| `ask` | Asks the coach about each, up to three times (billable). Keeps a spend ledger with a cap, and carries on where it stopped. `--model` sets `COACH_MODEL`, which the Worker also reads from its environment |
| `check` | What needs no judge: a legal action, the chart followed, the same advice each time, the length kept, no field names |
| `batches`, `scores` | Whether the advice is good poker is a judge's question. `batches` writes a dozen hands a file with the input word for word; two judges who do not see each other grade each (`JUDGING.md` is their brief), and `scores` adds the verdicts up |
| `calibrate` | No model: sets the equity beside the bots' real cards, and with `--played` plays each call out for its result in big blinds ([The price of a call](#the-price-of-a-call)) |
| `followups` | Asks what a player asks next (billable): the sheet's four quick questions, "Are you sure?", a wish to play it another way ("I'd rather just fold here. Is that wrong?"), and the review's question about the move the coach advised and about another one, each as the only reply to the first answer of the run named by `--from` (`followup.ts`) |
| `judge`, `judge-collect` | The judges on the API (billable): the same brief put to Opus 5.6 at high effort, one hand a request, two judges who do not see each other, as a batch at half price (`--sync` asks at once at full price). `--kind followups` judges the replies by `FOLLOWUPS.md`; `--lead-every 4` judges one in four of the hands whose advice a chart wrote. `judge-collect` writes a finished batch's verdicts where `scores` reads them |
| `followup-scores`, `agree` | Adds up the replies' verdicts by kind of question; sets two sets of judges on the same hands beside each other |

The hands and answers are a player's own, so they stay under `private/exam`
(gitignored). The key is `ANTHROPIC_API_KEY` in `live-state/.dev.vars`
(`.dev.vars.example` names it), from a Console workspace with its own spend limit,
never the live Worker's secret.

### What it found (2026-12-24)

The coach as it was (Sonnet 5.5, Teach me) on 753 hands, each judged twice: the advised
action a mistake by both judges on 26 (3.5%) and by one on 23; advice written from a
chart wrong on none of 106; advice the model chose before the flop wrong on 15 of 197,
a re-raise after the hero's own raise on 10 of 47. A false statement in the explanation
on 71% of hands by either judge. 1,595 of 1,669 answers over the Teach me length (a
median of nine sentences, six allowed). The false statements sorted into 47 kinds by
cause; the largest were facts the model worked out for itself, and each became a fact
in the message or a rule ([The price of a call](#the-price-of-a-call)).

### Before and after

The same 171 hands (the 48 built by hand, the 27 dealt hands whose advice a judge had
called wrong, and 96 dealt hands at random), three answers each, the same brief for
the judges:

| | Sonnet 5.5 before | Sonnet 5.5 after | Sonnet 5.6 before | Sonnet 5.6 after |
| --- | --- | --- | --- | --- |
| Action a mistake, both judges | 9 | 1 | 8 | 1 |
| Action a mistake, one judge | 14 | 9 | 7 | 6 |
| Answers graded a mistake | 10% | 3% | 6% | 1% |
| A false statement, either judge (hands) | 85% | 75% | 21% | 9% |
| False statements per answer | 0.65 | 0.55 | 0.09 | 0.03 |
| Reasoning sound | 54% | 67% | 79% | 93% |
| Over the Teach me length (of 469 answers) | 447 | 306 | 0 | 0 |
| Hands where the three answers advise differently | 0 | 6 | 16 | 15 |
| First words, model-written advice (median, p90) | 0.83 s, 1.08 s | 0.92 s, 1.08 s | 2.37 s, 3.73 s | 2.61 s, 3.99 s |
| Whole answer (median) | 3.6 s | 3.3 s | 4.1 s | 4.4 s |
| Cost an answer | 0.67 cents | 0.74 cents | 0.86 cents | 0.97 cents |

(Sonnet 5.6 "before" was judged with the first brief, which marked answers down for
trusting the equity; the other three columns share the corrected one.) It took three
rounds. The first (the price as a fact, depth, order, payout) fixed seven wrong actions
and made seven: "thin" was read as a fold everywhere, and without a threshold on
`hero.beatenBy` medium hands were bet for value. The second (the thin rule by kind of
call, no price with players still to act, `hero.showdown`, the all-in note) left three,
two of them all-in calls held to a re-raise's 20 points; the third (`shove`) fixed
those, re-judged on the three hands it touches. What both judges still call wrong on
Sonnet 5.5: a value bet with two pair counterfeited on the river.

**The model.** `COACH_MODEL` is `claude-sonnet-5-6` from here. With the same rules it
says a false thing in one answer of thirty where 5.5 does in one of two, keeps the
length, and is no better on the action; it thinks before it answers and cannot be told
not to, so the first words come at 2.6 s where 5.5 has them at 0.9 s. That trade was the
player's to make, and they took it (2026-12-24). It also advises differently between
asks on more hands (15 of 171 against 6). `MAX_TOKENS` is 2048 so that either model fits: at 1024, 5.6's
thinking cut four answers of 469 short and left one empty; at 2048, none.

**The wait.** The longer rules and hand cost Sonnet 5.5 about 0.09 s on the median
first word (0.83 s to 0.92 s; the ninetieth percentile did not move) and a tenth more
an answer. The whole answer is quicker than before, because it is shorter.

**Open.** From the judges' notes on the last round, none fixed: Teach me still runs to
seven sentences on Sonnet 5.5 two answers in three; a chart line that offers two plays
("Call or fold.") leaves the model to pick and it picks differently between runs; a
passive player's pot-sized river bet is called because the price says good (the equity
does not know who bet); the medium-hand rule now checks some hands worth a bet (a pair
with a flush draw, a pair with one pot left); the raise over limpers is sized too
small; and the board playing on the river has no fact of its own.

### The second exam (2026-12-27)

What the first exam left unasked: whether its numbers hold on hands the fixes were not
tuned on, what the coach says when the player replies, and whether another model or
effort does better. 114 dollars of API credit, all of it in the exam's own workspace.

**Judges on the API.** `judge` puts the brief to Opus 5.6 at high effort, one hand a
request, as a batch (about 2 cents a hand a judge). Tried first on 171 hands the two
hand-run judges had graded (Sonnet 5.5 after the fixes): they agreed with each other on
whether the advice was a mistake on 162, the API judge with them on 163 and 168. It is
stricter on facts (409 false statements listed, against 243 and 269), so its fact rates
are set only against its own: the live coach on the old 171 hands, judged again by two
API judges, had the action a mistake by both on 3 and a false statement on 35 hands.

**Fresh hands.** 400 dealt hands, none seen before, the four settings' answers mixed
in a shuffled order so a judge cannot tell which wrote which:

| | Sonnet 5.6, low (live) | Opus 5.6, low | Sonnet 5.6, medium | Haiku 5.5 |
| --- | --- | --- | --- | --- |
| Answers graded a mistake | 1.4% | 0.6% | 1.6% | 6.5% |
| Hands where both judges call the action a mistake | 5 (three asks) | 2 (one ask) | 6 | 25 |
| Answers with a false statement | 7% | 6% | 5% | 85% |
| Reasoning sound | 89% | 94% | 91% | 8% |
| The same kind of action as the live coach, where the model chose | | 94% | 98% | 77% |
| First words, model-written advice (median, p90) | 2.67 s, 4.00 s | 0.89 s, 3.69 s | 3.23 s, 5.13 s | 0.63 s, 4.43 s |
| Whole answer (median) | 4.4 s | 3.7 s | 4.9 s | 2.0 s |
| Cost an answer | 0.99 cents | 1.72 cents | 1.06 cents | 0.05 cents |

The first exam's numbers hold: the live coach is no worse on hands it was not tuned on.
Opus 5.6 at the same low effort is at least as good on every line and starts more than
half its answers inside a second (53% under 1 s, against none for Sonnet 5.6; 82% under
3 s against 64%), because it thinks only on the hands that need it. Asked one at a time
with nothing else running (14 hands), its first words came at a median of 1.0 s against
2.4 s. It was asked three times on 150 hands: the advice differed on 2 (and on 4 more
only in calling the same raise "all in"), against 7 for Sonnet 5.6 on the same hands.
Medium effort buys nothing over low; Haiku 5.5 is not a coach.

**Replies.** `followups` asked 1,056 questions after the first answers of 134 of those
hands. The live coach answers the question asked every time, never opens with an
advice line unasked, and never once turned its advice round on "Are you sure?" or on a
wish to play it another way. Three things were wrong, by the judges' notes:

- "Was that a mistake?" about another play than the advised one: it said yes to plays
  that cost next to nothing (a call the price calls thin, a limp from the small blind,
  a thin value bet). 15 of the 200 verdicts on 100 hands.
- "What if they bet again on the next street?": plans to fold top pair to one bet, or to
  fold later with less than a pot left; a card that completes the hero's own straight
  named as the card to fold on; a pair to come called second pair where it would be top
  pair. Good on 56%.
- "What could they be holding?": a flush on a board with two of a suit, a holding with
  a card that is on the board, the flop read from the whole board. A false statement in
  17%.

Each became a rule (`COACH_SYSTEM`: "Looking ahead", and the end of the follow-ups
paragraph), and two faults in the first answers became facts (`price.mjs`: the all-in
raise after the flop, and the price beside "Call or fold."). The same 100 hands, five
kinds of question, 972 gradings:

| | Sonnet 5.6, rules as they were | Sonnet 5.6, new rules | Opus 5.6, new rules |
| --- | --- | --- | --- |
| Replies graded good | 73% | 79% | 90% |
| Poor or harmful | 6.7% | 3.5% | 2.1% |
| A false statement | 12.3% | 9.3% | 6.1% |
| "What if they bet again": good | 56% | 69% | 88% |
| "What could they be holding": good | 74% | 75% | 88% |

The first wording of the mistake rule counted "within a few points of what the call
needs" as close, and the coach then excused folds the price called good (5 hands of 46);
with that clause gone and "a price that is good is not close" in its place, none, and a
play that costs little was still called a mistake on 5 (7 before any rule). On the first
answers the new rules changed the advice on 18 hands for Sonnet 5.6 and 13 for Opus 5.6,
judged again with a control (134 hands): both judges call the action a mistake on 3
before and 3 after for Sonnet 5.6, and on 1 before and none after for Opus 5.6; reasoning
sound went from 76% to 81% and from 87% to 94%. The rules grew from 17,950 to 20,300
characters, about 750 tokens, which the cache carries; first words did not move (2.4 s
and 1.0 s at the median).

**The model.** By these numbers Opus 5.6 at low effort is the better coach and the
quicker one, for 0.7 cents more an answer. `COACH_MODEL` is
`claude-opus-5-6` from 2026-12-28.

**Open.** Still wrong after this round: Sonnet 5.6 folds a hand 12 points over the price
before the flop with a player still to act (no price is sent there, and the rule's new
clause did not move it; Opus 5.6 calls); a play that costs little is still sometimes
called a mistake; and "What could they be holding?" still invents on Sonnet 5.6. Not
tested: a second and third reply in one conversation, a reply after the hand has moved
on, the Short and Standard lengths, and the player's own notes.

### A player's own hands

`spots --history <export>` adds every decision in an exported hand history, with what
the player did, and the judges grade that too. It is a list of judged mistakes by date
with the coach's advice beside each, not an average: for the first export it was run
on, the coach as it was advised the same play on 9 of the player's 15 judged mistakes,
and after the fixes on one.

## Keeping up with upstream

The fork was cut at upstream `v1.49.4` (`065156f`). In a fresh clone:

```sh
git remote add upstream https://github.com/playpip/pip-web.git
git fetch upstream --tags
```

**The fork has its own Supabase project, and no deploy applies migrations to it.** A merge
that brings new files in `supabase/migrations/` leaves the database behind the app until
they are pushed, which is how the fork ran from 2026-11-16 to 2026-12-26 with the first ten
migrations and none of the next twenty-one (no social tables, no games: the game history
read "Couldn't reach Pip."). After a merge, with the database URL in the gitignored
`private/supabase-db-url` (the Session pooler string, password percent-encoded):

```sh
corepack pnpm dlx supabase@2 db push --dry-run --db-url "$(cat private/supabase-db-url)"
corepack pnpm dlx supabase@2 db push --db-url "$(cat private/supabase-db-url)"
```

`supabase@2`, because the CLI from 3.0 refuses upstream's `supabase/config.toml`. The
database keeps the CLI's history (`supabase_migrations.schema_migrations`), so a push
applies only what is new. Social and the rating stay off in the fork's build
(`NEXT_PUBLIC_SOCIAL`, `NEXT_PUBLIC_RATING` unset); the tables are there because the games
tables depend on them.

The coach's own files (`live-state/`, `src/lib/askCoach/`, `AskCoach.tsx`, `AskCoachChat.tsx`,
`coachScope.ts`, `review/ReviewCoach.tsx`, `AskCoachSection.tsx`, `tests/askCoach*.test.ts`, `scripts/coach-chart.ts`, `scripts/coach-short.ts`,
`scripts/coach-exam.ts`, `scripts/coachExam/`,
`deploy-pip-tutor.yaml`, this doc and `docs/archive/`) do not exist upstream. Upstream
files the fork changes, where a merge can conflict:

| File | Change |
| --- | --- |
| `src/components/AppBoot.tsx` | `startAskCoach()`, stopped on unmount |
| `src/components/table/Table.tsx` | `coachButton` in the `HeroPanel` corners (`bottomLeft`, phone and desktop); the hero's row wrapped in `<div className="relative">` holding `<AskCoachCard>`; `revealAll` via `showsHoleCards` |
| `src/components/review/ReviewTable.tsx` | `useReviewCoach(…)`; `coach.button` in the `HeroPanel` corners; the hero's row made `relative` and holding `{coach.card}`; `keysAreTheCoachs` in the key handler ([On a reviewed hand](#on-a-reviewed-hand)) |
| `src/components/settings/SettingsDialog.tsx`, `SettingsScreen.tsx` | `<AskCoachSection />` |
| `src/store/game.ts` | `buildHandRecord` reveals by `showsHoleCards` (no coach code) |
| `src/lib/poker/engine.ts`, `tests/engine.test.ts`, `tests/spectate.test.ts` | `showsHoleCards`, its tests, and the spectate test's matching regex |
| `src/lib/coach.ts`, `src/lib/drills/shoveRange.ts`, `tests/handHistory.test.ts` | `winnablePot` as a function of its own (the coach quotes pot odds on it), comments that name the coach, `showsHoleCards` in the test. The rest of these files is upstream's since `v1.79.0` (playpip/pip-web#377, #378) |
| `.github/workflows/deploy-cloudflare-pages.yaml` | Gated to `playpip/pip-web` |
| `package.json`, `pnpm-lock.yaml` | `@anthropic-ai/sdk`; the `coach-chart`, `coach-short`, `coach-spots` and `coach-exam` scripts |
| `.gitignore` | `/private/` (source ranges for the chart) |
| `knip.json` | `live-state/worker.mjs` entry |
| `.env.example` | `NEXT_PUBLIC_ASK_COACH_URL` |

The coach also reads upstream code it does not change: `table.ts` reads the game store
(`hand`, `handIndex`, `heroEquity`, `venue`, `seats`, `seatStats`, `status`, `place`,
`blindLevel`), `useProfile().castRecords` and `deriveReads`; `hand.ts` uses
`evaluateHand`, `handPhrase` and `ordinal`, and for the first-in spot `firstInSpot`,
`holeKey` and the shove chart's `nashFor`, `shoveEv` and `classOf`; `line.ts` uses the
AI's own `preflopAggressor` and `checkRaised` (`lib/poker/ai/line.ts`). The type check catches a renamed field.
`review.ts` uses the review's `stateBefore` and `HERO_ID`.
`tests/askCoachHooks.test.ts` fails the gate if a merge drops the `AppBoot` wiring, the
table, review or Settings mounts, puts coach code into the game store, or changes how
`PlayerDialog` derives reads. It reads source, so after a merge still ask the coach once.

## Taking it upstream

The parts are separable: `coach.mjs` takes a hand and settings and returns a stream;
the game's side knows only `askCoachConnection.ask()`. What is single-owner here is the
gate: an owner key and one organization paying. Upstream would put `/coach` behind its
own account sign-in instead of `/connect`, with a per-player rate and a decision on
who pays (docs/membership.md already lists coaching among what the membership sells).

## Verification

| Area | Status |
| --- | --- |
| Automated, `ava 'tests/askCoach*.test.ts'` | 79 pass (2026-11-16). `askCoach` (42): the real Worker and Durable Object in Node with the real Anthropic SDK against a stand-in API: sign-in (wrong key, only the hash stored), signed-out, revoked and rotated tokens, the 5-browser cap, 30-day sliding expiry, old records deleted, the answer on the hand sent, the rate, no API key, malformed and oversized questions, settings settled, failures and refusals with class-only logs, closing and disconnecting stopping the model call (each checked to fail with its abort path removed), CORS; the game's sign-in, the NDJSON reader, the shared answer (closing keeps it and the button brings it back without asking, an answer closed mid-way still arrives whole, a failed one is asked again, acting or the next deal drops it and stops the call), the settings store; follow-ups: the conversation sent whole as alternating turns, a changed hand sent again once, malformed conversations refused, a failed follow-up put again or replaced, a failed first answer never replied to, the limit, the button opening a conversation instead of starting over, and the two sides' limits agreeing. `askCoachHand` (26): the hand description and its privacy. `askCoachTable` (6): the table context against the real stores with a real game, including spectating, and the action count that drops the answer. `askCoachHooks` (5): the wiring guard, including the button in the panel's corner on both layouts |
| By hand, 2026-11-16, the lightbulb | Local game against the deployed Worker: the bulb in the panel's bottom-left corner, lined up under the ? above it. Asked once, then Esc closed the card (the bulb's label became "Show the coach's advice", with its dot), A brought it back, a tap on the felt closed it, the bulb brought it back: one question in all. ↻ put a second. With the raise sizer open the card stayed; confirming the raise dropped it |
| By hand, 2026-11-16, deployed Worker `24a1dce0` | Local game: the owner signed in once in Settings (`/connect` 200 in 149 ms; the browser keeps only the URL and the token). Two Teach me answers preflop: the service streamed after 37–40 ms, first words at 0.64–0.78 s, done at 2.8 s, 1,350 tokens in and 210–226 out, both log lines each. A refused token (a placeholder) signed the browser out, hid the button and said so in the card |
| By hand, 2026-11-16 (ChatGPT-era protocol, same model code) | Answers streaming into the card (first words 0.7–1.1 s, done 1.3–2.7 s from the click), Standard at three sentences, Short shorter, ✕ stopping the model call (`coach_closed` at 933 ms), the card over the result banner at showdown |
| By hand, 2026-11-16, follow-ups | Local game against a local stand-in for `/coach` (no model calls), Chromium at 375×812 and at desktop width. Reply opened the sheet full screen on the phone size with the hand pinned (J♣ 3♣, pot 3, to call 2) and the box inside the screen at 16px, not focused; a typed follow-up sent with Enter and a quick question from the ? menu both streamed in. The stand-in received the conversation growing by one turn each time, the hand never sent again (unchanged). Esc went back to the card, which showed the latest follow-up with "Conversation" and no ↻; a second Esc closed it and the bulb brought it back without asking. At desktop width the sheet is a 448×640 panel with the box focused, and reopening it lands at the conversation's end |
| Automated, 2026-11-18, the opening chart | 95 pass with the 16 added. `askCoachSolver` (11): the chart whole and well-formed (letters, limps only from the small blind, no shove above 30 big blinds, close meaning nothing clearly worse); it reads like poker (later seats play more, aces a raise, seven-deuce a fold, small pairs shoved short and raised deep); the play, the size in words and the pattern for a clear raise, a clear fold, a close hand, the small blind's limp-or-raise and a shove; no decimal reaching the coach; the house raise made legal; no entry heads-up, on a short stack, off the hero's turn or for an unreadable spot; the advice line for clear plays only and only as a legal action, from both charts; `solver` and `shown` in the message. `askCoach` (2 more): the real Worker sending the advice line first and the model's reason after it, logging `solver` and `lead`, a follow-up and any other hand going as before; a close spot left to the model. `askCoachHand` (3 more): `hero.firstIn` deep, short (against `shoveEv` itself) and null everywhere else |
| By hand, 2026-11-18, the opening chart, deployed (`b000d10`) | The hosted game at the Garage against the live Worker and model. On the button with 7-4 offsuit at 49 big blinds, four asks: "Fold." from the service, then a reason that agreed with it, did not repeat it, and used the pattern and the size in words ("a hand the chart plays from no seat", "loses about a tenth of a big blind"). Timed in the browser on three of them: the advice line at 98 and 134 ms, the model's first words at 670 and 692 ms, done at 1.9 to 2.0 s; one ask waited 6.6 s before the service answered at all, then ran normally (unexplained, seen once, minutes after the deploy). A spot the chart does not cover (big blind, limped to): the model's own line at 610 ms, done at 2.0 s, as before |
| Automated, 2026-11-18, facing a raise and heads-up | 104 pass with the 9 added (the last for `position`; the depth test also covers a light re-raise on a shorter stack). `askCoachSolver` (5 more): all fifteen pairings and the three heads-up charts whole; they read like poker (the big blind defends most, and more against a later raise; aces re-raise and seven-deuce folds everywhere; heads-up the small blind plays nearly everything); the play, the pattern, a legal re-raise and the advice line for a fold, a call and a re-raise; a mixed hand left to the model; the depth rule (a note under 60 big blinds, nothing under 25 or against a big raise). `askCoachHand` (3 more): `hero.facing` from real hands, null with a caller in between, a limper, an all-in raiser or the hero already in, and heads-up |
| By hand, 2026-11-18, both charts, deployed (`2e7460b`) | The hosted game against the live Worker and model, timed in the browser. Opening chart at The Card Room, 67 big blinds: K-5 suited on the button, aces in the cutoff and A-K suited under the gun each got "Raise to 75." from the service with a reason that agreed; 5-3 offsuit in the small blind got "Fold."; 5-4 suited in the hijack is close, so no line came from the service and the model chose a fold, naming the chart ("only becomes a regular open from the CO") and its reads on the two players behind. Facing a raise at the Downtown Casino, 99.5 big blinds: 4-3 offsuit in the cutoff against a hijack raise to 3.1 big blinds got "Fold." at 267 ms, the model's first words at 907 ms, done at 2.1 s, with the pattern ("the CO continues with no offsuit 4 here"); the reason called the hero out of position, which is wrong (the cutoff acts after the hijack). Advice line across eleven asks: 0.1 to 0.5 s. The service's own log for three of them: 40 to 135 ms to the start of the answer, about 2,480 tokens in. Three of the fourteen asks were slow for a reason outside the service (next row) |
| Checked, 2026-11-18, a 6.6 s wait that was the test's own | Three of fourteen asks made while an agent was driving the embedded browser (key presses and waits through its automation) waited 6.57 to 6.61 s before the response began, then ran normally. It was not the service: with nothing driving the page, 128 requests from the same browser were all fast, with the service log recording each. 44 with an invalid token and a small body, 68 alternating a small and a 10 KB body (0.03 to 0.3 s in the browser, 10 to 85 ms in the service), and 16 real questions (response begun in 0.07 to 0.43 s, 24 to 141 ms in the service, the model's first words at 0.59 to 0.70 s). A question asked by hand in the same browser took 0.27 s. Why automation stalls a request was not found. The CORS preflight is cached as intended: one for those 16 questions |
| By hand, 2026-11-18, the two fixes, deployed (`30195af`) | Played at the Downtown Casino before the fixes: K-J offsuit in the big blind against a button raise at 48 big blinds, "Call 149." written by the model (no line from the service at that depth), citing the chart; and 6-5 suited on the button against a hijack raise at 31 big blinds, "Raise to 1215.", the fault the second fix is for. Replayed against the live service after the deploy with hands built to match: the same 6-5 suited spot now "Fold.", calling the deep answer a starting point; 4-3 offsuit in the cutoff against a hijack raise, "Fold." with no position mistake; A-Q offsuit on the button against a cutoff raise, "Raise to 375." from the service, with "you act after her on every street". The Teach me answers ran to nine or ten sentences, over their six |
| Automated, 2026-11-18, calling an all-in | 107 pass with the 3 added. `askCoachHand` (2 more; one earlier case moved): a six big blind shove from a real hand gives `callChart` equal to the shove chart's own range, value and margin for the big blind; a forty big blind all-in has none; a covered hero reads the chart at its own stack. `askCoachSolver` (1 more): the advice line for call and fold, none for close or a deep all-in, and the raise chart never answering an all-in |
| By hand, 2026-11-18, heads-up, deployed (`30195af`) | The Challenge, two-handed at 67 big blinds. On the button with 8-3 suited the game sent `firstIn` with two players dealt, the chart mixes a raise and a limp there, so the model chose: "Call 60.", with the pattern and "you act last after the flop". The big blind's two spots, replayed against the live service with hands built to match: Q-7 offsuit against a raise to 300, "Call 180."; 7-2 offsuit after a limp, "Check."; aces after a limp, "Raise to 420."; each line from the service in 0.07 to 0.14 s, each reason with the big blind acting first after the flop |
| By hand, 2026-11-18, caching, not deployed | `streamCoach` run in Node against the real API with the same flop hand twice, seconds apart, Standard then Teach me: the first wrote the rules to the cache (`cacheWriteTokens` 1,199, 156 uncached in, 110 out), the second read them (`cacheReadTokens` 1,199, 192 uncached in, 314 out), so the two lengths share one entry. `askCoach` checks the mark sits on the rules alone and the cache counts reach the log |
| Automated, 2026-11-28, the story and the betting rules | 132 pass with the 12 added. `askCoachLine` (10): a single-raised pot with the hero the raiser in position and checked to (story, the preflop aggressor, the initiative, `actsLast`, nothing faced); a check-raise after the hero's bet (the initiative changing hands, `facing` as a check-raise after your bet); a limped pot out of position (no raiser, nobody with the initiative, the hero first to act); a three-bet pot (two raises, the re-raiser's initiative, a flop bet the hero did not start); a raise from a player who had not checked, which is a raise and not a check-raise; a second barrel (`betOn` preflop, flop, turn); the hero's part null once folded or over while the story goes on; heads-up the button acts last and the big blind does not; an all-in opponent live but not one to act after the hero; a hand with no log, and nothing in the line looking like a card. `askCoachMade` (2 more): top, second, middle, third and bottom pair, an overpair, an underpair with one and with two cards above it, the board's own pair unplaced, a set and trips. `askCoachHand`: the story in place of the raw log |
| Dry, 2026-11-28, the spot harness | `pnpm coach-spots --dry`: all seven spots build on the engine with the intended seats, lines and hands, and each shows the input the suspicion rested on: second pair on the turn at "Equity 78%, nothing to call", beaten by 181 of 1,035 holdings; top pair weak kicker check-raised at 68% equity; king high on the river at 20%. The line is 461 characters where the raw log was 948 |
| Approximated, 2026-11-29, the spot harness before and after | No API key on the machine, so not the Worker's own call: the exact prompts (`--dump`) at `2edc674` (before) and `fb7d701` (after) were each put once to Sonnet 5.5 at low effort through a Claude Code subagent, which adds its own system prompt around the coach's. One sample a spot, so direction, not a measurement. Before, three of seven went where the brief suspected: second pair on the turn "Bet 115" because 78% equity and a passive caller "will pay"; top pair weak kicker check-raised by a tight passive player "Call 140" because 68% equity beats 27% pot odds; the missed draw on the river against a folder "Check". After, all seven took the expected line: "Check" with second pair ("a second bet needs a reason of its own, and 78% equity alone is not one"), "Fold" to the check-raise ("the 68% equity is measured in chips, not against that line"), "Bet 350" as a bluff against the folder, with the c-bet, the multiway check, the set's bet and the river value bet as before. Rough edges in the after answers, none from the rules: the set answer called Dana "she"; the multiway answer said the hero was "first to act among the players left" when the big blind had already checked. Answers kept outside the repo |
| Automated, 2026-11-29, who still acts | 133 pass with the 1 added (full gate 1,972). `askCoachLine` (1 more): `behind` across a hand with five seats, the hero under the gun: 4 before the flop with the big blind's option counted; 1 on the flop once the big blind has checked to the hero with one player still behind; 0 facing a bet that the player behind has already called; 1 again on the turn. The dry harness shows the multiway spot at `behind: 2`, the heads-up spots at 0. The rules are 8,900 characters, still one cached block |
| Automated, 2026-12-06, short stacks | 145 pass with the 12 added (`askCoachShort`). The tables whole, and solved again they come out as stored. Rule 1 swept over every seat, hand and stack from 3 to 15, six-handed and heads-up: a firm fold only where the deeper chart does not clearly play the hand (heads-up at fourteen big blinds the button's firm folds fall from half its hands to under a tenth). Rule 2 swept from 15 to 100 big blinds in half steps: no firm play next to a firm fold. The reshove table swept over every pairing, hand and half big blind from 6 to 25: an all-in that wins is never a fold, one that loses is never advised, a firm fold needs the deep chart too. The three hands of the tournament dealt on the real engine. Each sweep was checked to fail with its rule taken out |
| By the real model, 2026-12-06, before and after | A local key, `streamCoach` itself, 17 spots at 10, 15, 17, 20 and 25 big blinds, no styles or reads sent. Before (two answers a spot): facing a raise, no all-in in 80 answers; 7-7 in the small blind, A-Q in the cutoff: call at every depth; A-J on the button: fold; heads-up Q-7 a fold at 15 and a limp at 10, 17 and 20. After (one a spot): those three all in from 10 to 20, K-T suited in the big blind "All in or call.", Q-7 heads-up "Limp or fold." and the model limps, twos on the button against a raise at 20 "Call or fold." and it split between the two. No answer said a chart had no entry |
| By the real model, 2026-12-24, the exam | `streamCoach` itself with a local key from a workspace of its own, about 35 dollars in all: 753 hands for the baseline, then 171 of them three times over at each of three rounds of fixes, on Sonnet 5.5 and 5.6, each hand graded by two judges who do not see each other (Claude Code subagents, one on Opus). Results in [The exam](#the-exam). `askCoachPrice` (6 tests) holds the verdict for each kind of call; the gate passes with 2,398 tests. Not deployed: the live Worker still runs the rules of 2026-12-06 |
| Automated and by hand, 2026-12-25, the coach on a reviewed hand | `askCoachReview` (5 tests): over 60 hands dealt on the engine and recorded as the store records them, every decision of the hero rebuilt from the record is described exactly as the live state was; nobody else's cards and no later board card in it; the same every time; null for other players' moves, board events, somebody else's session and hands that cannot be dealt again; the table context (venue, styles, today's reads, payout, the blind level, always "playing"); the quick question's words. `askCoachHooks` (1 more): the mount in `ReviewTable.tsx`. By hand: a local dev build in headless Chrome at 390×844 (touch) and 1280×800, a saved session of four dealt hands at the Pub, and a local stand-in for `/coach` running `streamCoach` itself on the real model. The bulb showed on the hero's five moves of hand one and on no other step; a tap asked once (the hand sent as before the move: pot 27, to call 18, no opponent's card, status playing) and the card answered over the hero's row with the review's own grade above it; Reply opened the sheet with the hand pinned as it stood; the quick questions led with "I called 18 here. Was that a mistake?" and it was answered in the conversation; j, Space, k and the arrows typed into the box left the review on its step; stepping on dropped the answer and stepping back showed a fresh bulb. At desktop width, by keyboard alone: A asked, Q opened the sheet, Esc closed it and then the card, ↓ went to the next hand with nothing carried over. Not done: a real phone, the deployed Worker, a multiplayer room's review |
| Unverified | The notes as the model applies them (Teach me ran to seven sentences once, one over its six), a refused API key, the rate limit as the player sees it, the bulb on a real phone (touch); follow-ups against the real model, the sheet on a real iPhone with the keyboard and dictation open (the visual-viewport sizing), and the sheet in Firefox and Safari |
