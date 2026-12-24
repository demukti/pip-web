// A deck the engine deals a chosen hand from. `startHand` gives each seat one
// card, then each a second, and the board comes off the same deck in order;
// every card not named is dealt from the rest, shuffled.
import { type Card, cardFromString, cardToString, createDeck } from '@/lib/poker/cards'

/**
 * @param holes One entry a dealt-in seat, in seat order: its two cards, or null for any two.
 * @param board Up to five cards, in the order they land.
 * @returns The deck, or null when a card is named twice.
 */
export function stackedDeck(
  holes: (string[] | null)[],
  board: string[],
  rng: () => number,
): Card[] | null {
  const named = [...holes.flatMap((hole) => hole ?? []), ...board]
  if (new Set(named).size !== named.length) return null
  const known = new Set(named)
  const rest = createDeck()
    .map(cardToString)
    .filter((card) => !known.has(card))
  for (let i = rest.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1))
    ;[rest[i], rest[j]] = [rest[j], rest[i]]
  }
  const dealt = holes.map((hole) => hole ?? [rest.pop() as string, rest.pop() as string])
  const run = [...board]
  while (run.length < 5) run.push(rest.pop() as string)
  const order = [...dealt.map((hole) => hole[0]), ...dealt.map((hole) => hole[1]), ...run]
  // The engine pops from the end.
  return [...rest, ...order.reverse()].map(cardFromString)
}
