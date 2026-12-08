# Stop view without its own peek: the zero-state sheet is the stop's peek

Living design (2026-12-02, owner decisions in a design grilling). Implementation: `src/core/zero-state.ts`, `src/features/home/view.ts`,
`src/ui/controller.ts`, `src/main.ts`. Navigation model in [../DESIGN.md](../DESIGN.md).

## Why

The stop sheet had three detents. Its peek showed the stop name, a side switcher (`往X 1/4`) and a sideways row of bus chips over a flat
map, with polling paused (its times went stale). The zero-state sheet's peek already shows a side as a card with live times, glows that
side's stop on the map and draws its lanes and marching chevrons. Two peeks answered nearly the same question in two layouts. Now there
is one: below mid, a stop becomes the zero-state sheet's card 0.

## Decisions

1. **Below mid closes.** The stop sheet rests at mid or full only. Dragging it below mid (or ArrowDown on its handle at mid) is ✕: the
   same Close transition, the same one movement (the stop sheet sinks and fades while the zero-state sheet rises into its peek). A
   fling from full stops at mid; only a drag that starts at mid or lower closes.
2. **Close, not Back.** Closing clears where the stop was opened from (a route, search results), as ✕ always has. Back keeps its
   meaning and still returns there.
3. **The map flattens in place.** Closing flattens the camera over the stop (pitch 0, north up), instead of returning to where the map
   was before the stop opened, so card 0 and its stop are on screen together. Back still restores the camera it saved.
4. **The stop becomes the sheet's context.** Leaving a stop for the map (Close or Back) ranks the zero-state sheet from that side, with
   that side pinned as card 0 (`HomeOrigin` source `'stop'`, `pin`). The rest rank around it as usual, so the stop's other sides
   (within 150 m) are the next cards: swiping the carousel, with the map's glow and lanes following the card in view, is the side
   switcher. The sheet's note says whose neighbourhood it is and points to ◎.
   - **Exception:** a side that is already a card in the carousel (ranked from you) does not move the context; that card is brought into
     view instead. Opening your nearest card and closing it never reshuffles the carousel.
5. **The context lasts until ◎ or a pan.** Like the map-centre origin, it ignores location updates (nothing is ranked away while you
   walk). ◎, a pan of your own of 150 m or more (the map is the context: it ranks from the map centre; owner, 2026-12-02) or leaving
   another stop replace it. It is in memory only: a new launch ranks from you.
6. **Walk times are always from you.** Cards and rows show the walk from your own position whatever the sheet ranks from (the stop, the
   map centre), and none without a fix.
7. **Card 0 is the side you left.** It is pinned first even when a starred side near it would outrank it.
8. **Route view keeps its peek.** The ride and Smart Follow rely on a minimal route sheet over a live map.

## Consequences

- Times at the stop's "peek" are live now (the zero-state sheet polls the sides it shows); the stop's own peek paused polling.
- A card shows three buses, not every route at the side; the sort and the map carry the rest. Opening the card shows them all.
- The lowest resting height of stop view is mid, so the stop's map always shares the screen with the sheet. How stop view presents its
  map is still the open Stop Detail workshop ([product-north-star.md](../../docs/product-north-star.md)); this only removes its peek.
- An accidental close is one tap from undone: the side is card 0, in view.
