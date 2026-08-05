/* Core board rules, shared by the generator and the live game.

   The board is a flat Int32Array of size cols*rows holding a block id, or -1
   for empty. Sides are 'top' | 'right' | 'bottom' | 'left'.

   The single most useful fact in this file: the condition for *inserting* a
   block from a gate (the corridor between the edge and the block is empty) is
   exactly the condition for that block *exiting* through the same gate. So
   `pathClear` does double duty, and that is what makes the generator's
   guarantee airtight. */
(function (global) {
  'use strict';

  const SIDES = ['top', 'right', 'bottom', 'left'];

  const DIR = {
    top:    { dc: 0,  dr: -1 },
    bottom: { dc: 0,  dr:  1 },
    left:   { dc: -1, dr: 0 },
    right:  { dc: 1,  dr: 0 }
  };

  function isHorizontalGate(side) { return side === 'top' || side === 'bottom'; }

  /* Grid cell values: >=0 a block id, EMPTY, or VOID for a cell that is not
     part of the board at all (boards are not always rectangles). VOID reads
     as "occupied" to every check below, so a hole blocks movement and blocks
     corridors exactly like a wall — which is what makes non-rectangular
     boards work without touching the rest of the rules. */
  const EMPTY = -1;
  const VOID = -2;

  function makeGrid(cols, rows, mask) {
    const g = new Int32Array(cols * rows);
    if (mask) {
      for (let i = 0; i < g.length; i++) g[i] = mask[i] ? EMPTY : VOID;
    } else {
      g.fill(EMPTY);
    }
    return g;
  }

  function fillGrid(grid, cols, blocks) {
    for (let i = 0; i < grid.length; i++) if (grid[i] !== VOID) grid[i] = EMPTY;
    for (const b of blocks) {
      if (b.removed || b.pending) continue;
      for (const [c, r] of b.cells) grid[r * cols + c] = b.id;
    }
    return grid;
  }

  function playable(mask, cols, c, r) {
    return !mask || !!mask[r * cols + c];
  }

  /* Absolute cells for a shape placed at (offC, offR). */
  function placeCells(shape, offC, offR) {
    return shape.cells.map(([c, r]) => [c + offC, r + offR]);
  }

  /* Extreme cell of the block in each lane, facing `side`.
     Returns a Map lane -> row/col of the cell nearest that edge. */
  function frontier(cells, side) {
    const m = new Map();
    if (isHorizontalGate(side)) {
      for (const [c, r] of cells) {
        const cur = m.get(c);
        if (cur === undefined) m.set(c, r);
        else m.set(c, side === 'top' ? Math.min(cur, r) : Math.max(cur, r));
      }
    } else {
      for (const [c, r] of cells) {
        const cur = m.get(r);
        if (cur === undefined) m.set(r, c);
        else m.set(r, side === 'left' ? Math.min(cur, c) : Math.max(cur, c));
      }
    }
    return m;
  }

  function inBounds(cells, cols, rows) {
    for (const [c, r] of cells) {
      if (c < 0 || r < 0 || c >= cols || r >= rows) return false;
    }
    return true;
  }

  function cellsFree(grid, cols, rows, cells) {
    for (const [c, r] of cells) {
      if (c < 0 || r < 0 || c >= cols || r >= rows) return false;
      if (grid[r * cols + c] !== -1) return false;
    }
    return true;
  }

  /* Is every cell between the block and `side` empty? The block's own cells
     are never inside that corridor, so it is safe to pass a grid that still
     contains the block. */
  function pathClear(grid, cols, rows, cells, side) {
    const front = frontier(cells, side);
    if (side === 'top') {
      for (const [c, top] of front) for (let r = 0; r < top; r++) if (grid[r * cols + c] !== -1) return false;
    } else if (side === 'bottom') {
      for (const [c, bot] of front) for (let r = bot + 1; r < rows; r++) if (grid[r * cols + c] !== -1) return false;
    } else if (side === 'left') {
      for (const [r, lef] of front) for (let c = 0; c < lef; c++) if (grid[r * cols + c] !== -1) return false;
    } else {
      for (const [r, rig] of front) for (let c = rig + 1; c < cols; c++) if (grid[r * cols + c] !== -1) return false;
    }
    return true;
  }

  /* How many whole cells the block can slide toward `side` before something
     stops it (used for the drag feel, not for legality). */
  function freeSteps(grid, cols, rows, cells, side) {
    const front = frontier(cells, side);
    let best = Infinity;
    if (side === 'top') {
      for (const [c, top] of front) { let n = 0; for (let r = top - 1; r >= 0 && grid[r * cols + c] === -1; r--) n++; best = Math.min(best, n); }
    } else if (side === 'bottom') {
      for (const [c, bot] of front) { let n = 0; for (let r = bot + 1; r < rows && grid[r * cols + c] === -1; r++) n++; best = Math.min(best, n); }
    } else if (side === 'left') {
      for (const [r, lef] of front) { let n = 0; for (let c = lef - 1; c >= 0 && grid[r * cols + c] === -1; c--) n++; best = Math.min(best, n); }
    } else {
      for (const [r, rig] of front) { let n = 0; for (let c = rig + 1; c < cols && grid[r * cols + c] === -1; c++) n++; best = Math.min(best, n); }
    }
    return best === Infinity ? 0 : best;
  }

  /* The block's extent along a gate's axis: columns for top/bottom gates,
     rows for left/right ones. */
  function extent(cells, side) {
    let lo = Infinity, hi = -Infinity;
    const horiz = isHorizontalGate(side);
    for (const [c, r] of cells) {
      const v = horiz ? c : r;
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    return [lo, hi];
  }

  function gateAccepts(gate, cells) {
    const [lo, hi] = extent(cells, gate.side);
    return lo >= gate.start && hi <= gate.start + gate.len - 1;
  }

  function gateOpen(g) {
    return g.cap === undefined || g.used < g.cap;
  }

  /* Every gate on `side` that this block could legally leave through,
     ignoring whether the corridor happens to be clear. A gate that has taken
     its fill is closed and counts for nothing. */
  function matchingGates(gates, block, side) {
    const out = [];
    for (const g of gates) {
      if (g.side !== side) continue;
      if (g.color !== block.color) continue;
      if (!gateOpen(g)) continue;
      if (!gateAccepts(g, block.cells)) continue;
      out.push(g);
    }
    return out;
  }

  /* Cheap necessary condition for the board still being finishable: every
     colour needs at least as much gate capacity left as it has blocks left.
     Not sufficient — corridors can still be hopeless — but it catches the
     mistake that capacity actually introduces, and catches it immediately. */
  function capacityStranded(gates, blocks) {
    const need = new Map();
    for (const b of blocks) {
      if (b.removed) continue;
      need.set(b.color, (need.get(b.color) || 0) + 1);
    }
    const have = new Map();
    for (const g of gates) {
      if (!gateOpen(g)) continue;
      const room = g.cap === undefined ? Infinity : g.cap - g.used;
      have.set(g.color, (have.get(g.color) || 0) + room);
    }
    for (const [color, n] of need) {
      if ((have.get(color) || 0) < n) return color;
    }
    return -1;
  }

  /* Full legality test for one block leaving toward one side. */
  function exitCheck(grid, cols, rows, gates, block, side) {
    const clear = pathClear(grid, cols, rows, block.cells, side);
    const gs = matchingGates(gates, block, side);
    return {
      side,
      clear,
      gate: gs.length ? gs[0] : null,
      canExit: clear && gs.length > 0,
      steps: freeSteps(grid, cols, rows, block.cells, side)
    };
  }

  /* Any side this block can leave through right now. */
  function exitOptions(grid, cols, rows, gates, block) {
    const out = [];
    for (const side of SIDES) {
      const e = exitCheck(grid, cols, rows, gates, block, side);
      if (e.canExit) out.push(e);
    }
    return out;
  }

  global.Rules = {
    EMPTY, VOID, SIDES, DIR, isHorizontalGate, makeGrid, fillGrid, placeCells,
    frontier, inBounds, cellsFree, pathClear, freeSteps, extent, playable,
    gateAccepts, matchingGates, exitCheck, exitOptions,
    gateOpen, capacityStranded
  };
})(window);
