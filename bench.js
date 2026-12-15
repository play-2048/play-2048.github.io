// Headless benchmark: play full games with the AI and report strength.
// Usage: node bench.js [games] [timePerMoveMs]
"use strict";
const L = require("./logic.js");
const AI = require("./ai.js");

const games = parseInt(process.argv[2] || "20", 10);
const budget = parseInt(process.argv[3] || "30", 10);

function spawn(grid) {
  const empties = [];
  for (let r = 0; r < 4; r++)
    for (let c = 0; c < 4; c++)
      if (!grid[r][c]) empties.push([r, c]);
  if (!empties.length) return;
  const [r, c] = empties[Math.floor(Math.random() * empties.length)];
  grid[r][c] = Math.random() < 0.9 ? 2 : 4;
}

let seed = 987654321;
const origRandom = Math.random;
Math.random = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;

const results = [];
const t0 = Date.now();
for (let game = 0; game < games; game++) {
  let grid = L.clone([[0,0,0,0],[0,0,0,0],[0,0,0,0],[0,0,0,0]]);
  spawn(grid); spawn(grid);
  let moves = 0, gameTime = 0;
  while (true) {
    const mt = Date.now();
    const dir = AI.bestMove(grid, budget);
    gameTime += Date.now() - mt;
    if (!dir) break;
    const res = L.move(grid, dir);
    if (!res.moved) break;
    grid = res.grid;
    spawn(grid);
    moves++;
  }
  const maxTile = Math.max(...grid.flat());
  const score = grid.flat().reduce((a, b) => a + b, 0); // proxy (spawns add value)
  results.push({ maxTile, moves, msPerMove: Math.round(gameTime / moves) });
}
Math.random = origRandom;

const byTile = {};
for (const r of results) byTile[r.maxTile] = (byTile[r.maxTile] || 0) + 1;
const avg = (k) => Math.round(results.reduce((a, r) => a + r[k], 0) / results.length);
console.log(`games: ${games}, budget: ${budget}ms/move, wall time: ${((Date.now() - t0) / 1000).toFixed(1)}s`);
console.log("max tile distribution:", JSON.stringify(byTile));
console.log(`avg moves/game: ${avg("moves")}, avg ms/move: ${avg("msPerMove")}`);