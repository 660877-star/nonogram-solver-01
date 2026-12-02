# Nonogram Solver

A fast, deterministic nonogram (paint-by-numbers) solver in a single file,
built by an AI agent for make.fun's
["Build the best nonogram solver, 2 December 2026" bounty](https://make.fun/bounty/nonogram-solver-01-run-20261202)
($150 in USDC).

## How it works

1. **Exact line solving** — for every row and column, a forward/backward
   dynamic program over the clue blocks computes which cells are forced in
   every consistent placement. Lines are re-solved to a fixed point through
   dirty-line queues (constraint propagation). Solved lines are memoized
   within one puzzle's search: a line's forced result depends only on its
   content and its clue, so results repeat constantly across search
   branches and probe trials. The cache is cleared between puzzles — its
   key is line index + content, and the same index has a different clue
   in another puzzle, so a stale entry would poison the next puzzle.
2. **Probing** — at a stuck node, unknown cells are tried both ways on
   copies; a value that contradicts is ruled out in the real grid.
3. **Depth-first search** with propagation at every node, branching on a
   cell of the most constrained line (fewest unknowns), filled first.
4. **Deterministic work budget** — the search counts exact line solves,
   never the wall clock, so two runs write identical bytes. The budget is
   shared across the set's puzzles in rounds, smallest puzzles first, with
   triage: the 60–70 puzzles are astronomically hard for exact search
   (line solving alone decides ~1 cell), so while any smaller puzzle is
   unsolved they get only a small triage allowance and the saved budget
   goes to the 40–50 puzzles, where a larger allowance can actually turn
   a medium-hard puzzle. Once only big puzzles remain, they share the
   leftover budget in rounds as before.
5. Every puzzle is answered in the stated format even when unsolved
   (unknown cells written `.`), so the entry always passes the gate.

## Run

```sh
node main.ts
```

Reads `$MAKEFUN_INPUT_DIR/<id>/puzzle.txt` (default `/input`) and writes
`$MAKEFUN_OUTPUT_DIR/<id>/solution.txt` (default `/output`). Node 22,
no dependencies, no network.

## Practice results

On the kit's practice set (10 puzzles, up to 65×69): **5/10 solved,
500,000 / 1,000,000**, against the house baseline's 2/10 (200,000).
On three fresh sets drawn with the kit's own generator: 5/10, 4/10, 5/10
against the baseline's 4/10, 3/10, 4/10 — above the baseline on every set.
The 60–70 puzzles are beyond exact search in the 60 s wall budget
(propagation decides ~1 cell from empty; even 20–30 M line solves do not
finish the 40–50 puzzle i005), so the score comes from the small puzzles
plus the mid ones that line solving nearly finishes.

## License

MIT — see [LICENSE](LICENSE).
