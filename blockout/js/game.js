/* Live game state: the board as the player sees it, plus moves and undo.
 *
 * Three things beyond plain blocks:
 *   mask      cells that are not part of the board at all
 *   locks     a block frozen until N others have been cleared
 *   spawners  a patch that produces its block, once, when fully uncovered
 *
 * Spawning is a consequence of a move rather than a move of its own, so each
 * history entry carries the list of spawners it set off. Undo un-fires those
 * first and only then reverses the move itself — otherwise a freshly spawned
 * block would still be sitting in the cells the undo needs. */
(function (global) {
  'use strict';

  const R = global.Rules;
  const OPPOSITE = { top: 'bottom', bottom: 'top', left: 'right', right: 'left' };

  function Game() {
    this.level = null;
    this.cols = 0;
    this.rows = 0;
    this.mask = null;
    this.gates = [];
    this.blocks = [];
    this.spawners = [];
    this.grid = null;
    this.history = [];
    this.cleared = 0;
    this.startedAt = 0;
    this.elapsed = 0;
    this.running = false;
    this.won = false;
    this.hintsUsed = 0;
    this.onSpawn = null;          // callback for the renderer
  }

  Game.prototype.load = function (levelData) {
    this.level = levelData;
    this.cols = levelData.cols;
    this.rows = levelData.rows;
    /* The board's shape. Anything not in the mask — whether it came from a
       mask style or from a scattered punched-out cell — is VOID, which every
       check in Rules already treats as wall. */
    this.mask = levelData.mask ? Uint8Array.from(levelData.mask) : null;
    // gates carry mutable usage, so the level data must not be shared
    this.gates = levelData.gates.map(g => Object.assign({}, g, { used: 0 }));
    this.blocks = levelData.blocks.map(b => ({
      id: b.id,
      color: b.color,
      cells: b.cells.map(([c, r]) => [c, r]),
      home: b.cells.map(([c, r]) => [c, r]),
      lock: b.lock || 0,
      isSpawn: !!b.spawned,
      pending: !!b.spawned,
      removed: false
    }));
    this.spawners = (levelData.spawners || []).map(s => ({
      id: s.id,
      blockIds: s.blockIds.slice(),
      color: s.color,
      cells: s.cells.map(([c, r]) => [c, r]),
      done: false
    }));

    this.grid = R.makeGrid(this.cols, this.rows, this.mask);
    this.sync();
    this.history = [];
    this.cleared = 0;
    this.elapsed = 0;
    this.startedAt = 0;
    this.running = false;
    this.won = false;
    this.hintsUsed = 0;
    this.fireSpawners();
  };

  Game.prototype.sync = function () {
    R.fillGrid(this.grid, this.cols, this.blocks);
  };

  Game.prototype.start = function () {
    if (this.running || this.won) return;
    this.running = true;
    this.startedAt = performance.now() - this.elapsed;
  };

  Game.prototype.pause = function () {
    if (!this.running) return;
    this.elapsed = performance.now() - this.startedAt;
    this.running = false;
  };

  Game.prototype.time = function () {
    return this.running ? performance.now() - this.startedAt : this.elapsed;
  };

  Game.prototype.blockAt = function (c, r) {
    if (c < 0 || r < 0 || c >= this.cols || r >= this.rows) return null;
    const id = this.grid[r * this.cols + c];
    return id < 0 ? null : this.blocks[id];
  };

  Game.prototype.isVoid = function (c, r) {
    if (c < 0 || r < 0 || c >= this.cols || r >= this.rows) return true;
    return this.grid[r * this.cols + c] === R.VOID;
  };

  /* Part of the board's shape. Same as !isVoid at load time, but stays true
     for cells a block happens to be standing on. */
  Game.prototype.isBoard = function (c, r) {
    if (c < 0 || r < 0 || c >= this.cols || r >= this.rows) return false;
    return !this.mask || !!this.mask[r * this.cols + c];
  };

  Game.prototype.remaining = function () {
    let n = 0;
    for (const b of this.blocks) if (!b.removed) n++;
    return n;
  };

  /* A locked block cannot be moved or removed until enough others are gone. */
  Game.prototype.isFrozen = function (block) {
    return (block.lock || 0) > this.cleared;
  };

  Game.prototype.locksLeft = function (block) {
    return Math.max(0, (block.lock || 0) - this.cleared);
  };

  Game.prototype.canAct = function (block) {
    return block && !block.removed && !block.pending && !this.isFrozen(block);
  };

  Game.prototype.probe = function (block, side) {
    return R.exitCheck(this.grid, this.cols, this.rows, this.gates, block, side);
  };

  Game.prototype.exits = function (block) {
    if (!this.canAct(block)) return [];
    return R.exitOptions(this.grid, this.cols, this.rows, this.gates, block);
  };

  /* Why a pull failed, so the UI can say something more useful than "no". */
  Game.prototype.blameFor = function (block, side) {
    if (this.isFrozen(block)) return { reason: 'locked', need: this.locksLeft(block) };
    const p = this.probe(block, side);
    if (p.canExit) return null;
    if (!p.clear) return { reason: 'blocked' };
    const onSide = this.gates.filter(g => g.side === side);
    const sameColor = onSide.filter(g => g.color === block.color);
    if (!sameColor.length) return { reason: 'no-gate' };
    const fitting = sameColor.filter(g => R.gateAccepts(g, block.cells));
    if (!fitting.length) return { reason: 'misaligned', gate: sameColor[0] };
    return { reason: 'blocked' };
  };

  /* ---------------- spawners ---------------- */

  Game.prototype.fireSpawners = function () {
    const fired = [];
    for (const sp of this.spawners) {
      if (sp.done) continue;
      let clear = true;
      for (const [c, r] of sp.cells) {
        if (this.grid[r * this.cols + c] !== R.EMPTY) { clear = false; break; }
      }
      if (!clear) continue;

      sp.done = true;
      for (const id of sp.blockIds) {
        const b = this.blocks[id];
        b.pending = false;
        for (const [c, r] of b.cells) this.grid[r * this.cols + c] = b.id;
      }
      fired.push(sp.id);
      if (this.onSpawn) this.onSpawn(sp.blockIds.map(id => this.blocks[id]), sp);
    }
    return fired;
  };

  Game.prototype.unfireSpawners = function (ids) {
    if (!ids || !ids.length) return;
    for (let i = ids.length - 1; i >= 0; i--) {
      const sp = this.spawners[ids[i]];
      if (!sp || !sp.done) continue;
      for (const id of sp.blockIds) {
        const b = this.blocks[id];
        for (const [c, r] of b.cells) this.grid[r * this.cols + c] = R.EMPTY;
        b.pending = true;
      }
      sp.done = false;
    }
  };

  /* ---------------- moves ---------------- */

  /* Move one cell with no bookkeeping. Callers must already know it is legal;
     undo uses this to walk a drag backwards. */
  Game.prototype.forceStep = function (block, side) {
    const d = R.DIR[side];
    for (const [c, r] of block.cells) this.grid[r * this.cols + c] = R.EMPTY;
    block.cells = block.cells.map(([c, r]) => [c + d.dc, r + d.dr]);
    for (const [c, r] of block.cells) this.grid[r * this.cols + c] = block.id;
  };

  /* One cell in one direction, if that cell is free. A drag is a run of these:
     the block genuinely occupies each cell on the way, which is what lets it
     round corners. No history — the whole drag is committed as one entry. */
  Game.prototype.stepBlock = function (block, side) {
    if (!this.canAct(block)) return false;
    if (R.freeSteps(this.grid, this.cols, this.rows, block.cells, side) < 1) return false;
    this.forceStep(block, side);
    return true;
  };

  /* Close off a drag: one undo entry for the whole path, and only now do
     spawners get a chance to fire — mid-drag would pop a block out under the
     player's finger. */
  Game.prototype.commitPath = function (block, path) {
    if (!path || !path.length) return false;
    const entry = { t: 'path', id: block.id, path: path.slice(), fired: null };
    entry.fired = this.fireSpawners();
    this.history.push(entry);
    return true;
  };

  /* Straight slide of `steps` cells, committed as one entry. Used by the
     reference solution and the hint robot. */
  Game.prototype.moveBlock = function (block, side, steps) {
    if (!this.canAct(block) || steps <= 0) return false;
    const path = [];
    while (path.length < steps && this.stepBlock(block, side)) path.push(side);
    if (path.length < steps) {
      for (let i = path.length - 1; i >= 0; i--) this.forceStep(block, OPPOSITE[side]);
      return false;
    }
    return this.commitPath(block, path);
  };

  /* `path` is the route the block took before leaving, so undo can put it
     back where it started rather than at the gate. `gate` is which exit it
     used, which consumes one of that gate's slots. */
  Game.prototype.removeBlock = function (block, gate, path) {
    if (!this.canAct(block)) return false;
    if (!gate) {
      const opts = this.exits(block);
      if (!opts.length) return false;
      gate = opts[0].gate;
    }
    if (!R.gateOpen(gate)) return false;

    gate.used++;
    block.removed = true;
    for (const [c, r] of block.cells) this.grid[r * this.cols + c] = R.EMPTY;
    this.cleared++;

    const entry = {
      t: 'exit', id: block.id, gateId: gate.id,
      path: path && path.length ? path.slice() : null, fired: null
    };
    entry.fired = this.fireSpawners();
    this.history.push(entry);

    if (this.remaining() === 0) {
      this.won = true;
      this.pause();
    }
    return true;
  };

  Game.prototype.undo = function () {
    if (!this.history.length) return null;
    const h = this.history.pop();
    const b = this.blocks[h.id];

    this.unfireSpawners(h.fired);

    if (h.t === 'exit') {
      b.removed = false;
      this.cleared--;
      const gate = this.gates.find(g => g.id === h.gateId);
      if (gate) gate.used--;
      for (const [c, r] of b.cells) this.grid[r * this.cols + c] = b.id;
      this.won = false;
    }

    const path = h.path;
    if (path) {
      for (let i = path.length - 1; i >= 0; i--) this.forceStep(b, OPPOSITE[path[i]]);
    }
    return b;
  };

  Game.prototype.restart = function () {
    for (const b of this.blocks) {
      b.removed = false;
      b.pending = b.isSpawn;
      b.cells = b.home.map(([c, r]) => [c, r]);
    }
    for (const sp of this.spawners) sp.done = false;
    for (const g of this.gates) g.used = 0;
    this.cleared = 0;
    this.sync();
    this.fireSpawners();
    this.history = [];
    this.elapsed = 0;
    this.startedAt = performance.now();
    this.running = true;
    this.won = false;
  };

  /* Which colour, if any, no longer has enough gate capacity left for its
     remaining blocks. -1 when nothing is provably stranded. */
  Game.prototype.strandedColor = function () {
    return R.capacityStranded(this.gates, this.blocks);
  };

  /* Next useful action, searched against the live board. */
  Game.prototype.hint = function () {
    return global.Generator.suggest(
      this.grid, this.cols, this.rows, this.gates, this.blocks, this.cleared);
  };

  global.Game = Game;
})(window);
