// 2048 AI v3: expectimax with the published heuristic weights from
// ootomonaiso/ai2048 (github.com/ootomonaiso/ai2048, ai2048/fastcore.py),
// which measure ~60% 8192-reach at depth 11. Feature definitions are ported
// 1:1 from that source because the weights are meaningless without them:
//
//   eval = W_EMPTY * emptyCells
//        + W_MERGE * adjacentEqualPairs
//        - W_MONO  * monotonicityPenalty   (per line: min(inc, dec) of d^4,
//                                           d = exponent gaps; rows + columns)
//        + CORNER_BONUS if the max tile sits in any corner
//        (no tile-value term at all — pure survival/structure scoring)
//
//   Terminal states: eval - GAME_OVER_PENALTY.
//   Chance nodes: full expansion over ALL empty cells (uniform 1/n),
//   modeling both the 2-spawn (90%) and 4-spawn (10%) when empties <= 6.
//
// Engine: same table-driven design as v2 (board = four 16-bit line
// integers, 65536-entry move/heuristic lookup tables), cross-checked
// against logic.js.
(function (root) {
  "use strict";

  // Published weights (ootomonaiso/ai2048 fastcore.py). Env-overridable in
  // Node for benchmarking; browsers always use the defaults.
  const env = (name, dflt) =>
    typeof process !== "undefined" && process.env && process.env[name]
      ? parseFloat(process.env[name]) : dflt;
  const W_EMPTY = env("AI_W_EMPTY", 270.0);
  const W_MERGE = env("AI_W_MERGE", 700.0);
  const W_MONO = env("AI_W_MONO", 47.0);
  const CORNER_BONUS = env("AI_CORNER", 20000.0);
  const GAME_OVER_PENALTY = env("AI_GO_PENALTY", 200000.0);

  // ------------------------------------------------------------------
  // Line tables
  // ------------------------------------------------------------------
  function slideLine(n0, n1, n2, n3) {
    const vals = [];
    if (n0) vals.push(n0);
    if (n1) vals.push(n1);
    if (n2) vals.push(n2);
    if (n3) vals.push(n3);
    const out = [0, 0, 0, 0];
    let m = 0;
    for (let k = 0; k < vals.length; ) {
      if (k + 1 < vals.length && vals[k + 1] === vals[k]) {
        out[m++] = vals[k] + 1;
        k += 2;
      } else {
        out[m++] = vals[k];
        k += 1;
      }
    }
    return out[0] | (out[1] << 4) | (out[2] << 8) | (out[3] << 12);
  }

  function reverseNibbles(x) {
    return ((x >> 12) & 15) | ((x >> 8) & 15) << 4 | ((x >> 4) & 15) << 8 | (x & 15) << 12;
  }

  const DIR_LEFT = 0, DIR_RIGHT = 1, DIR_UP = 2, DIR_DOWN = 3;
  const MOVE_TAB = [
    new Uint16Array(65536), new Uint16Array(65536),
    new Uint16Array(65536), new Uint16Array(65536),
  ];
  const EMPTY_TAB = new Uint8Array(65536);   // empty cells per line
  const MERGE_TAB = new Uint8Array(65536);   // adjacent equal pairs per line
  const MONO_TAB = new Float64Array(65536);  // min(inc,dec) of d^4 per line

  (function buildTables() {
    for (let i = 0; i < 65536; i++) {
      const n0 = i & 15, n1 = (i >> 4) & 15, n2 = (i >> 8) & 15, n3 = (i >> 12) & 15;
      MOVE_TAB[DIR_LEFT][i] = slideLine(n0, n1, n2, n3);
      MOVE_TAB[DIR_RIGHT][i] = reverseNibbles(slideLine(n3, n2, n1, n0));
      MOVE_TAB[DIR_UP][i] = slideLine(n0, n1, n2, n3);   // nibble 0 = top
      MOVE_TAB[DIR_DOWN][i] = reverseNibbles(slideLine(n3, n2, n1, n0));

      let e = 0;
      if (!n0) e++; if (!n1) e++; if (!n2) e++; if (!n3) e++;
      EMPTY_TAB[i] = e;

      let m = 0;
      if (n0 && n0 === n1) m++;
      if (n1 && n1 === n2) m++;
      if (n2 && n2 === n3) m++;
      MERGE_TAB[i] = m;

      // monotonicity (fastcore.py): d^4 rank-weighted violations, best of
      // the two scan directions. NOTE: zeros count as rank 0 — empties
      // contribute to the penalty exactly as in the published source.
      let inc = 0, dec = 0;
      let a, b, d;
      a = n0; b = n1; d = a - b;
      if (d > 0) { dec += d * d * d * d; } else if (d < 0) { inc += d * d * d * d; }
      a = n1; b = n2; d = a - b;
      if (d > 0) { dec += d * d * d * d; } else if (d < 0) { inc += d * d * d * d; }
      a = n2; b = n3; d = a - b;
      if (d > 0) { dec += d * d * d * d; } else if (d < 0) { inc += d * d * d * d; }
      MONO_TAB[i] = Math.min(inc, dec);
    }
  })();

  // ------------------------------------------------------------------
  // Moves on the 4-row state
  // ------------------------------------------------------------------
  function applyMove(rows, dir) {
    if (dir === DIR_LEFT || dir === DIR_RIGHT) {
      const t = MOVE_TAB[dir];
      return [t[rows[0]], t[rows[1]], t[rows[2]], t[rows[3]]];
    }
    const t = dir === DIR_UP ? MOVE_TAB[DIR_UP] : MOVE_TAB[DIR_DOWN];
    const c0 = t[colOf(rows, 0)], c1 = t[colOf(rows, 1)], c2 = t[colOf(rows, 2)], c3 = t[colOf(rows, 3)];
    return [
      (c0 & 15) | ((c1 & 15) << 4) | ((c2 & 15) << 8) | ((c3 & 15) << 12),
      ((c0 >> 4) & 15) | ((c1 >> 4) & 15) << 4 | ((c2 >> 4) & 15) << 8 | ((c3 >> 4) & 15) << 12,
      ((c0 >> 8) & 15) | ((c1 >> 8) & 15) << 4 | ((c2 >> 8) & 15) << 8 | ((c3 >> 8) & 15) << 12,
      ((c0 >> 12) & 15) | ((c1 >> 12) & 15) << 4 | ((c2 >> 12) & 15) << 8 | ((c3 >> 12) & 15) << 12,
    ];
  }

  function colOf(rows, j) {
    const sh = 4 * j;
    return ((rows[0] >> sh) & 15) | (((rows[1] >> sh) & 15) << 4) |
           (((rows[2] >> sh) & 15) << 8) | (((rows[3] >> sh) & 15) << 12);
  }

  function rowsEqual(a, b) {
    return a[0] === b[0] && a[1] === b[1] && a[2] === b[2] && a[3] === b[3];
  }

  // ------------------------------------------------------------------
  // Utility function (ported 1:1 from fastcore.py evaluate())
  // ------------------------------------------------------------------
  function evalRows(rows) {
    let empties = 0, merges = 0, mono = 0;
    for (let j = 0; j < 4; j++) {
      const row = rows[j];
      empties += EMPTY_TAB[row];
      merges += MERGE_TAB[row];
      mono += MONO_TAB[row];
      const col = colOf(rows, j);
      empties += EMPTY_TAB[col];
      merges += MERGE_TAB[col];
      mono += MONO_TAB[col];
    }
    // max tile + corner check (cells 0, 3, 12, 15)
    let maxE = 0;
    for (let j = 0; j < 4; j++) {
      const r = rows[j];
      let n;
      n = r & 15; if (n > maxE) maxE = n;
      n = (r >> 4) & 15; if (n > maxE) maxE = n;
      n = (r >> 8) & 15; if (n > maxE) maxE = n;
      n = (r >> 12) & 15; if (n > maxE) maxE = n;
    }
    const cornerHit = maxE > 0 && (
      (rows[0] & 15) === maxE ||
      ((rows[0] >> 12) & 15) === maxE ||
      (rows[3] & 15) === maxE ||
      ((rows[3] >> 12) & 15) === maxE
    );
    return W_EMPTY * empties + W_MERGE * merges - W_MONO * mono + (cornerHit ? CORNER_BONUS : 0);
  }

  // ------------------------------------------------------------------
  // Expectimax (full chance expansion, 2/4 spawn mix when empties <= 6)
  // with a per-move transposition table (fresh each root call, like
  // fastcore.py's search_root). Node type is determined by depth parity,
  // so (board, depth) is a safe key. Time-cutoff nodes are NOT cached.
  // ------------------------------------------------------------------
  let searchTimedOut = false;

  // Memory guard: string-keyed Map entries are heavy (~100 bytes each);
  // cap the table so a long search can't balloon the tab's memory.
  const TT_LIMIT = 150000;

  function boardKey(rows, depth) {
    return rows[0] + "," + rows[1] + "," + rows[2] + "," + rows[3] + "|" + depth;
  }

  function maxNode(rows, depth, deadline, tt) {
    if (depth <= 0) return evalRows(rows);
    const key = boardKey(rows, depth);
    const cached = tt.get(key);
    if (cached !== undefined) return cached;

    let best = -Infinity;
    for (let dir = 0; dir < 4; dir++) {
      const next = applyMove(rows, dir);
      if (rowsEqual(next, rows)) continue;
      const v = chanceNode(next, depth - 1, deadline, tt);
      if (v > best) best = v;
    }
    if (best === -Infinity) best = evalRows(rows) - GAME_OVER_PENALTY;
    if (!searchTimedOut && tt.size < TT_LIMIT) tt.set(key, best);
    return best;
  }

  function chanceNode(rows, depth, deadline, tt) {
    if (depth <= 0) return evalRows(rows); // frontier: no spawn simulation (as in fastcore.py)
    if (Date.now() > deadline) {
      searchTimedOut = true;
      return evalRows(rows); // time-slice cutoff (not cached)
    }
    const key = boardKey(rows, depth);
    const cached = tt.get(key);
    if (cached !== undefined) return cached;

    const empties = [];
    for (let i = 0; i < 16; i++) {
      const r = i >> 2;
      if (!((rows[r] >> (4 * (i & 3))) & 15)) empties.push(i);
    }
    const n = empties.length;
    if (n === 0) {
      const v = maxNode(rows, depth, deadline, tt);
      if (!searchTimedOut && tt.size < TT_LIMIT) tt.set(key, v);
      return v;
    }

    const modelFours = n <= 6;
    const invN = 1 / n;
    let total = 0;
    for (let k = 0; k < n; k++) {
      const cell = empties[k];
      const r = cell >> 2, sh = 4 * (cell & 3);

      const g2 = rows.slice();
      g2[r] |= 1 << sh;
      const v2 = maxNode(g2, depth - 1, deadline, tt);

      if (modelFours) {
        const g4 = rows.slice();
        g4[r] |= 2 << sh;
        const v4 = maxNode(g4, depth - 1, deadline, tt);
        total += 0.9 * invN * v2 + 0.1 * invN * v4;
      } else {
        total += invN * v2;
      }
    }
    if (!searchTimedOut && tt.size < TT_LIMIT) tt.set(key, total);
    return total;
  }

  // ------------------------------------------------------------------
  // Public API
  // ------------------------------------------------------------------
  function valuesToRows(values) {
    const rows = [0, 0, 0, 0];
    for (let r = 0; r < 4; r++)
      for (let c = 0; c < 4; c++) {
        const v = values[r][c];
        if (v) rows[r] |= Math.log2(v) << (4 * c);
      }
    return rows;
  }

  /**
   * Choose the best move for this board.
   * @param {number[][]} values 4x4 board (0 = empty, powers of two)
   * @param {number} timeMs wall-clock budget
   * @returns {number} 0=left, 1=right, 2=up, 3=down, or -1 if no legal move
   */
  function bestMoveDir(values, timeMs = 100) {
    const rows = valuesToRows(values);

    let fallback = -1;
    for (let dir = 0; dir < 4; dir++) {
      if (!rowsEqual(applyMove(rows, dir), rows)) { fallback = dir; break; }
    }
    if (fallback === -1) return -1;

    const deadline = Date.now() + timeMs;
    let bestDir = fallback;

    // Iterative deepening; keep the best move from the last COMPLETED depth.
    const MAX_DEPTH = 12;
    for (let depth = 1; depth <= MAX_DEPTH; depth++) {
      searchTimedOut = false;
      const tt = new Map(); // fresh transposition table per depth iteration
      let score = -Infinity;
      let iterDir = -1;
      let cutoff = false;
      for (let dir = 0; dir < 4; dir++) {
        const next = applyMove(rows, dir);
        if (rowsEqual(next, rows)) continue;
        const v = chanceNode(next, depth - 1, deadline, tt);
        if (v > score) { score = v; iterDir = dir; }
        if (Date.now() > deadline) { cutoff = true; break; }
      }
      if (iterDir !== -1 && (!cutoff || depth === 1)) bestDir = iterDir;
      if (cutoff) break;
    }
    return bestDir;
  }

  const DIR_NAMES = ["left", "right", "up", "down"];

  /**
   * @param {number[][]} values 4x4 board
   * @param {number} timeMs budget
   * @returns {"left"|"right"|"up"|"down"|null}
   */
  function bestMove(values, timeMs = 100) {
    const d = bestMoveDir(values, timeMs);
    return d === -1 ? null : DIR_NAMES[d];
  }

  const api = {
    bestMove, bestMoveDir, evalRows, valuesToRows, applyMove,
    DIR_LEFT, DIR_RIGHT, DIR_UP, DIR_DOWN,
    weights: { W_EMPTY, W_MERGE, W_MONO, CORNER_BONUS, GAME_OVER_PENALTY },
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.AI2048 = api;
})(typeof self !== "undefined" ? self : this);