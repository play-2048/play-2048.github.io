(() => {
  "use strict";

  const SIZE = 4;
  const MOVE_ANIM_MS = 150;

  const boardEl = document.getElementById("board");
  const gridEl = document.getElementById("grid");
  const tilesEl = document.getElementById("tiles");
  const scoreEl = document.getElementById("score");
  const bestEl = document.getElementById("best");
  const rotateBtn = document.getElementById("rotate-btn");
  const flipBtn = document.getElementById("flip-btn");
  const pivotBtn = document.getElementById("pivot-btn");
  const restartBtn = document.getElementById("restart-btn");
  const overlayEl = document.getElementById("overlay");
  const overlayMsg = document.getElementById("overlay-message");
  const overlayBtn = document.getElementById("overlay-btn");
  const overlayKeepBtn = document.getElementById("overlay-keep-btn");

  let tiles = new Map(); // id -> { id, value, row, col, el, mergedInto? }
  let nextId = 1;
  let score = 0;
  const store = {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode / file:// */ } },
  };
  let best = parseInt(store.get("2048-best") || "0", 10) || 0;
  let busy = false;
  let gameOver = false;
  let won = false;
  let wonAcknowledged = false;

  // ---------- background cells ----------
  for (let i = 0; i < SIZE * SIZE; i++) {
    const cell = document.createElement("div");
    cell.className = "cell";
    gridEl.appendChild(cell);
  }

  // ---------- helpers ----------
  const key = (r, c) => r * SIZE + c;

  function buildGrid() {
    const grid = Array.from({ length: SIZE }, () => Array(SIZE).fill(null));
    for (const t of tiles.values()) grid[t.row][t.col] = t;
    return grid;
  }

  function emptyCells() {
    const grid = buildGrid();
    const cells = [];
    for (let r = 0; r < SIZE; r++)
      for (let c = 0; c < SIZE; c++)
        if (!grid[r][c]) cells.push([r, c]);
    return cells;
  }

  function positionTile(t) {
    // Use the standalone `translate` property so `scale` keyframe
    // animations (pop/appear) scale around the tile's own center.
    t.el.style.translate =
      `calc(${t.col} * (100% + var(--gap))) calc(${t.row} * (100% + var(--gap)))`;
  }

  function tileClass(t) {
    return `tile v${t.value}${t.isNew ? " new" : ""}${t.justMerged ? " merged" : ""}`;
  }

  function setTileValue(t) {
    t.el.textContent = t.value;
    t.el.className = tileClass(t);
    // retrigger pop animation
    if (t.justMerged) {
      t.el.style.animation = "none";
      void t.el.offsetWidth;
      t.el.style.animation = "";
    }
  }

  function addTile(value, row, col, isNew = false) {
    const el = document.createElement("div");
    const t = { id: nextId++, value, row, col, el, isNew, justMerged: false };
    el.className = tileClass(t);
    el.textContent = value;
    el.classList.add("no-transition");
    positionTile(t);
    tilesEl.appendChild(el);
    void el.offsetWidth; // flush so the transition-disabled position applies first
    el.classList.remove("no-transition");
    tiles.set(t.id, t);
    return t;
  }

  function spawnTile() {
    const cells = emptyCells();
    if (!cells.length) return;
    const [r, c] = cells[Math.floor(Math.random() * cells.length)];
    addTile(Math.random() < 0.9 ? 2 : 4, r, c, true);
  }

  function updateScore(gain) {
    score += gain;
    scoreEl.textContent = score;
    if (score > best) {
      best = score;
      bestEl.textContent = best;
      store.set("2048-best", String(best));
    }
  }

  // ---------- movement ----------
  function move(dir) {
    if (busy || gameOver) return;

    // All game rules live in logic.js (pure, unit-tested). It returns a plan
    // of tile movements; the DOM layer only animates according to that plan.
    const valueGrid = buildGrid().map((row) => row.map((t) => (t ? t.value : 0)));
    const res = Logic2048.planMove(valueGrid, dir);
    if (!res.moved) return;

    busy = true;
    const grid = buildGrid();
    const toRemove = [];

    for (const p of res.plan) {
      const t = grid[p.fromR][p.fromC];
      t.row = p.toR; t.col = p.toC;
      if (p.value !== t.value) {
        t.pendingValue = p.value;
        t.justMerged = true;
        if (p.value === 2048) won = true;
      }
      for (const [ar, ac] of p.absorbed) {
        const a = grid[ar][ac];
        a.row = p.toR; a.col = p.toC;
        a.mergedInto = t;
        toRemove.push(a);
      }
    }
    const gained = res.gained;
    // reset stale visual flags (keep merged/new animations for this move)
    for (const t of tiles.values()) {
      if (!t.mergedInto && !t.isNew) {
        t.el.className = `tile v${t.value}`;
        t.el.textContent = t.value;
      }
    }
    for (const t of tiles.values()) positionTile(t);

    setTimeout(() => {
      // remove merged-away tiles
      for (const t of toRemove) {
        t.el.remove();
        tiles.delete(t.id);
      }
      // finalize values (doubled values appear only after the slide finishes)
      for (const t of tiles.values()) {
        if (t.pendingValue) { t.value = t.pendingValue; delete t.pendingValue; }
        t.justMerged = false;
        t.isNew = false;
        setTileValue(t);
      }
      updateScore(gained);
      spawnTile();
      busy = false;
      checkGameState();
    }, MOVE_ANIM_MS);
  }

  // ---------- rotation (the twist!) ----------
  // Rotate every tile 90° clockwise: (r, c) -> (c, SIZE-1-r).
  // Tiles slide to their new cells via the normal CSS transition,
  // so the numbers stay perfectly upright the whole time.
  // Transform every tile through (row, col) -> [newRow, newCol]; tiles slide
  // to their new cells so numbers stay upright. Used by rotate/flip/pivot.
  function transformBoard(fn, btn) {
    if (busy || gameOver) return;
    busy = true;

    const transformed = new Map();
    for (const t of tiles.values()) {
      const [nr, nc] = fn(t.row, t.col);
      transformed.set(t.id, { ...t, row: nr, col: nc });
    }

    tiles = transformed;
    for (const t of tiles.values()) positionTile(t);

    if (btn) {
      btn.classList.remove("spin");
      void btn.offsetWidth;
      btn.classList.add("spin");
    }

    setTimeout(() => {
      busy = false;
      checkGameState();
    }, MOVE_ANIM_MS);
  }

  // 90° clockwise: (r, c) -> (c, SIZE-1-r)
  function rotateBoard() {
    transformBoard((r, c) => [c, SIZE - 1 - r], rotateBtn);
  }

  // Horizontal mirror: (r, c) -> (r, SIZE-1-c)
  function flipH() {
    transformBoard((r, c) => [r, SIZE - 1 - c], flipBtn);
  }

  // Pivot: reflect across the anti-diagonal ("/"): (r, c) -> (SIZE-1-c, SIZE-1-r)
  function pivotBoard() {
    transformBoard((r, c) => [SIZE - 1 - c, SIZE - 1 - r], pivotBtn);
  }

  // ---------- game state ----------
  function canMove() {
    if (emptyCells().length) return true;
    const grid = buildGrid();
    for (let r = 0; r < SIZE; r++) {
      for (let c = 0; c < SIZE; c++) {
        const v = grid[r][c].value;
        if (r + 1 < SIZE && grid[r + 1][c].value === v) return true;
        if (c + 1 < SIZE && grid[r][c + 1].value === v) return true;
      }
    }
    return false;
  }

  function checkGameState() {
    // Game over is terminal and takes priority: the win overlay must never
    // block it (a won game can continue until the board is stuck).
    if (!canMove()) {
      gameOver = true;
      showOverlay("Game over!", false);
      return;
    }
    if (won && !wonAcknowledged && !aiRunning) {
      showOverlay("You win! 🎉", true);
    }
  }

  function showOverlay(message, isWin) {
    overlayMsg.textContent = message;
    overlayEl.classList.toggle("won", isWin);
    overlayKeepBtn.classList.toggle("hidden", !isWin); // only on the win modal
    overlayEl.classList.remove("hidden");
  }

  function hideOverlay() {
    overlayEl.classList.add("hidden");
  }

  function newGame() {
    tilesEl.innerHTML = "";
    tiles.clear();
    score = 0;
    scoreEl.textContent = "0";
    gameOver = false;
    won = false;
    wonAcknowledged = false;
    busy = false;
    if (aiRunning) stopAI();
    hideOverlay();
    spawnTile();
    spawnTile();
  }

  // ---------- input ----------
  const KEY_DIRS = {
    ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right",
    w: "up", s: "down", a: "left", d: "right",
    W: "up", S: "down", A: "left", D: "right",
  };

  document.addEventListener("keydown", (e) => {
    if (aiRunning && e.key !== "r" && !KEY_DIRS[e.key]) return;
    if (aiRunning) { e.preventDefault(); return; } // ignore manual moves while AI plays
    if (e.key === "r" || e.key === "R") {
      e.preventDefault();
      rotateBoard();
      return;
    }
    const dir = KEY_DIRS[e.key];
    if (dir) {
      e.preventDefault();
      move(dir);
    }
  });

  // Touch / swipe
  let touchStart = null;
  boardEl.addEventListener("touchstart", (e) => {
    if (e.touches.length === 1) {
      touchStart = { x: e.touches[0].clientX, y: e.touches[0].clientY };
    }
  }, { passive: true });

  boardEl.addEventListener("touchend", (e) => {
    if (!touchStart) return;
    const dx = e.changedTouches[0].clientX - touchStart.x;
    const dy = e.changedTouches[0].clientY - touchStart.y;
    touchStart = null;
    const absX = Math.abs(dx), absY = Math.abs(dy);
    if (aiRunning) return;
    if (Math.max(absX, absY) < 30) return; // too small, ignore
    if (absX > absY) move(dx > 0 ? "right" : "left");
    else move(dy > 0 ? "down" : "up");
  });

  // ---------- AI play (expectimax from ai.js) ----------
  const aiStartBtn = document.getElementById("ai-start-btn");
  const aiStopBtn = document.getElementById("ai-stop-btn");
  let aiRunning = false;

  function aiLoop() {
    if (!aiRunning) return;
    if (gameOver) { stopAI(); return; }
    const valueGrid = buildGrid().map((row) => row.map((t) => (t ? t.value : 0)));
    const dir = AI2048.bestMove(valueGrid, 300); // thinking budget per move (deeper = stronger)
    if (!dir) { stopAI(); return; }
    move(dir);
    // pace the animation: next turn after the move animation + a short pause
    setTimeout(aiLoop, MOVE_ANIM_MS + 80);
  }

  function startAI() {
    if (aiRunning || gameOver) return;
    aiRunning = true;
    wonAcknowledged = true; // AI keeps playing past 2048: no win modal
    hideOverlay();
    aiStartBtn.disabled = true;
    aiStopBtn.disabled = false;
    aiLoop();
  }

  function stopAI() {
    aiRunning = false;
    aiStartBtn.disabled = false;
    aiStopBtn.disabled = true;
  }

  aiStartBtn.addEventListener("click", startAI);
  aiStopBtn.addEventListener("click", stopAI);

  rotateBtn.addEventListener("click", () => { if (!aiRunning) rotateBoard(); });
  flipBtn.addEventListener("click", () => { if (!aiRunning) flipH(); });
  pivotBtn.addEventListener("click", () => { if (!aiRunning) pivotBoard(); });
  restartBtn.addEventListener("click", newGame);
  overlayBtn.addEventListener("click", () => {
    if (gameOver) newGame();
    else { wonAcknowledged = true; hideOverlay(); }
  });
  overlayKeepBtn.addEventListener("click", () => {
    wonAcknowledged = true;
    hideOverlay();
  });

  // ---------- test hook (used by automated tests; harmless in production) ----------
  window.__2048 = {
    /** Replace the board with fixed values (0 = empty). */
    setBoard(values) {
      tilesEl.innerHTML = "";
      tiles.clear();
      score = 0;
      scoreEl.textContent = "0";
      gameOver = false; won = false; wonAcknowledged = false; busy = false;
      hideOverlay();
      for (let r = 0; r < SIZE; r++)
        for (let c = 0; c < SIZE; c++)
          if (values[r][c]) addTile(values[r][c], r, c);
    },
    /** Current board as a 4x4 array of values (0 = empty). */
    getState() {
      const grid = buildGrid();
      return grid.map(row => row.map(t => (t ? t.value : 0)));
    },
    getScore: () => score,
    move: (dir) => move(dir),
    rotate: () => rotateBoard(),
    /** Run the post-move game-state check (test hook). */
    check: () => checkGameState(),
    /** Force the won flag (test hook). */
    setWon: (v) => { won = v; },
    /** Resolves once any in-flight animation is done. */
    idle: () => new Promise(res => {
      const tick = () => (busy ? setTimeout(tick, 20) : res());
      tick();
    }),
  };

  // ---------- start ----------
  bestEl.textContent = best;
  newGame();
})();