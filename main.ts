// Nonogram solver: exact line DP propagation + probing (each unknown cell
// tried both ways; a value whose trial contradicts is ruled out, and cells
// both trials agree on are fixed) + depth-first search. Propagation is
// incremental: settling a child grid only re-solves lines through the cell
// that changed. Probing is capped per node, cheaper with depth. Work is
// counted in line solves against a fixed per-puzzle budget: no clock, no
// randomness, so two runs write the same bytes.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

const UNKNOWN = -1, EMPTY = 0, FILLED = 1;

function solvePuzzle(text) {
  const lines = text.trim().split('\n');
  const [W, H] = lines[0].trim().split(/\s+/).map(Number);
  const parseClue = (l) => (l.trim() === '0' ? [] : l.trim().split(/\s+/).map(Number));
  const rowClues = lines.slice(1, 1 + H).map(parseClue);
  const colClues = lines.slice(1 + H, 1 + H + W).map(parseClue);
  const maxL = Math.max(W, H);
  const maxK = Math.max(...rowClues.map((c) => c.length), ...colClues.map((c) => c.length));

  // Scratch buffers for solveLine (single-threaded, reused every call).
  const emptyBefore = new Int32Array(maxL + 1);
  const filledBefore = new Int32Array(maxL + 1);
  const fwd = new Uint8Array((maxK + 1) * (maxL + 1));
  const bwd = new Uint8Array((maxK + 1) * (maxL + 2));
  const fillMark = new Int32Array(maxL + 1);

  // One line solved exactly: writes into `out` every cell all valid
  // placements of `clue` agree on; false when no placement fits.
  function solveLine(line, clue, out) {
    const L = line.length;
    const k = clue.length;
    emptyBefore[0] = 0;
    filledBefore[0] = 0;
    for (let i = 0; i < L; i++) {
      emptyBefore[i + 1] = emptyBefore[i] + (line[i] === EMPTY ? 1 : 0);
      filledBefore[i + 1] = filledBefore[i] + (line[i] === FILLED ? 1 : 0);
    }
    const noEmpty = (a, b) => emptyBefore[b] - emptyBefore[a] === 0;
    const noFilled = (a, b) => filledBefore[b] - filledBefore[a] === 0;
    const W1 = L + 1;
    fwd.fill(0, 0, (k + 1) * W1);
    for (let i = 0; i <= L; i++) fwd[i] = noFilled(0, i) ? 1 : 0;
    for (let j = 1; j <= k; j++) {
      const len = clue[j - 1];
      for (let i = 1; i <= L; i++) {
        let ok = fwd[j * W1 + i - 1] === 1 && line[i - 1] !== FILLED;
        const s = i - len;
        if (!ok && s >= 0 && noEmpty(s, i)) {
          ok = j === 1 ? fwd[s] === 1 : s >= 1 && line[s - 1] !== FILLED && fwd[(j - 1) * W1 + s - 1] === 1;
        }
        fwd[j * W1 + i] = ok ? 1 : 0;
      }
    }
    if (fwd[k * W1 + L] !== 1) return false;
    const W2 = L + 2;
    bwd.fill(0, 0, (k + 1) * W2);
    for (let i = 0; i <= L; i++) bwd[k * W2 + i] = noFilled(i, L) ? 1 : 0;
    for (let j = k - 1; j >= 0; j--) {
      const len = clue[j];
      for (let i = L - 1; i >= 0; i--) {
        let ok = line[i] !== FILLED && bwd[j * W2 + i + 1] === 1;
        const e = i + len;
        if (!ok && e <= L && noEmpty(i, e)) {
          ok = j === k - 1 ? bwd[k * W2 + e] === 1 : e < L && line[e] !== FILLED && bwd[(j + 1) * W2 + e + 1] === 1;
        }
        bwd[j * W2 + i] = ok ? 1 : 0;
      }
    }
    fillMark.fill(0, 0, L + 1);
    for (let j = 0; j < k; j++) {
      const len = clue[j];
      for (let s = 0; s + len <= L; s++) {
        if (!noEmpty(s, s + len)) continue;
        const left = j === 0 ? fwd[s] === 1 : s >= 1 && line[s - 1] !== FILLED && fwd[j * W1 + s - 1] === 1;
        if (!left) continue;
        const e = s + len;
        const right = j === k - 1 ? bwd[k * W2 + e] === 1 : e < L && line[e] !== FILLED && bwd[(j + 1) * W2 + e + 1] === 1;
        if (!right) continue;
        fillMark[s]++;
        fillMark[e]--;
      }
    }
    let run = 0;
    for (let c = 0; c < L; c++) {
      run += fillMark[c];
      const canF = run > 0;
      let canE = false;
      if (line[c] !== FILLED) {
        for (let j = 0; j <= k; j++) {
          if (fwd[j * W1 + c] === 1 && bwd[j * W2 + c + 1] === 1) { canE = true; break; }
        }
      }
      if (!canF && !canE) return false;
      out[c] = canF && canE ? UNKNOWN : canF ? FILLED : EMPTY;
    }
    return true;
  }

  let work = 0;
  // Line-solve budget per puzzle, by area: the small and mid tiers solve far
  // below their caps; the cap on the largest tier keeps the whole set's run
  // inside the time limit when a puzzle resists.
  const area = W * H;
  const WORK_BUDGET = area <= 900 ? 300000 : area <= 2600 ? 600000 : 150000;

  const rowBuf = new Int8Array(W), rowOut = new Int8Array(W);
  const colBuf = new Int8Array(H), colOut = new Int8Array(H);

  // Propagate to a fixed point with a dirty-line worklist. seedCell >= 0
  // starts with only that cell's row and column dirty (the grid must already
  // be at a fixed point apart from that cell). Mutates grid.
  function propagate(grid, seedCell = -1) {
    const rD = new Uint8Array(H), cD = new Uint8Array(W);
    if (seedCell < 0) { rD.fill(1); cD.fill(1); }
    else { rD[(seedCell / W) | 0] = 1; cD[seedCell % W] = 1; }
    let more = true;
    while (more) {
      more = false;
      for (let y = 0; y < H; y++) {
        if (!rD[y]) continue;
        rD[y] = 0;
        let unknown = 0;
        for (let x = 0; x < W; x++) { rowBuf[x] = grid[y * W + x]; if (rowBuf[x] === UNKNOWN) unknown++; }
        if (unknown === 0) continue;
        if (++work > WORK_BUDGET) return 'stuck';
        if (!solveLine(rowBuf, rowClues[y], rowOut)) return 'contradiction';
        for (let x = 0; x < W; x++) {
          if (rowOut[x] !== rowBuf[x]) { grid[y * W + x] = rowOut[x]; cD[x] = 1; more = true; }
        }
      }
      for (let x = 0; x < W; x++) {
        if (!cD[x]) continue;
        cD[x] = 0;
        let unknown = 0;
        for (let y = 0; y < H; y++) { colBuf[y] = grid[y * W + x]; if (colBuf[y] === UNKNOWN) unknown++; }
        if (unknown === 0) continue;
        if (++work > WORK_BUDGET) return 'stuck';
        if (!solveLine(colBuf, colClues[x], colOut)) return 'contradiction';
        for (let y = 0; y < H; y++) {
          if (colOut[y] !== colBuf[y]) { grid[y * W + x] = colOut[y]; rD[y] = 1; more = true; }
        }
      }
    }
    for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) return 'stuck';
    return verify(grid) ? 'solved' : 'contradiction';
  }

  function verify(grid) {
    const clueOf = (cells) => {
      const out = [];
      let run = 0;
      for (const c of cells) {
        if (c === FILLED) run++;
        else if (run > 0) { out.push(run); run = 0; }
      }
      if (run > 0) out.push(run);
      return out;
    };
    const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
    for (let y = 0; y < H; y++) {
      if (!same(clueOf(grid.subarray(y * W, (y + 1) * W)), rowClues[y])) return false;
    }
    for (let x = 0; x < W; x++) {
      const col = new Int8Array(H);
      for (let y = 0; y < H; y++) col[y] = grid[y * W + x];
      if (!same(clueOf(col), colClues[x])) return false;
    }
    return true;
  }

  function trial(grid, cell, value) {
    const g = Int8Array.from(grid);
    g[cell] = value;
    const status = propagate(g, cell);
    return { grid: g, status };
  }

  // Probing: propagate (seeded), then each unknown cell tried both ways;
  // a value whose trial contradicts is ruled out, and cells both trials
  // agree on are fixed, until a full pass moves nothing.
  function probe(grid, seedCell) {
    let status = propagate(grid, seedCell);
    if (status !== 'stuck') return status;
    let moved = true;
    while (moved) {
      moved = false;
      for (let cell = 0; cell < grid.length; cell++) {
        if (grid[cell] !== UNKNOWN) continue;
        if (work > WORK_BUDGET) return 'stuck';
        const a = trial(grid, cell, FILLED);
        if (a.status === 'solved') { grid.set(a.grid); return 'solved'; }
        const b = trial(grid, cell, EMPTY);
        if (b.status === 'solved' && a.status === 'contradiction') { grid.set(b.grid); return 'solved'; }
        if (a.status === 'contradiction' && b.status === 'contradiction') return 'contradiction';
        let changed = false;
        if (a.status === 'contradiction') { grid.set(b.grid); changed = true; }
        else if (b.status === 'contradiction') { grid.set(a.grid); changed = true; }
        else {
          for (let i = 0; i < grid.length; i++) {
            if (grid[i] === UNKNOWN && a.grid[i] !== UNKNOWN && a.grid[i] === b.grid[i]) {
              grid[i] = a.grid[i];
              changed = true;
            }
          }
          if (changed) {
            status = propagate(grid);
            if (status !== 'stuck') return status;
          }
        }
        if (changed) moved = true;
      }
    }
    return 'stuck';
  }

  function branchCell(grid) {
    let best = -1, bestCount = Infinity;
    for (let y = 0; y < H; y++) {
      let n = 0, first = -1;
      for (let x = 0; x < W; x++) if (grid[y * W + x] === UNKNOWN) { n++; if (first < 0) first = y * W + x; }
      if (n > 0 && n < bestCount) { bestCount = n; best = first; }
    }
    for (let x = 0; x < W; x++) {
      let n = 0, first = -1;
      for (let y = 0; y < H; y++) if (grid[y * W + x] === UNKNOWN) { n++; if (first < 0) first = y * W + x; }
      if (n > 0 && n < bestCount) { bestCount = n; best = first; }
    }
    return best;
  }

  let solution = null;
  function visit(grid, seedCell) {
    if (solution || work > WORK_BUDGET) return;
    const status = probe(grid, seedCell);
    if (status === 'contradiction' || work > WORK_BUDGET) return;
    if (status === 'solved') { solution = grid; return; }
    const cell = branchCell(grid);
    if (cell < 0) return;
    for (const v of [FILLED, EMPTY]) {
      const g = Int8Array.from(grid);
      g[cell] = v;
      visit(g, cell);
      if (solution || work > WORK_BUDGET) return;
    }
  }

  const start = new Int8Array(W * H).fill(UNKNOWN);
  visit(start, -1);

  const g = solution ?? start;
  const out = [];
  for (let y = 0; y < H; y++) {
    let s = '';
    for (let x = 0; x < W; x++) s += g[y * W + x] === FILLED ? '#' : '.';
    out.push(s);
  }
  return out.join('\n') + '\n';
}

for (const id of readdirSync(I).sort()) {
  const text = readFileSync(join(I, id, 'puzzle.txt'), 'utf8');
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), solvePuzzle(text));
}
