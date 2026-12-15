// Node test suite for the pure 2048 logic — arrays in, arrays out. No browser.
"use strict";
const L = require("./logic.js");

let pass = 0, fail = 0;
function eq(name, actual, expected) {
  const A = JSON.stringify(actual), E = JSON.stringify(expected);
  if (A === E) pass++;
  else { fail++; console.log(`FAIL ${name}\n  expected: ${E}\n  actual:   ${A}`); }
}
const Z = [0, 0, 0, 0];
const grid = (...rows) => rows;

// ---------- slideLine ----------
eq("slide [2,2,4,-]", L.slideLine([2, 2, 4, 0]).line, [4, 4, 0, 0]);
eq("slide [4,2,2,-]", L.slideLine([4, 2, 2, 0]).line, [4, 4, 0, 0]);
eq("slide [2,2,2,2]", L.slideLine([2, 2, 2, 2]).line, [4, 4, 0, 0]);
eq("slide [2,2,2,-]", L.slideLine([2, 2, 2, 0]).line, [4, 2, 0, 0]);
eq("slide [_,_,_,2]", L.slideLine([0, 0, 0, 2]).line, [2, 0, 0, 0]);
eq("slide [4,4,2,2]", L.slideLine([4, 4, 2, 2]).line, [8, 4, 0, 0]);
eq("slide score [2,2,4,4]", L.slideLine([2, 2, 4, 4]).gained, 12);
eq("slide score [4,4,2,2]", L.slideLine([4, 4, 2, 2]).gained, 12);
eq("slide moved=false noop", L.slideLine([2, 4, 0, 0]).moved, false);
eq("slide moved=true", L.slideLine([0, 2, 0, 0]).moved, true);

// ---------- move: all four directions ----------
eq("move left", L.move(grid([0, 2, 2, 0], Z, Z, Z), "left").grid,
  grid([4, 0, 0, 0], Z, Z, Z));
eq("move right", L.move(grid([2, 2, 0, 0], Z, Z, Z), "right").grid,
  grid([0, 0, 0, 4], Z, Z, Z));
eq("move up", L.move(grid([0, 2, 0, 0], [0, 2, 0, 0], Z, Z), "up").grid,
  grid([0, 4, 0, 0], Z, Z, Z));
eq("move down", L.move(grid([0, 2, 0, 0], [0, 2, 0, 0], Z, Z), "down").grid,
  grid(Z, Z, Z, [0, 4, 0, 0]));
eq("move down score", L.move(grid([0, 2, 0, 0], [0, 2, 0, 0], Z, Z), "down").gained, 4);
eq("move left score double", L.move(grid([2, 2, 4, 4], Z, Z, Z), "left").gained, 12);

// full row, no empties
eq("move left full row", L.move(grid([2, 2, 4, 8], Z, Z, Z), "left").grid[0], [4, 4, 8, 0]);
eq("move right full row", L.move(grid([2, 2, 4, 8], Z, Z, Z), "right").grid[0], [0, 4, 4, 8]);

// original grid not mutated
{
  const g = grid([0, 2, 2, 0], Z, Z, Z);
  L.move(g, "left");
  eq("move is pure", g, grid([0, 2, 2, 0], Z, Z, Z));
}

// moved=false when nothing can move
{
  const stuck = grid([2, 4, 2, 4], [4, 2, 4, 2], [2, 4, 2, 4], [4, 2, 4, 2]);
  for (const d of ["left", "right", "up", "down"])
    eq(`stuck board no move ${d}`, L.move(stuck, d).moved, false);
}

// ---------- rotate ----------
{
  const g = grid([1, 2, 3, 4], [5, 6, 7, 8], [9, 10, 11, 12], [13, 14, 15, 16]);
  eq("rotateCW once", L.rotateCW(g),
    grid([13, 9, 5, 1], [14, 10, 6, 2], [15, 11, 7, 3], [16, 12, 8, 4]));
  let r = g;
  for (let i = 0; i < 4; i++) r = L.rotateCW(r);
  eq("rotate x4 = identity", r, g);
  // permutation preserved (multiset of values)
  const flatG = g.flat().sort((a, b) => a - b);
  const flatR = L.rotateCW(g).flat().sort((a, b) => a - b);
  eq("rotate preserves values", flatR, flatG);
}

// ---------- rotate + move interaction (screen-relative) ----------
{
  // tile at (0,1); rotate CW -> (1,3); move down -> (3,3)
  let g = grid([0, 2, 0, 0], Z, Z, Z);
  g = L.rotateCW(g);
  eq("rotate places at (1,3)", g[1][3], 2);
  g = L.move(g, "down").grid;
  eq("move down after rotate", g[3][3], 2);
  eq("move down after rotate clears old cell", g[1][3], 0);
}

// ---------- planMove: identity-preserving plan must agree with move ----------
{
  const boards = [
    grid([0, 2, 2, 0], Z, Z, Z),
    grid([2, 2, 4, 4], [8, 0, 0, 8], [2, 0, 0, 2], Z),
    grid([2, 4, 8, 16], [32, 64, 128, 256], [512, 1024, 2, 2], [4, 0, 0, 0]),
    grid([0, 0, 0, 2], [0, 0, 0, 2], [0, 0, 0, 2], [0, 0, 0, 2]),
  ];
  let bad = null;
  for (const b of boards) {
    for (const d of ["left", "right", "up", "down"]) {
      const pure = L.move(b, d);
      const planned = L.planMove(b, d);
      if (!L.eq(pure.grid, planned.grid)) bad = `grid mismatch ${d} ${JSON.stringify(b)}`;
      if (pure.moved !== planned.moved) bad = `moved mismatch ${d}`;
      if (pure.gained !== planned.gained) bad = `gained mismatch ${d}`;
      // plan sanity: from cells occupied, to cells get the value,
      // absorbed tiles equal the survivor's original value
      const fromSeen = new Set();
      for (const p of planned.plan) {
        const fk = p.fromR + "," + p.fromC;
        if (fromSeen.has(fk)) bad = "from cell reused in plan";
        fromSeen.add(fk);
        if (!b[p.fromR][p.fromC]) bad = "from cell empty in plan";
        if (planned.grid[p.toR][p.toC] !== p.value) bad = "to cell value wrong";
        for (const [ar, ac] of p.absorbed) {
          if (b[ar][ac] !== p.value / 2) bad = "absorbed value wrong";
          if (b[p.fromR][p.fromC] !== p.value / 2 && !p.absorbed.length) bad = "?";
        }
      }
      // every occupied cell accounted for
      let occupied = 0;
      for (const row of b) for (const v of row) if (v) occupied++;
      let plannedCount = 0;
      for (const p of planned.plan) plannedCount += 1 + p.absorbed.length;
      if (occupied !== plannedCount) bad = "plan lost or duplicated a tile";
    }
  }
  eq("planMove invariants", bad, null);
}

// ---------- invariants under fuzzing ----------
{
  let seed = 12345;
  const rand = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const dirs = ["left", "right", "up", "down"];
  let g = grid([2, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 2]);
  let bad = null;
  for (let step = 0; step < 10000 && !bad; step++) {
    const act = rand() < 0.2 ? "rotate" : dirs[Math.floor(rand() * 4)];
    const before = L.clone(g);
    if (act === "rotate") {
      g = L.rotateCW(g);
      // rotation must preserve the multiset of tile values exactly
      if (JSON.stringify(g.flat().sort()) !== JSON.stringify(before.flat().sort()))
        bad = `rotate changed tiles at step ${step}`;
    } else {
      const res = L.move(g, act);
      if (res.moved) {
        // score gained must equal sum of doubled tiles created;
        // simplest invariant: sum of values can only grow by gained/... check:
        const sumBefore = before.flat().reduce((a, b) => a + b, 0);
        const sumAfter = res.grid.flat().reduce((a, b) => a + b, 0);
        if (sumAfter !== sumBefore) // merges don't change the sum; no spawn in pure move
          bad = `move changed tile sum at step ${step} (${sumBefore} -> ${sumAfter})`;
        // tile count can only shrink or stay (merges)
        const countBefore = before.flat().filter(Boolean).length;
        const countAfter = res.grid.flat().filter(Boolean).length;
        if (countAfter > countBefore)
          bad = `move created tiles at step ${step}`;
      }
      g = res.grid;
    }
    // structural invariants every step
    if (g.length !== 4 || g.some(r => r.length !== 4)) bad = `shape broken at ${step}`;
    if (g.flat().some(v => !Number.isInteger(v) || v < 0 || (v !== 0 && (v & (v - 1)) !== 0)))
      bad = `invalid value at step ${step}`;
  }
  eq("fuzz invariants", bad, null);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);