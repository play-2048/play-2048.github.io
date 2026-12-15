// Pure 2048 logic — no DOM. Operates on a 4x4 grid of numbers (0 = empty).
// Shared by the UI (game.js) and the Node test suite.
(function (root) {
  "use strict";

  const SIZE = 4;

  // Coordinates of each cell in a "line", ordered from the movement edge inward.
  function lineCoords(dir, i, j) {
    switch (dir) {
      case "up":    return [j, i];
      case "down":  return [SIZE - 1 - j, i];
      case "left":  return [i, j];
      case "right": return [i, SIZE - 1 - j];
      default: throw new Error("bad direction: " + dir);
    }
  }

  // Slide + merge one line (array of values, edge-first). Returns the new line,
  // the score gained, and whether anything moved. Each tile merges at most once.
  function slideLine(line) {
    const vals = line.filter(Boolean);
    const out = [];
    let gained = 0;
    for (let i = 0; i < vals.length; ) {
      if (vals[i + 1] === vals[i]) {
        const merged = vals[i] * 2;
        out.push(merged);
        gained += merged;
        i += 2;
      } else {
        out.push(vals[i]);
        i += 1;
      }
    }
    while (out.length < SIZE) out.push(0);

    let moved = false;
    for (let k = 0; k < SIZE; k++) if (out[k] !== line[k]) { moved = true; break; }
    return { line: out, gained, moved };
  }

  // Apply a move to a grid. Returns { grid, gained, moved } with a NEW grid.
  function move(grid, dir) {
    const next = Array.from({ length: SIZE }, () => Array(SIZE).fill(0));
    let gained = 0;
    let moved = false;

    for (let i = 0; i < SIZE; i++) {
      const line = [];
      for (let j = 0; j < SIZE; j++) {
        const [r, c] = lineCoords(dir, i, j);
        line.push(grid[r][c]);
      }
      const res = slideLine(line);
      if (res.moved) moved = true;
      gained += res.gained;
      for (let j = 0; j < SIZE; j++) {
        const [r, c] = lineCoords(dir, i, j);
        next[r][c] = res.line[j];
      }
    }
    return { grid: next, gained, moved };
  }

  // Plan a move while preserving tile identity (for animation).
  // Returns { grid, gained, moved, plan } where plan is a list of
  //   { fromR, fromC, toR, toC, value, absorbed: [[r, c], ...] }
  // describing where each surviving tile ends up and which tiles it absorbs.
  function planMove(grid, dir) {
    const next = Array.from({ length: SIZE }, () => Array(SIZE).fill(0));
    const plan = [];
    let gained = 0;
    let moved = false;

    for (let i = 0; i < SIZE; i++) {
      const line = [];
      for (let j = 0; j < SIZE; j++) {
        const [r, c] = lineCoords(dir, i, j);
        if (grid[r][c]) line.push({ r, c, v: grid[r][c] });
      }
      let target = 0;
      let k = 0;
      while (k < line.length) {
        const t = line[k];
        const n = line[k + 1];
        const [tr, tc] = lineCoords(dir, i, target);
        if (n && n.v === t.v) {
          const value = t.v * 2;
          gained += value;
          if (t.r !== tr || t.c !== tc) moved = true;
          if (n.r !== tr || n.c !== tc) moved = true;
          plan.push({ fromR: t.r, fromC: t.c, toR: tr, toC: tc, value, absorbed: [[n.r, n.c]] });
          next[tr][tc] = value;
          k += 2;
        } else {
          if (t.r !== tr || t.c !== tc) moved = true;
          plan.push({ fromR: t.r, fromC: t.c, toR: tr, toC: tc, value: t.v, absorbed: [] });
          next[tr][tc] = t.v;
          k += 1;
        }
        target++;
      }
    }
    return { grid: next, gained, moved, plan };
  }

  // Rotate a grid 90° clockwise: (r, c) -> (c, SIZE-1-r). Returns a NEW grid.
  function rotateCW(grid) {
    const out = Array.from({ length: SIZE }, () => Array(SIZE).fill(0));
    for (let r = 0; r < SIZE; r++)
      for (let c = 0; c < SIZE; c++)
        out[c][SIZE - 1 - r] = grid[r][c];
    return out;
  }

  function clone(grid) {
    return grid.map((row) => row.slice());
  }

  function eq(a, b) {
    for (let r = 0; r < SIZE; r++)
      for (let c = 0; c < SIZE; c++)
        if (a[r][c] !== b[r][c]) return false;
    return true;
  }

  const api = { SIZE, lineCoords, slideLine, move, planMove, rotateCW, clone, eq };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.Logic2048 = api;
})(typeof self !== "undefined" ? self : this);