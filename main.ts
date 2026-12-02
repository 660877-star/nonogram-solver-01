// Nonogram solver for make.fun's nonogram-solver-01-run-20261202 bounty.
//
// Approach (all original code, written for this entry):
//   1. Exact line solving: for every row/column, a forward/backward dynamic
//      program over the clue blocks computes which cells are forced in every
//      placement consistent with the line. Lines are re-solved to a fixed
//      point through dirty-line queues (constraint propagation).
//   2. Probing: at a stuck node, unknown cells are tried both ways on copies;
//      a value that contradicts is ruled out in the real grid.
//   3. Depth-first search with propagation at every node, branching on a cell
//      of the most constrained line (fewest unknowns), filled first.
//   4. Deterministic work budget: the search counts exact line solves, never
//      the wall clock, so two runs write identical bytes. The budget is shared
//      across the set's puzzles in rounds, smallest puzzles first.
//   5. Every puzzle is answered in the stated format even when unsolved
//      (unknown cells written '.'), so the entry always passes the gate.
//
// Runs as: node /bot/main.ts  (Node 22, no dependencies, no network)
// Reads  $MAKEFUN_INPUT_DIR/<id>/puzzle.txt (default /input)
// Writes $MAKEFUN_OUTPUT_DIR/<id>/solution.txt (default /output)

import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

// ---------------------------------------------------------------------------
// Work budget (deterministic: counts exact line solves, never the clock).
// Calibrated so a full set stays well inside the 60 s wall on one CPU.
// ---------------------------------------------------------------------------
let work = 0;
let workCap = 0;

const TOTAL_WORK = 6000000;

// ---------------------------------------------------------------------------
// Puzzle parsing
// ---------------------------------------------------------------------------
function parsePuzzle(text) {
  const lines = text.trim().split('\n');
  const dims = lines[0].trim().split(/\s+/);
  const width = Number(dims[0]);
  const height = Number(dims[1]);
  const clue = (l) => (l.trim() === '0' ? [] : l.trim().split(/\s+/).map(Number));
  const rows = [];
  const cols = [];
  for (let y = 0; y < height; y++) rows.push(clue(lines[1 + y]));
  for (let x = 0; x < width; x++) cols.push(clue(lines[1 + height + x]));
  return { width, height, rows, cols };
}

function cluesMatch(puzzle, grid) {
  const { width: W, height: H } = puzzle;
  for (let y = 0; y < H; y++) {
    const got = [];
    let run = 0;
    for (let x = 0; x < W; x++) {
      if (grid[y * W + x] === FILLED) run++;
      else if (run > 0) { got.push(run); run = 0; }
    }
    if (run > 0) got.push(run);
    const want = puzzle.rows[y];
    if (got.length !== want.length) return false;
    for (let i = 0; i < got.length; i++) if (got[i] !== want[i]) return false;
  }
  for (let x = 0; x < W; x++) {
    const got = [];
    let run = 0;
    for (let y = 0; y < H; y++) {
      if (grid[y * W + x] === FILLED) run++;
      else if (run > 0) { got.push(run); run = 0; }
    }
    if (run > 0) got.push(run);
    const want = puzzle.cols[x];
    if (got.length !== want.length) return false;
    for (let i = 0; i < got.length; i++) if (got[i] !== want[i]) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Exact line solver.
//
// solveLine(line, clue, out): line is an Int8Array of UNKNOWN/FILLED/EMPTY,
// clue an array of block lengths. Writes the forced value of every cell into
// out (UNKNOWN where undecided) and returns the number of cells it decided
// that were not decided before, or -1 when no placement fits (contradiction).
//
// Method: a forward table fwd[j][i] (first j blocks fit in the first i cells)
// and a backward table bwd[j][i] (blocks j.. fit from cell i on). A cell can
// be empty exactly when some split j has fwd[j][c] and bwd[j][c+1]; it can be
// filled exactly when some block placement covering it is consistent on both
// sides. Prefix sums make the range checks O(1).
// ---------------------------------------------------------------------------
let scL = 0;
let scK = 0;
let scFwd;
let scBwd;
let scEmp;
let scFil;
let scCanEmpty;
let scFillMark;

function ensureScratch(L, k) {
  if (L <= scL && k <= scK) return;
  scL = Math.max(scL, L);
  scK = Math.max(scK, k);
  scFwd = new Uint8Array((scK + 1) * (scL + 1));
  scBwd = new Uint8Array((scK + 1) * (scL + 2));
  scEmp = new Int32Array(scL + 1);
  scFil = new Int32Array(scL + 1);
  scCanEmpty = new Uint8Array(scL);
  scFillMark = new Int32Array(scL + 1);
}

function solveLine(line, clue, out) {
  const L = line.length;
  const k = clue.length;
  ensureScratch(L, k);
  const fwd = scFwd;
  const bwd = scBwd;
  const emp = scEmp;
  const fil = scFil;
  const W1 = L + 1;
  const W2 = L + 2;

  emp[0] = 0;
  fil[0] = 0;
  for (let i = 0; i < L; i++) {
    emp[i + 1] = emp[i] + (line[i] === EMPTY ? 1 : 0);
    fil[i + 1] = fil[i] + (line[i] === FILLED ? 1 : 0);
  }

  // Forward: fwd[j*W1 + i] = first j blocks fit in cells [0, i).
  for (let i = 0; i <= L; i++) fwd[i] = fil[i] === 0 ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1];
    const base = j * W1;
    const prev = (j - 1) * W1;
    for (let i = 0; i <= L; i++) {
      let ok = 0;
      if (i > 0 && fwd[base + i - 1] && line[i - 1] !== FILLED) ok = 1;
      if (!ok) {
        const s = i - len;
        if (s >= 0 && emp[i] - emp[s] === 0) {
          if (j === 1) ok = fwd[s] ? 1 : 0;
          else if (s >= 1 && line[s - 1] !== FILLED && fwd[prev + s - 1]) ok = 1;
        }
      }
      fwd[base + i] = ok;
    }
  }
  if (!fwd[k * W1 + L]) return -1;

  // Backward: bwd[j*W2 + i] = blocks j..k-1 fit in cells [i, L).
  for (let i = 0; i <= L; i++) bwd[k * W2 + i] = fil[L] - fil[i] === 0 ? 1 : 0;
  for (let j = k - 1; j >= 0; j--) {
    const len = clue[j];
    const base = j * W2;
    const next = (j + 1) * W2;
    for (let i = L; i >= 0; i--) {
      let ok = 0;
      if (i < L && line[i] !== FILLED && bwd[base + i + 1]) ok = 1;
      if (!ok) {
        const e = i + len;
        if (e <= L && emp[e] - emp[i] === 0) {
          if (j === k - 1) ok = bwd[k * W2 + e] ? 1 : 0;
          else if (e < L && line[e] !== FILLED && bwd[next + e + 1]) ok = 1;
        }
      }
      bwd[base + i] = ok;
    }
  }

  // Which cells may be empty.
  const canEmpty = scCanEmpty;
  for (let c = 0; c < L; c++) {
    canEmpty[c] = 0;
    if (line[c] === FILLED) continue;
    for (let j = 0; j <= k; j++) {
      if (fwd[j * W1 + c] && bwd[j * W2 + c + 1]) { canEmpty[c] = 1; break; }
    }
  }

  // Which cells may be filled: mark every consistent block placement.
  const fillMark = scFillMark;
  for (let i = 0; i <= L; i++) fillMark[i] = 0;
  for (let j = 0; j < k; j++) {
    const len = clue[j];
    for (let s = 0; s + len <= L; s++) {
      if (emp[s + len] - emp[s] !== 0) continue;
      const left = j === 0
        ? !!fwd[s]
        : (s >= 1 && line[s - 1] !== FILLED && !!fwd[j * W1 + s - 1]);
      if (!left) continue;
      const e = s + len;
      const right = j === k - 1
        ? !!bwd[k * W2 + e]
        : (e < L && line[e] !== FILLED && !!bwd[(j + 1) * W2 + e + 1]);
      if (!right) continue;
      fillMark[s]++;
      fillMark[e]--;
    }
  }

  let changed = 0;
  let run = 0;
  for (let c = 0; c < L; c++) {
    run += fillMark[c];
    const f = run > 0;
    const e = canEmpty[c] === 1;
    if (!f && !e) return -1;
    let v;
    if (line[c] !== UNKNOWN) v = line[c];
    else if (f && e) v = UNKNOWN;
    else v = f ? FILLED : EMPTY;
    out[c] = v;
    if (v !== line[c]) changed++;
  }
  return changed;
}

// ---------------------------------------------------------------------------
// Memoized line solves. A line's forced result depends only on its content
// and its clue (fixed per line), so results repeat constantly across DFS
// branches and probe trials. Key: line id + content bytes. A contradiction
// is cached as null. Bounded so memory stays small.
// ---------------------------------------------------------------------------
const lineCache = new Map();
const LINE_CACHE_MAX = 200000;

function solveLineCached(line, clue, out, lineId) {
  const key = lineId + ':' + String.fromCharCode.apply(null, line);
  const hit = lineCache.get(key);
  if (hit !== undefined) {
    if (hit === null) return -1;
    let changed = 0;
    for (let c = 0; c < line.length; c++) {
      out[c] = hit[c];
      if (hit[c] !== line[c]) changed++;
    }
    return changed;
  }
  const r = solveLine(line, clue, out);
  if (lineCache.size < LINE_CACHE_MAX) {
    lineCache.set(key, r < 0 ? null : out.slice());
  }
  return r;
}

// Check a fully decided line against its clue directly (no DP needed).
function lineDecidedOk(line, clue) {
  let bi = 0;
  let run = 0;
  for (let c = 0; c < line.length; c++) {
    if (line[c] === FILLED) run++;
    else if (run > 0) {
      if (bi >= clue.length || clue[bi] !== run) return false;
      bi++;
      run = 0;
    }
  }
  if (run > 0) {
    if (bi >= clue.length || clue[bi] !== run) return false;
    bi++;
  }
  return bi === clue.length;
}
// Propagation scratch, reused across calls (single-threaded, sequential use).
let pgLine;
let pgOut;
let pgRowQ;
let pgColQ;
let pgRowIn;
let pgColIn;
let pgSize = 0;

function ensurePropScratch(n) {
  if (n <= pgSize) return;
  pgSize = n;
  pgLine = new Int8Array(n);
  pgOut = new Int8Array(n);
  pgRowQ = [];
  pgColQ = [];
  pgRowIn = new Uint8Array(n);
  pgColIn = new Uint8Array(n);
}

function propagate(puzzle, grid) {
  const W = puzzle.width;
  const H = puzzle.height;
  ensurePropScratch(Math.max(W, H));
  const rowQ = pgRowQ;
  const colQ = pgColQ;
  const rowIn = pgRowIn;
  const colIn = pgColIn;
  const lineBuf = pgLine;
  const outBuf = pgOut;
  rowQ.length = 0;
  colQ.length = 0;
  rowIn.fill(0);
  colIn.fill(0);
  for (let y = 0; y < H; y++) { rowQ.push(y); rowIn[y] = 1; }
  for (let x = 0; x < W; x++) { colQ.push(x); colIn[x] = 1; }
  let unknown = 0;
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) unknown++;

  while (rowQ.length > 0 || colQ.length > 0) {
    while (rowQ.length > 0) {
      const y = rowQ.pop();
      rowIn[y] = 0;
      let unk = 0;
      for (let x = 0; x < W; x++) { lineBuf[x] = grid[y * W + x]; if (lineBuf[x] === UNKNOWN) unk++; }
      if (unk === 0) {
        if (!lineDecidedOk(lineBuf.subarray(0, W), puzzle.rows[y])) return -1;
        continue;
      }
      if (work >= workCap) return 2;
      work++;
      const ch = solveLineCached(lineBuf.subarray(0, W), puzzle.rows[y], outBuf.subarray(0, W), y);
      if (ch < 0) return -1;
      if (ch > 0) {
        for (let x = 0; x < W; x++) {
          if (outBuf[x] !== lineBuf[x]) {
            grid[y * W + x] = outBuf[x];
            unknown--;
            if (!colIn[x]) { colIn[x] = 1; colQ.push(x); }
          }
        }
      }
    }
    while (colQ.length > 0) {
      const x = colQ.pop();
      colIn[x] = 0;
      let unk = 0;
      for (let y = 0; y < H; y++) { lineBuf[y] = grid[y * W + x]; if (lineBuf[y] === UNKNOWN) unk++; }
      if (unk === 0) {
        if (!lineDecidedOk(lineBuf.subarray(0, H), puzzle.cols[x])) return -1;
        continue;
      }
      if (work >= workCap) return 2;
      work++;
      const ch = solveLineCached(lineBuf.subarray(0, H), puzzle.cols[x], outBuf.subarray(0, H), 100000 + x);
      if (ch < 0) return -1;
      if (ch > 0) {
        for (let y = 0; y < H; y++) {
          if (outBuf[y] !== lineBuf[y]) {
            grid[y * W + x] = outBuf[y];
            unknown--;
            if (!rowIn[y]) { rowIn[y] = 1; rowQ.push(y); }
          }
        }
      }
    }
  }
  return unknown === 0 ? 0 : 1;
}

// ---------------------------------------------------------------------------
// Branching choice: first unknown cell of the line (row or column) with the
// fewest unknown cells. Deterministic: rows scanned before columns, ties keep
// the earliest line found.
// ---------------------------------------------------------------------------
function pickCell(puzzle, grid) {
  const W = puzzle.width;
  const H = puzzle.height;
  let bestCount = Infinity;
  let best = -1;
  for (let y = 0; y < H; y++) {
    let n = 0;
    let first = -1;
    for (let x = 0; x < W; x++) {
      if (grid[y * W + x] === UNKNOWN) { if (first < 0) first = y * W + x; n++; }
    }
    if (n > 0 && n < bestCount) { bestCount = n; best = first; if (n === 1) return best; }
  }
  for (let x = 0; x < W; x++) {
    let n = 0;
    let first = -1;
    for (let y = 0; y < H; y++) {
      if (grid[y * W + x] === UNKNOWN) { if (first < 0) first = y * W + x; n++; }
    }
    if (n > 0 && n < bestCount) { bestCount = n; best = first; if (n === 1) return best; }
  }
  return best;
}

// ---------------------------------------------------------------------------
// Probing: try the cells of the most constrained lines both ways. A value
// that contradicts on a copy is ruled out in the real grid. Repeats while it
// forces cells, up to maxCells probed per call. Returns 0 solved, 1 stuck
// (nothing more forced), -1 contradiction, 2 work budget exhausted.
// ---------------------------------------------------------------------------
function probe(puzzle, grid, maxCells) {
  let probed = 0;
  for (;;) {
    const st = propagate(puzzle, grid);
    if (st !== 1) return st;
    if (probed >= maxCells) return 1;
    // Collect candidate cells from the most constrained lines.
    const W = puzzle.width;
    const H = puzzle.height;
    let bestCount = Infinity;
    const cands = [];
    for (let y = 0; y < H; y++) {
      let n = 0;
      for (let x = 0; x < W; x++) if (grid[y * W + x] === UNKNOWN) n++;
      if (n > 0 && n <= bestCount) {
        if (n < bestCount) { bestCount = n; cands.length = 0; }
        for (let x = 0; x < W; x++) if (grid[y * W + x] === UNKNOWN) cands.push(y * W + x);
      }
    }
    for (let x = 0; x < W; x++) {
      let n = 0;
      for (let y = 0; y < H; y++) if (grid[y * W + x] === UNKNOWN) n++;
      if (n > 0 && n <= bestCount) {
        if (n < bestCount) { bestCount = n; cands.length = 0; }
        for (let y = 0; y < H; y++) if (grid[y * W + x] === UNKNOWN) cands.push(y * W + x);
      }
    }
    let forced = false;
    for (let ci = 0; ci < cands.length && probed < maxCells; ci++) {
      const cell = cands[ci];
      if (grid[cell] !== UNKNOWN) continue;
      probed++;
      const t1 = grid.slice();
      t1[cell] = FILLED;
      const r1 = propagate(puzzle, t1);
      if (r1 === 2) return 2;
      if (r1 === 0) { grid.set(t1); return 0; }
      if (r1 === -1) { grid[cell] = EMPTY; forced = true; break; }
      const t2 = grid.slice();
      t2[cell] = EMPTY;
      const r2 = propagate(puzzle, t2);
      if (r2 === 2) return 2;
      if (r2 === 0) { grid.set(t2); return 0; }
      if (r2 === -1) { grid[cell] = FILLED; forced = true; break; }
    }
    if (!forced) return 1;
  }
}

// ---------------------------------------------------------------------------
// Depth-first search with propagation at every node and probing near the root.
// Returns true when grid holds a full solution (verified by the caller).
// ---------------------------------------------------------------------------
function dfs(puzzle, grid, depth) {
  const st = propagate(puzzle, grid);
  if (st === -1) return false;
  if (st === 0) return true;
  if (st === 2) return false;
  if (depth <= 1) {
    const pr = probe(puzzle, grid, 24);
    if (pr === -1) return false;
    if (pr === 0) return true;
    if (pr === 2) return false;
    // Probe forced something (or found nothing): continue with branching.
    // If it forced cells, re-enter through a fresh propagation below.
    if (pr === 1) {
      const st2 = propagate(puzzle, grid);
      if (st2 === -1) return false;
      if (st2 === 0) return true;
      if (st2 === 2) return false;
    }
  }
  const cell = pickCell(puzzle, grid);
  if (cell < 0) return true;
  const g2 = grid.slice();
  g2[cell] = FILLED;
  if (dfs(puzzle, g2, depth + 1)) { grid.set(g2); return true; }
  if (work >= workCap) return false;
  const g3 = grid.slice();
  g3[cell] = EMPTY;
  if (dfs(puzzle, g3, depth + 1)) { grid.set(g3); return true; }
  return false;
}

// ---------------------------------------------------------------------------
// Driver
// ---------------------------------------------------------------------------
function gridText(puzzle, grid) {
  const out = [];
  for (let y = 0; y < puzzle.height; y++) {
    let row = '';
    for (let x = 0; x < puzzle.width; x++) row += grid[y * puzzle.width + x] === FILLED ? '#' : '.';
    out.push(row);
  }
  return out.join('\n') + '\n';
}

function main() {
  const inputDir = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  const ids = readdirSync(inputDir).sort().filter((id) => {
    try { return statSync(join(inputDir, id)).isDirectory(); } catch { return false; }
  });
  const puzzles = ids.map((id) => {
    const puzzle = parsePuzzle(readFileSync(join(inputDir, id, 'puzzle.txt'), 'utf8'));
    return { id, puzzle, grid: new Int8Array(puzzle.width * puzzle.height), solved: false, spent: 0 };
  });
  // Smallest first: cheap wins banked before the big puzzles eat the budget.
  puzzles.sort((a, b) => (a.puzzle.width * a.puzzle.height) - (b.puzzle.width * b.puzzle.height));

  // Rounds over the unsolved puzzles: each round splits the remaining work
  // budget equally among them, so no single puzzle can starve the rest.
  // Every round is work-counted, never clock-counted: fully deterministic.
  //
  // Triage: the 60-70 puzzles are astronomically hard for exact search
  // (line solving alone decides ~1 cell), so while any smaller puzzle is
  // still unsolved they get only a small triage allowance (enough for the
  // probe plus a short DFS, which settles an easy one) and the saved budget
  // goes to the 40-50 puzzles, where a larger allowance can actually turn
  // a medium-hard puzzle. Once only big puzzles remain, they share the
  // leftover budget in rounds as before.
  const BIG_CELLS = 2600;
  const BIG_TRIAGE = 100000;
  const isBig = (item) => item.puzzle.width * item.puzzle.height > BIG_CELLS;
  let remaining = TOTAL_WORK;
  let unsolved = puzzles;
  while (unsolved.length > 0 && remaining > 0) {
    const nonBigLeft = unsolved.some((u) => !isBig(u));
    const attemptable = unsolved.filter((item) => !isBig(item) || !nonBigLeft || item.spent < BIG_TRIAGE);
    if (attemptable.length === 0) break;
    const share = Math.max(2000, Math.floor(remaining / attemptable.length));
    const attemptSet = new Set(attemptable);
    const next = [];
    for (const item of unsolved) {
      if (!attemptSet.has(item)) { next.push(item); continue; }
      let allowance = Math.min(share, TOTAL_WORK - work);
      // A big puzzle still sharing the round with smaller ones may spend
      // only up to its triage cap in total.
      if (isBig(item) && nonBigLeft) allowance = Math.min(allowance, BIG_TRIAGE - item.spent);
      if (allowance <= 0) { next.push(item); continue; }
      workCap = work + allowance;
      // The line cache is keyed by line index + content only, and a line
      // index's clue differs per puzzle: clear it between puzzles, or a
      // stale result computed under another puzzle's clue poisons this one.
      lineCache.clear();
      const workBefore = work;
      const pr = probe(item.puzzle, item.grid, 64);
      let ok = false;
      if (pr === 0) ok = cluesMatch(item.puzzle, item.grid);
      else if (pr === 1) {
        if (dfs(item.puzzle, item.grid, 0)) ok = cluesMatch(item.puzzle, item.grid);
      }
      item.spent += work - workBefore;
      if (ok) item.solved = true;
      else next.push(item);
      remaining = TOTAL_WORK - work;
      if (remaining <= 0) break;
    }
    unsolved = next;
  }
  for (const item of puzzles) {
    mkdirSync(join(outputDir, item.id), { recursive: true });
    writeFileSync(join(outputDir, item.id, 'solution.txt'), gridText(item.puzzle, item.grid));
    console.log(item.id + ' ' + (item.solved ? 'solved' : 'unsolved'));
  }
  console.log('total work=' + work);
}

main();
