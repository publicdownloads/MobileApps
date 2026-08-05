/* Procedural level generation with a solvability guarantee.
 *
 * ── How a level is built ──────────────────────────────────────────────────
 * Backwards, as a list of reverse operations on an initially empty board:
 *
 *   in       slide a block IN from a gate, only into a position whose
 *            corridor back to that gate is completely empty
 *   mv       slide a block already on the board, through cells empty now
 *   unspawn  take a block OFF the board entirely; going forwards this is the
 *            moment a spawner area fires and that block appears
 *
 * ── Why the result is beatable ────────────────────────────────────────────
 * Let the ops be o1..oN and B(k) the board after ok. Every op is invertible:
 * an insert inverts to that block exiting through the same gate, a slide to
 * the same slide reversed, an unspawn to the spawner firing. Play the
 * inverses in reverse order and the board before ok⁻¹ is exactly B(k), so the
 * cells ok needed free are free again and ok⁻¹ is legal. Induction takes it
 * to the empty board.
 *
 * That argument covers geometry. Locks and spawners add rules the argument
 * does NOT cover, so it is not what the code trusts: `simulate()` replays the
 * whole reference solution against the real rules — masks, locks, spawn
 * triggers and all — and any level whose replay is not perfect is thrown away
 * and regenerated. Construction proposes, simulation disposes.
 *
 * ── The three extras ──────────────────────────────────────────────────────
 * masks     Board shapes other than a filled rectangle. A masked-out cell is
 *           VOID, which every rule already treats as a wall.
 * locks     A block frozen until N others have been cleared. Assigned only
 *           values that the reference solution already satisfies: N is capped
 *           at how many blocks it had itself cleared before first touching
 *           that block.
 * spawners  A patch of cells that produces one block, once, the moment all of
 *           its cells are uncovered. Built by cutting a block out of the
 *           board partway through the reverse build: everything constructed
 *           afterwards is earlier in play, and gets a chance to cover the
 *           patch so the spawner does not fire immediately.
 *
 * ── One honest caveat ─────────────────────────────────────────────────────
 * With sliding, a player can still wedge a board into a state that is no
 * longer solvable. The level always is from its starting position; undo and
 * restart cover the rest. */
(function (global) {
  'use strict';

  const { makeRNG, seedForLevel } = global.RNG;
  const R = global.Rules;

  const OPP = { top: 'bottom', bottom: 'top', left: 'right', right: 'left' };

  /* ---------------------------------------------------------------- */
  /* Difficulty curve                                                  */
  /* ---------------------------------------------------------------- */

  const MASK_STYLES = ['cutCorners', 'diamond', 'cross', 'notches', 'holes', 'stagger', 'ring', 'bite'];

  /* A level's "personality": rolled once from the level number alone, so it
     stays put across generation retries while making neighbouring levels feel
     properly different from each other rather than variations on one board. */
  function personalityFor(level) {
    const rng = makeRNG(seedForLevel(level, 7654321));
    return {
      sizeBias: -0.32 + rng.next() * 1.15,     // dominoes vs chunky pieces
      depthPower: 1.5 + rng.next() * 2.8,      // shallow stacks vs deep burial
      fillJitter: -0.05 + rng.next() * 0.1,
      colsJitter: rng.int(3) - 1,
      rowsJitter: rng.int(3) - 1,
      gateJitter: rng.int(3) - 1,
      burstJitter: rng.int(3) - 1,
      staticJitter: rng.int(3) - 1,
      doubleShare: rng.next() * 0.3,           // share of colours with a 2nd gate
      longGates: rng.chance(0.45),
      maskCombo: rng.chance(0.38)
    };
  }

  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }

  function difficultyFor(level) {
    const n = Math.max(1, level | 0);
    const p = personalityFor(n);

    const cols = clamp(Math.min(8, 4 + Math.floor((n - 1) / 4)) + p.colsJitter, 4, 8);
    const baseRows = Math.min(10, cols + (n >= 5 ? 1 : 0) + (n >= 18 ? 1 : 0));
    const rows = clamp(baseRows + p.rowsJitter, 4, 10);

    /* Colour count carries the ramp once the board stops growing. More
       colours also means fewer blocks of each, which is what stops one colour
       congealing into a single blob you can clear in one run. */
    const colors = clamp(2 + Math.floor(n / 4), 2, 8);

    /* Not two gates per colour any more. Some colours get a second exit and
       some get exactly one, which makes the ones with a single gate genuinely
       tight while keeping a real choice on the others. */
    const doubled = clamp(Math.round(colors * p.doubleShare) + p.gateJitter, 0, colors);
    const gateCount = clamp(colors + doubled, colors, 11);

    /* Spare room in each gate beyond what the reference solution needs. Zero
       means the split between same-coloured gates has to be exactly right. */
    const capSlack = n < 6 ? 3 : n < 12 ? 2 : 1;

    const maxGateLen = 2;
    const tier = n >= 12 ? 3 : n >= 6 ? 2 : n >= 3 ? 1 : 0;
    /* Not as dense as it could be, deliberately. Past about 0.9 nothing on the
       board can be nudged at all, which stops the de-alignment pass below from
       working and leaves a pile of blocks sitting lined up with their gates —
       the exact thing that made levels open with five free moves. */
    const fill = clamp(Math.min(0.88, 0.62 + n * 0.02) + p.fillJitter, 0.45, 0.88);

    /* Extra cells punched out of the board, scattered rather than following
       one of the mask styles. Deliberately rare — they are terrain, not a
       mechanic, and a board full of them just reads as noise. */
    const holeRatio = n >= 4 ? Math.min(0.07, 0.012 + n * 0.002) : 0;

    /* Levels 1-2 are insert-only, so they read as a gentle "spot the one that
       can leave" tutorial. After that, sliding becomes the point. */
    const scrambleChance = n <= 2 ? 0 : Math.min(0.6, 0.2 + n * 0.03);
    const scrambleRatio = n <= 2 ? 0 : Math.min(3, 0.5 + n * 0.12);

    /* Shuffle the board a few times after every single placement, not just at
       the end. Blocks drift well away from the lane they came in through, so
       the finished board reads as arranged rather than as stacked columns
       hanging off each gate. */
    const scrambleBurst = n <= 2 ? 0 : clamp(2 + Math.floor(n / 3) + p.burstJitter, 2, 12);

    return {
      level: n, cols, rows, colors, gateCount, maxGateLen, tier, fill,
      scrambleChance, scrambleRatio, scrambleBurst, holeRatio, capSlack,
      /* Most cells of its own colour a new block may sit against. */
      clusterLimit: n >= 6 ? 1 : 2,
      /* How hard to shove blocks away from their own gate. This is the main
         lever on how long a level takes. */
      scatterRounds: n <= 2 ? 0 : Math.min(6, 1 + Math.floor(n / 6)),
      sizeBias: p.sizeBias,
      depthPower: p.depthPower,
      longGates: p.longGates,
      maskCombo: p.maskCombo,
      holeJitter: p.staticJitter,
      requireSliding: n >= 6,
      shaped: n >= 4,                                    // allow non-rectangles
      lockRatio: n >= 6 ? Math.min(0.3, 0.06 + n * 0.005) : 0,
      spawnerCount: n >= 12 ? (n >= 26 ? 2 : 1) : 0,
      spawnerMaxBlocks: n >= 35 ? 5 : n >= 20 ? 4 : 2
    };
  }

  /* ---------------------------------------------------------------- */
  /* Board shape                                                       */
  /* ---------------------------------------------------------------- */

  function connectedCount(mask, cols, rows) {
    let start = -1;
    for (let i = 0; i < mask.length; i++) if (mask[i]) { start = i; break; }
    if (start < 0) return 0;
    const seen = new Uint8Array(mask.length);
    const stack = [start];
    seen[start] = 1;
    let n = 0;
    while (stack.length) {
      const i = stack.pop();
      n++;
      const c = i % cols, r = (i / cols) | 0;
      const push = (cc, rr) => {
        if (cc < 0 || rr < 0 || cc >= cols || rr >= rows) return;
        const j = rr * cols + cc;
        if (mask[j] && !seen[j]) { seen[j] = 1; stack.push(j); }
      };
      push(c - 1, r); push(c + 1, r); push(c, r - 1); push(c, r + 1);
    }
    return n;
  }

  function carve(rng, m, cols, rows, style) {
    const off = (c, r) => { if (c >= 0 && r >= 0 && c < cols && r < rows) m[r * cols + c] = 0; };

    if (style === 'cutCorners') {
      const k = 1 + rng.int(2);
      for (let i = 0; i < k; i++) {
        for (let j = 0; j + i < k; j++) {
          off(i, j); off(cols - 1 - i, j);
          off(i, rows - 1 - j); off(cols - 1 - i, rows - 1 - j);
        }
      }
    } else if (style === 'diamond') {
      const cx = (cols - 1) / 2, cy = (rows - 1) / 2;
      const rad = (cx + cy) * (0.72 + rng.next() * 0.14);
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          if (Math.abs(c - cx) + Math.abs(r - cy) > rad) off(c, r);
        }
      }
    } else if (style === 'cross') {
      const cw = 1 + rng.int(Math.max(1, Math.floor((cols - 1) / 2)));
      const ch = 1 + rng.int(Math.max(1, Math.floor((rows - 1) / 2)));
      for (let r = 0; r < ch; r++) {
        for (let c = 0; c < cw; c++) {
          off(c, r); off(cols - 1 - c, r);
          off(c, rows - 1 - r); off(cols - 1 - c, rows - 1 - r);
        }
      }
    } else if (style === 'notches') {
      const k = 1 + rng.int(3);
      for (let i = 0; i < k; i++) {
        const side = rng.int(4);
        if (side === 0) off(rng.int(cols), 0);
        else if (side === 1) off(rng.int(cols), rows - 1);
        else if (side === 2) off(0, rng.int(rows));
        else off(cols - 1, rng.int(rows));
      }
    } else if (style === 'holes') {
      const k = 1 + rng.int(3);
      for (let i = 0; i < k; i++) off(1 + rng.int(cols - 2), 1 + rng.int(rows - 2));
    } else if (style === 'stagger') {
      const k = 1 + rng.int(2);
      for (let i = 0; i < k; i++) {
        off(i, i); off(cols - 1 - i, rows - 1 - i);
        if (rng.chance(0.5)) { off(cols - 1 - i, i); off(i, rows - 1 - i); }
      }
    } else if (style === 'ring') {
      // hollow out a patch somewhere in the middle
      const w = 1 + rng.int(Math.max(1, cols - 3));
      const h = 1 + rng.int(Math.max(1, rows - 3));
      const c0 = 1 + rng.int(Math.max(1, cols - w - 1));
      const r0 = 1 + rng.int(Math.max(1, rows - h - 1));
      for (let r = r0; r < r0 + h; r++) for (let c = c0; c < c0 + w; c++) off(c, r);
    } else if (style === 'bite') {
      // a rectangular chunk taken out of one edge
      const side = rng.int(4);
      const w = 1 + rng.int(Math.max(1, Math.floor(cols / 2)));
      const h = 1 + rng.int(Math.max(1, Math.floor(rows / 2)));
      const c0 = rng.int(Math.max(1, cols - w + 1));
      const r0 = rng.int(Math.max(1, rows - h + 1));
      for (let i = 0; i < w; i++) {
        for (let j = 0; j < h; j++) {
          if (side === 0) off(c0 + i, j);
          else if (side === 1) off(c0 + i, rows - 1 - j);
          else if (side === 2) off(i, r0 + j);
          else off(cols - 1 - i, r0 + j);
        }
      }
    }
  }

  function buildMask(rng, cols, rows, styles) {
    const m = new Uint8Array(cols * rows);
    m.fill(1);
    for (const s of styles) carve(rng, m, cols, rows, s);

    let live = 0;
    for (let i = 0; i < m.length; i++) if (m[i]) live++;
    if (live < cols * rows * 0.5) return null;
    if (connectedCount(m, cols, rows) !== live) return null;   // no islands
    return m;
  }

  function pickMask(rng, d) {
    if (!d.shaped || rng.chance(0.06)) return null;            // plain rectangle, now rare
    for (let i = 0; i < 16; i++) {
      const styles = [rng.pick(MASK_STYLES)];
      // stacking carves gives far odder silhouettes than any single one
      if (rng.chance(0.75)) styles.push(rng.pick(MASK_STYLES));
      if (d.maskCombo && rng.chance(0.45)) styles.push(rng.pick(MASK_STYLES));
      const m = buildMask(rng, d.cols, d.rows, styles);
      if (m) return m;
    }
    return null;
  }

  /* ---------------------------------------------------------------- */
  /* Scattered holes                                                   */
  /* ---------------------------------------------------------------- */

  /* Individual cells punched out of the board, picked before a single block
     goes down. They end up in the mask like any other part of the board's
     shape, so every rule treats them as wall and nothing is ever inserted
     through one — they cannot affect solvability. Unlike the mask styles
     these are scattered rather than structural, which breaks up boards that
     would otherwise be neat rectangles. */
  function placeHoles(rng, d, mask, gates, count) {
    if (count <= 0) return [];

    const banned = new Set();
    for (const g of gates) {
      for (let i = 0; i < g.len; i++) {
        const c = R.isHorizontalGate(g.side) ? g.start + i : (g.side === 'left' ? 0 : d.cols - 1);
        const r = R.isHorizontalGate(g.side) ? (g.side === 'top' ? 0 : d.rows - 1) : g.start + i;
        banned.add(c + ',' + r);            // never wall off a gate's own lane
      }
    }

    const free = [];
    for (let r = 0; r < d.rows; r++) {
      for (let c = 0; c < d.cols; c++) {
        if (mask && !mask[r * d.cols + c]) continue;
        if (banned.has(c + ',' + r)) continue;
        free.push([c, r]);
      }
    }
    rng.shuffle(free);

    const taken = new Set();
    const out = [];
    for (const [c, r] of free) {
      if (out.length >= count) break;
      if (taken.has(c + ',' + r)) continue;
      taken.add(c + ',' + r);
      out.push([c, r]);

      // occasionally pair them up into a short gap
      if (out.length < count && rng.chance(0.5)) {
        const dir = R.DIR[R.SIDES[rng.int(4)]];
        const c2 = c + dir.dc, r2 = r + dir.dr;
        const k2 = c2 + ',' + r2;
        if (c2 >= 0 && r2 >= 0 && c2 < d.cols && r2 < d.rows &&
            !taken.has(k2) && !banned.has(k2) &&
            (!mask || mask[r2 * d.cols + c2])) {
          taken.add(k2);
          out.push([c2, r2]);
        }
      }
    }
    return out;
  }

  function combinedMask(d, mask, holes) {
    if (!holes.length && !mask) return null;
    const m = new Uint8Array(d.cols * d.rows);
    for (let i = 0; i < m.length; i++) m[i] = mask ? mask[i] : 1;
    for (const [c, r] of holes) m[r * d.cols + c] = 0;
    return m;
  }

  /* Punch the holes in, but back off if they would strand part of the board
     or eat too much of it — scattered cells bypass buildMask's own guards. */
  function maskWithHoles(rng, d, mask, gates, want) {
    for (let count = want; count > 0; count--) {
      const holes = placeHoles(rng, d, mask, gates, count);
      if (!holes.length) continue;
      const m = combinedMask(d, mask, holes);
      let live = 0;
      for (let i = 0; i < m.length; i++) if (m[i]) live++;
      if (live < d.cols * d.rows * 0.46) continue;
      if (connectedCount(m, d.cols, d.rows) !== live) continue;
      return { mask: m, holes };
    }
    return { mask: mask, holes: [] };
  }

  /* ---------------------------------------------------------------- */
  /* Gates                                                             */
  /* ---------------------------------------------------------------- */

  /* A gate is only usable if the whole lane just inside it is real board:
     a VOID cell there would make the corridor permanently blocked. */
  function gateLaneOpen(mask, cols, rows, side, start, len) {
    if (!mask) return true;
    for (let i = 0; i < len; i++) {
      const c = R.isHorizontalGate(side) ? start + i : (side === 'left' ? 0 : cols - 1);
      const r = R.isHorizontalGate(side) ? (side === 'top' ? 0 : rows - 1) : start + i;
      if (!mask[r * cols + c]) return false;
    }
    return true;
  }

  function placeGates(rng, d, mask) {
    const sides = rng.shuffle(R.SIDES.slice());
    const used = { top: [], right: [], bottom: [], left: [] };
    const gates = [];

    let i = 0, guard = 0;
    while (gates.length < d.gateCount && guard++ < 400) {
      const side = sides[i++ % 4];
      const axis = R.isHorizontalGate(side) ? d.cols : d.rows;
      let len = rng.chance(0.92) ? 1 : 2;
      len = Math.max(1, Math.min(len, d.maxGateLen, axis));

      const start = rng.int(axis - len + 1);
      const clash = used[side].some(g => start < g.start + g.len && g.start < start + len);
      if (clash) continue;
      if (!gateLaneOpen(mask, d.cols, d.rows, side, start, len)) continue;

      used[side].push({ start, len });
      gates.push({ id: gates.length, side, start, len, color: 0 });
    }

    /* Every colour gets one gate, then the spare gates are handed out to a
       random subset — so some colours have a choice of exit and some do not. */
    const order = rng.shuffle(gates.map(g => g.id));
    const spares = rng.shuffle(Array.from({ length: d.colors }, (_, i) => i));
    order.forEach((gid, idx) => {
      gates[gid].color = idx < d.colors ? idx : spares[(idx - d.colors) % d.colors];
    });

    return gates;
  }

  /* ---------------------------------------------------------------- */
  /* Reverse operations                                                */
  /* ---------------------------------------------------------------- */

  function positionAt(side, lateral, depth, cols, rows, w, h) {
    switch (side) {
      case 'top':    return [lateral, depth];
      case 'bottom': return [lateral, rows - h - depth];
      case 'left':   return [depth, lateral];
      default:       return [cols - w - depth, lateral];
    }
  }

  /* Legal insertion depths, shallowest first. Contiguous from 0: once the
     shape collides, pushing further only moves the obstruction into its
     corridor instead. */
  function validDepths(grid, cols, rows, shape, gate, lateral) {
    const horiz = R.isHorizontalGate(gate.side);
    const maxDepth = horiz ? rows - shape.h : cols - shape.w;
    const out = [];
    for (let dep = 0; dep <= maxDepth; dep++) {
      const [oc, or_] = positionAt(gate.side, lateral, dep, cols, rows, shape.w, shape.h);
      const cells = R.placeCells(shape, oc, or_);
      if (!R.cellsFree(grid, cols, rows, cells)) break;
      if (!R.pathClear(grid, cols, rows, cells, gate.side)) break;
      out.push(cells);
    }
    return out;
  }

  function addBlock(grid, cols, blocks, ops, cells, gate) {
    const block = {
      id: blocks.length,
      color: gate.color,
      cells,
      gateId: gate.id,
      lock: 0,
      spawned: false,
      removed: false
    };
    for (const [c, r] of cells) grid[r * cols + c] = block.id;
    blocks.push(block);
    ops.push({ t: 'in', id: block.id, gateId: gate.id });
    return block;
  }

  /* How many cells of the same colour this placement would touch. Used to keep
     one colour from congealing into a big blob. */
  function sameColorTouching(grid, cols, rows, blocks, cells, color) {
    const own = new Set(cells.map(([c, r]) => c + ',' + r));
    let n = 0;
    for (const [c, r] of cells) {
      for (const side of R.SIDES) {
        const d = R.DIR[side];
        const nc = c + d.dc, nr = r + d.dr;
        if (nc < 0 || nr < 0 || nc >= cols || nr >= rows) continue;
        if (own.has(nc + ',' + nr)) continue;
        const id = grid[nr * cols + nc];
        if (id >= 0 && blocks[id] && blocks[id].color === color) n++;
      }
    }
    return n;
  }

  function tryInsert(rng, d, grid, gates, queue, blocks, ops, lastColor) {
    const { cols, rows } = d;
    if (!queue.length) for (const g of rng.shuffle(gates.slice())) queue.push(g);

    /* Take a gate of a different colour from the one just placed. Drawing
       gates purely at random produced runs of the same colour, and a run of
       same-coloured inserts lands them next to each other — that is where the
       clumps of six identical blocks came from. */
    let pick = queue.length - 1;
    if (lastColor !== undefined) {
      for (let i = queue.length - 1; i >= 0; i--) {
        if (queue[i].color !== lastColor) { pick = i; break; }
      }
    }
    const gate = queue.splice(pick, 1)[0];
    const horiz = R.isHorizontalGate(gate.side);

    const shape = global.Shapes.pickShape(rng, d.tier, gate.len, horiz, cols, rows, d.sizeBias);
    if (!shape) return 0;

    const cross = horiz ? shape.w : shape.h;
    const laterals = [];
    for (let l = gate.start; l <= gate.start + gate.len - cross; l++) laterals.push(l);
    rng.shuffle(laterals);

    /* Two sweeps: first refusing placements that would sit against too much of
       their own colour, then without that restriction so a tight board can
       still be filled. */
    for (let sweep = 0; sweep < 2; sweep++) {
      for (const lateral of laterals) {
        const options = validDepths(grid, cols, rows, shape, gate, lateral);
        if (!options.length) continue;

        /* Bias toward the deepest legal spot: deep blocks get buried by later
           ops, and being buried is what forces an order. How hard we lean on
           that is part of the level's personality. */
        const order = [];
        for (let i = 0; i < options.length; i++) order.push(i);
        const idx = rng.chance(0.88)
          ? rng.biasedIndex(options.length, d.depthPower || 3.2)
          : rng.int(options.length);
        // try the preferred index first, then the rest
        order.splice(order.indexOf(idx), 1);
        order.unshift(idx);

        for (const oi of order) {
          const cells = options[oi];
          if (sweep === 0 &&
              sameColorTouching(grid, cols, rows, blocks, cells, gate.color) > d.clusterLimit) {
            continue;
          }
          addBlock(grid, cols, blocks, ops, cells, gate);
          return cells.length;
        }
      }
    }
    return 0;
  }

  /* Insert something that lands on at least one of `target`, so a spawner
     patch starts out covered instead of firing on move one. */
  function tryInsertCovering(rng, d, grid, gates, blocks, ops, target) {
    const { cols, rows } = d;
    const want = new Set(target.map(([c, r]) => c + ',' + r));
    for (const gate of rng.shuffle(gates.slice())) {
      const horiz = R.isHorizontalGate(gate.side);
      for (let attempt = 0; attempt < 4; attempt++) {
        const shape = global.Shapes.pickShape(rng, d.tier, gate.len, horiz, cols, rows, d.sizeBias);
        if (!shape) continue;
        const cross = horiz ? shape.w : shape.h;
        for (let l = gate.start; l <= gate.start + gate.len - cross; l++) {
          for (const cells of validDepths(grid, cols, rows, shape, gate, l)) {
            if (cells.some(([c, r]) => want.has(c + ',' + r))) {
              addBlock(grid, cols, blocks, ops, cells, gate);
              return cells.length;
            }
          }
        }
      }
    }
    return 0;
  }

  function tryScramble(rng, d, grid, blocks, ops) {
    const { cols, rows } = d;
    const live = blocks.filter(b => !b.spawned);
    if (!live.length) return false;

    for (let tries = 0; tries < 18; tries++) {
      /* Lean towards blocks placed early on. Those are the ones that would
         otherwise sit exactly where they were pushed in, so shoving them
         about once later pieces exist is what actually makes the finished
         board look arranged rather than dealt out gate by gate. */
      const b = rng.chance(0.6)
        ? live[rng.int(Math.max(1, Math.ceil(live.length * 0.6)))]
        : live[rng.int(live.length)];

      const side = R.SIDES[rng.int(4)];
      const max = R.freeSteps(grid, cols, rows, b.cells, side);
      if (max <= 0) continue;

      const steps = rng.chance(0.7) ? 1 + rng.int(Math.min(2, max)) : 1 + rng.int(max);
      const dd = R.DIR[side];

      const was = sameColorTouching(grid, cols, rows, blocks, b.cells, b.color);

      for (const [c, r] of b.cells) grid[r * cols + c] = -1;
      const oldCells = b.cells;
      b.cells = b.cells.map(([c, r]) => [c + dd.dc * steps, r + dd.dr * steps]);
      for (const [c, r] of b.cells) grid[r * cols + c] = b.id;

      /* Refuse shuffles that pile a colour up. The scramble is what was
         re-forming the blobs that insertion had carefully avoided. */
      const now = sameColorTouching(grid, cols, rows, blocks, b.cells, b.color);
      if (now > d.clusterLimit && now > was) {
        for (const [c, r] of b.cells) grid[r * cols + c] = -1;
        b.cells = oldCells;
        for (const [c, r] of b.cells) grid[r * cols + c] = b.id;
        continue;
      }

      ops.push({ t: 'mv', id: b.id, side, steps });
      return true;
    }
    return false;
  }

  function touches(block, group) {
    for (const [c, r] of block.cells) {
      for (const side of R.SIDES) {
        const d = R.DIR[side];
        const nc = c + d.dc, nr = r + d.dr;
        for (const g of group) {
          for (const [gc, gr] of g.cells) if (gc === nc && gr === nr) return true;
        }
      }
    }
    return false;
  }

  /* Cut a cluster of neighbouring blocks out of the board and remember the
     patch they stood on. Forwards, that patch is a spawner: the moment the
     whole area is uncovered, every one of those blocks pops back up at once.
     Everything built after this point is earlier in play, so it still gets a
     chance to cover the patch and stop it firing on move one. */
  function makeSpawner(rng, d, grid, blocks, ops, spawners, maxBlocks) {
    const pool = blocks.filter(b => !b.spawned);
    if (!pool.length) return null;

    const group = [pool[rng.int(pool.length)]];
    const inGroup = new Set([group[0].id]);
    const want = 1 + rng.int(Math.max(1, maxBlocks));

    while (group.length < want) {
      const adj = pool.filter(b => !inGroup.has(b.id) && touches(b, group));
      if (!adj.length) break;
      const pick = adj[rng.int(adj.length)];
      let size = 0;
      for (const g of group) size += g.cells.length;
      if (size + pick.cells.length > 10) break;      // keep patches sane
      group.push(pick);
      inGroup.add(pick.id);
    }

    const cells = [];
    for (const b of group) {
      for (const [c, r] of b.cells) {
        grid[r * d.cols + c] = -1;
        cells.push([c, r]);
      }
      b.spawned = true;
    }

    ops.push({ t: 'unspawn', ids: group.map(b => b.id) });
    const sp = {
      id: spawners.length,
      blockIds: group.map(b => b.id),
      cells,
      color: group[0].color
    };
    spawners.push(sp);
    return sp;
  }

  /* How much work this block still needs before it could leave: how far its
     cross-section sits outside the nearest gate of its own colour, plus how
     deep into the board it is. Taken over the easiest gate, since the player
     will use that one. */
  function gateCost(d, gates, b) {
    let best = Infinity;
    for (const g of gates) {
      if (g.color !== b.color) continue;
      const [lo, hi] = R.extent(b.cells, g.side);
      const gap = Math.max(0, g.start - lo) + Math.max(0, hi - (g.start + g.len - 1));

      let depth = 0;
      if (g.side === 'top') depth = Math.min.apply(null, b.cells.map(c => c[1]));
      else if (g.side === 'bottom') depth = d.rows - 1 - Math.max.apply(null, b.cells.map(c => c[1]));
      else if (g.side === 'left') depth = Math.min.apply(null, b.cells.map(c => c[0]));
      else depth = d.cols - 1 - Math.max.apply(null, b.cells.map(c => c[0]));

      best = Math.min(best, gap * 2 + depth);
    }
    return best === Infinity ? 0 : best;
  }

  /* Push every block as far from its own gate as it will go.
   *
   * This is the pass that actually lengthens a level. Everything else only
   * decided WHICH block can leave next; this decides how much work freeing one
   * costs. A block sitting two columns off its gate needs two slides before it
   * can even be considered, and while it is out of line nothing else may be
   * available either — which is exactly the forced-slide turn the difficulty
   * floor depends on. Each shove is an ordinary reverse slide, so it costs
   * nothing in correctness. */
  function scatter(rng, d, grid, gates, blocks, ops, rounds) {
    const { cols, rows } = d;

    for (let round = 0; round < rounds; round++) {
      let movedAny = false;

      for (const b of rng.shuffle(blocks.filter(x => !x.spawned))) {
        const before = gateCost(d, gates, b);
        let bestSide = null, bestSteps = 0, bestScore = before;

        for (const side of R.SIDES) {
          const max = R.freeSteps(grid, cols, rows, b.cells, side);
          for (let s = 1; s <= max; s++) {
            const undo = applyMove(grid, cols, b, side, s);
            const score = gateCost(d, gates, b);
            const crowds = sameColorTouching(grid, cols, rows, blocks, b.cells, b.color);
            undo();
            if (score > bestScore && crowds <= d.clusterLimit) {
              bestScore = score;
              bestSide = side;
              bestSteps = s;
            }
          }
        }

        if (bestSide) {
          applyMove(grid, cols, b, bestSide, bestSteps);
          ops.push({ t: 'mv', id: b.id, side: bestSide, steps: bestSteps });
          movedAny = true;
        }
      }

      if (!movedAny) return;
    }
  }

  /* Break up patches where one colour has congealed into a blob. Separating
     colours at insertion time is not enough on its own — the scramble that
     follows happily shoves same-coloured pieces back together, which is where
     the clumps of six identical blocks came from. */
  function decluster(rng, d, grid, blocks, ops, limit, rounds) {
    const { cols, rows } = d;

    for (let round = 0; round < rounds; round++) {
      const crowded = blocks.filter(b => !b.spawned &&
        sameColorTouching(grid, cols, rows, blocks, b.cells, b.color) > limit);
      if (!crowded.length) return;

      let movedAny = false;
      for (const b of crowded) {
        const before = sameColorTouching(grid, cols, rows, blocks, b.cells, b.color);
        if (before <= limit) continue;
        let done = false;
        for (const side of rng.shuffle(R.SIDES.slice())) {
          const max = R.freeSteps(grid, cols, rows, b.cells, side);
          for (let s = max; s >= 1 && !done; s--) {
            const undo = applyMove(grid, cols, b, side, s);
            if (sameColorTouching(grid, cols, rows, blocks, b.cells, b.color) < before) {
              ops.push({ t: 'mv', id: b.id, side, steps: s });
              done = true;
              movedAny = true;
            } else {
              undo();
            }
          }
          if (done) break;
        }
      }
      if (!movedAny) return;
    }
  }

  /* Push blocks out of alignment with their own gate until (nearly) nothing
     can leave from the starting position. Returns how many can still go.
     Each round re-checks from scratch, because moving one block aside can
     easily open a lane for another. */
  function dealign(rng, d, grid, gates, blocks, ops, rounds) {
    const { cols, rows } = d;

    for (let round = 0; round < rounds; round++) {
      const free = blocks.filter(b =>
        !b.spawned && R.exitOptions(grid, cols, rows, gates, b).length);
      if (!free.length) return 0;

      let movedAny = false;
      for (const b of free) {
        if (!R.exitOptions(grid, cols, rows, gates, b).length) continue;
        let done = false;

        // first choice: move the offending block itself out of line
        for (const side of rng.shuffle(R.SIDES.slice())) {
          const max = R.freeSteps(grid, cols, rows, b.cells, side);
          // furthest first: the further out of line it ends up, the more work
          // the player has to do to bring it back
          for (let s = max; s >= 1; s--) {
            const undo = applyMove(grid, cols, b, side, s);
            if (!R.exitOptions(grid, cols, rows, gates, b).length) {
              ops.push({ t: 'mv', id: b.id, side, steps: s });
              done = true;
              movedAny = true;
              break;
            }
            undo();
          }
          if (done) break;
        }
        if (done) continue;

        /* On a board this tightly packed the block often cannot move at all.
           So park something else in its corridor instead — same effect, and
           the player now has to clear that obstruction first. */
        const near = new Set();
        for (const opt of R.exitOptions(grid, cols, rows, gates, b)) {
          const front = R.frontier(b.cells, opt.side);
          const dd = R.DIR[opt.side];
          for (const [lane, edge] of front) {
            let c = R.isHorizontalGate(opt.side) ? lane : edge;
            let r = R.isHorizontalGate(opt.side) ? edge : lane;
            for (let k = 0; k < Math.max(cols, rows); k++) {
              c += dd.dc; r += dd.dr;
              if (c < 0 || r < 0 || c >= cols || r >= rows) break;
              for (const sd of R.SIDES) {
                const id = grid[(r + R.DIR[sd].dr) * cols + (c + R.DIR[sd].dc)];
                if (id >= 0) near.add(id);
              }
            }
          }
        }
        const others = rng.shuffle(blocks.filter(o =>
          !o.spawned && o !== b && near.has(o.id)));
        for (const o of others) {
          for (const side of R.SIDES) {
            const max = R.freeSteps(grid, cols, rows, o.cells, side);
            for (let s = 1; s <= max; s++) {
              const undo = applyMove(grid, cols, o, side, s);
              if (!R.exitOptions(grid, cols, rows, gates, b).length) {
                ops.push({ t: 'mv', id: o.id, side, steps: s });
                done = true;
                movedAny = true;
                break;
              }
              undo();
            }
            if (done) break;
          }
          if (done) break;
        }
      }
      if (!movedAny) break;      // everything left is genuinely wedged
    }

    return blocks.filter(b =>
      !b.spawned && R.exitOptions(grid, cols, rows, gates, b).length).length;
  }

  function buildBoard(rng, d, gates) {
    const { cols, rows } = d;
    const grid = R.makeGrid(cols, rows, d.mask);
    const blocks = [];
    const ops = [];
    const spawners = [];
    const queue = [];

    let playableCells = 0;
    for (let i = 0; i < grid.length; i++) if (grid[i] === R.EMPTY) playableCells++;
    const targetCells = Math.round(playableCells * d.fill);

    /* Points in the build (as a share of the target) at which to cut a
       spawner out. Later in the build = earlier in play. */
    const spawnAt = [];
    for (let i = 0; i < d.spawnerCount; i++) spawnAt.push(targetCells * (0.4 + 0.22 * i));

    let filled = 0;
    let guard = 0;
    let lastColor;                 // so consecutive inserts alternate colour

    while (filled < targetCells && guard++ < 3000) {
      if (spawnAt.length && filled >= spawnAt[0]) {
        spawnAt.shift();
        const sp = makeSpawner(rng, d, grid, blocks, ops, spawners, d.spawnerMaxBlocks);
        if (sp) {
          filled -= sp.cells.length;
          // more than one covering piece, since the patch can now be large
          for (let k = 0; k < 3; k++) {
            const got = tryInsertCovering(rng, d, grid, gates, blocks, ops, sp.cells);
            filled += got;
            if (!got) break;
          }
        }
        continue;
      }
      if (blocks.length && rng.chance(d.scrambleChance)) {
        if (tryScramble(rng, d, grid, blocks, ops)) continue;
      }

      const before = blocks.length;
      const added = tryInsert(rng, d, grid, gates, queue, blocks, ops, lastColor);
      if (blocks.length > before) lastColor = blocks[blocks.length - 1].color;
      filled += added;

      /* Stir the board after each placement so pieces end up spread around
         instead of queued up behind the gate they entered from. */
      if (added && d.scrambleBurst) {
        const burst = rng.int(d.scrambleBurst + 1);
        for (let i = 0; i < burst; i++) {
          if (!tryScramble(rng, d, grid, blocks, ops)) break;
        }
      }
    }

    /* A final shuffle so blocks do not all sit neatly in their gate's lane. */
    const extra = Math.round(blocks.length * d.scrambleRatio);
    for (let i = 0; i < extra; i++) tryScramble(rng, d, grid, blocks, ops);

    /* Then the pass that matters most for how the level opens: walk the board
       and shove every block that could leave right now until it can't. A
       random scramble leaves a handful of pieces sitting lined up with their
       own gate, and those are free removals the player makes without thinking
       — five of them in the first five seconds. Each nudge is an ordinary
       reverse slide, so it is appended to the op list like any other and the
       player's first job becomes sliding those pieces back into line. */
    /* Split the colour blobs up first, then straighten out any block the
       shuffling left lined up with its gate — in that order, because moving a
       block to break a blob can easily park it in front of an exit. */
    decluster(rng, d, grid, blocks, ops, d.clusterLimit, 10);
    scatter(rng, d, grid, gates, blocks, ops, d.scatterRounds);
    dealign(rng, d, grid, gates, blocks, ops, 5);

    return { blocks, ops, spawners, filled, playableCells };
  }

  /* ---------------------------------------------------------------- */
  /* Solution + simulation                                             */
  /* ---------------------------------------------------------------- */

  function forwardSolution(ops) {
    const out = [];
    for (let i = ops.length - 1; i >= 0; i--) {
      const o = ops[i];
      if (o.t === 'in') out.push({ t: 'exit', id: o.id, gateId: o.gateId });
      else if (o.t === 'mv') out.push({ t: 'mv', id: o.id, side: OPP[o.side], steps: o.steps });
      // 'unspawn' inverts to the spawner firing, which simulate() does on its own
    }
    return out;
  }

  /* Spawn any spawner whose whole area is clear. Returns the ids fired. */
  function fireSpawners(state) {
    const fired = [];
    for (const sp of state.spawners) {
      if (sp.done) continue;
      let clear = true;
      for (const [c, r] of sp.cells) {
        if (state.grid[r * state.cols + c] !== R.EMPTY) { clear = false; break; }
      }
      if (!clear) continue;
      sp.done = true;
      for (const id of sp.blockIds) {
        const b = state.blocks[id];
        b.pending = false;
        for (const [c, r] of b.cells) state.grid[r * state.cols + c] = b.id;
      }
      fired.push(sp.id);
    }
    return fired;
  }

  function initState(lv) {
    const blocks = lv.blocks.map(b => ({
      id: b.id, color: b.color, lock: b.lock || 0,
      cells: b.cells.map(c => c.slice()),
      pending: !!b.spawned, removed: false
    }));
    // gates carry mutable usage, so every run needs its own copies
    const gates = lv.gates.map(g => Object.assign({}, g, { used: 0 }));
    const grid = R.makeGrid(lv.cols, lv.rows, lv.mask);
    R.fillGrid(grid, lv.cols, blocks);
    const state = {
      cols: lv.cols, rows: lv.rows, gates, blocks, grid, cleared: 0,
      spawners: (lv.spawners || []).map(s => ({
        id: s.id, blockIds: s.blockIds, cells: s.cells, done: false
      }))
    };
    fireSpawners(state);
    return state;
  }

  /* Replay the reference solution against the real rules, enforcing masks,
     locks and spawn triggers. Returns null when the level really is
     completable, otherwise the first thing that went wrong. */
  function simulate(lv) {
    const st = initState(lv);
    const gateById = new Map(st.gates.map(g => [g.id, g]));
    let step = 0;

    for (const op of lv.solution) {
      step++;
      const b = st.blocks[op.id];
      if (!b || b.removed) return `step ${step}: block ${op.id} is not on the board`;
      if (b.pending) return `step ${step}: block ${op.id} has not spawned yet`;
      if (b.lock > st.cleared) return `step ${step}: block ${op.id} still locked (needs ${b.lock}, cleared ${st.cleared})`;

      if (op.t === 'exit') {
        const gate = gateById.get(op.gateId);
        if (!gate) return `step ${step}: gate ${op.gateId} missing`;
        if (gate.color !== b.color) return `step ${step}: colour mismatch at gate ${gate.id}`;
        if (!R.gateOpen(gate)) return `step ${step}: gate ${gate.id} is full (${gate.used}/${gate.cap})`;
        if (!R.gateAccepts(gate, b.cells)) return `step ${step}: block ${b.id} does not line up with gate ${gate.id}`;
        if (!R.pathClear(st.grid, st.cols, st.rows, b.cells, gate.side)) return `step ${step}: path to gate ${gate.id} blocked`;
        gate.used++;
        b.removed = true;
        for (const [c, r] of b.cells) st.grid[r * st.cols + c] = R.EMPTY;
        st.cleared++;
      } else {
        const free = R.freeSteps(st.grid, st.cols, st.rows, b.cells, op.side);
        if (free < op.steps) return `step ${step}: block ${b.id} can only slide ${free} of ${op.steps}`;
        const dd = R.DIR[op.side];
        for (const [c, r] of b.cells) st.grid[r * st.cols + c] = R.EMPTY;
        b.cells = b.cells.map(([c, r]) => [c + dd.dc * op.steps, r + dd.dr * op.steps]);
        for (const [c, r] of b.cells) st.grid[r * st.cols + c] = b.id;
      }

      fireSpawners(st);
    }

    const left = st.blocks.filter(b => !b.removed).length;
    if (left) return `solution ends with ${left} block(s) still on the board`;
    return null;
  }

  /* Greedy exits-only solver, ignoring spawners. Difficulty probe only: if
     this clears the board the level never forces the player to slide. */
  function solve(lv) {
    const st = initState(lv);
    let remaining = st.blocks.filter(b => !b.pending).length;
    const waves = [];

    while (remaining > 0) {
      const wave = [];
      for (const b of st.blocks) {
        if (b.removed || b.pending || b.lock > st.cleared) continue;
        const opts = R.exitOptions(st.grid, st.cols, st.rows, st.gates, b);
        if (opts.length) wave.push({ b, gate: opts[0].gate });
      }
      if (!wave.length) return { solved: false, waves };
      for (const { b, gate } of wave) {
        if (!R.gateOpen(gate)) continue;
        gate.used++;
        b.removed = true;
        for (const [c, r] of b.cells) st.grid[r * st.cols + c] = R.EMPTY;
        st.cleared++;
        remaining--;
      }
      const before = st.blocks.filter(b => b.pending).length;
      fireSpawners(st);
      remaining += before - st.blocks.filter(b => b.pending).length;
      waves.push(wave.length);
    }
    return { solved: true, waves };
  }

  /* How the level actually feels to play.
   *
   * "Does a greedy solver fail" turned out to be a poor difficulty signal: a
   * player never needs to plan if something can always leave, they just scan
   * for it. What matters is the branching factor — how many blocks can exit at
   * any given moment. Six means the board plays itself. One means you have to
   * hunt, and zero means you have to actually think about how to open a lane.
   */
  function probeDifficulty(lv) {
    const st = initState(lv);
    const total = st.blocks.length;
    const budget = total * 20 + 200;

    let steps = 0, branchSum = 0, branchCount = 0, stuckSteps = 0, slides = 0;
    let turns = 0, exitSum = 0;

    while (steps++ < budget) {
      if (st.blocks.every(b => b.removed)) break;

      const live = st.blocks.filter(b =>
        !b.removed && !b.pending && !((b.lock || 0) > st.cleared));

      const exitable = [];
      for (const b of live) {
        const opts = R.exitOptions(st.grid, st.cols, st.rows, st.gates, b);
        if (opts.length) exitable.push({ b, gate: opts[0].gate });
      }

      turns++;
      exitSum += exitable.length;

      if (exitable.length) {
        branchSum += exitable.length;
        branchCount++;
        const { b, gate } = exitable[0];
        gate.used++;
        b.removed = true;
        for (const [c, r] of b.cells) st.grid[r * st.cols + c] = R.EMPTY;
        st.cleared++;
        fireSpawners(st);
        continue;
      }

      stuckSteps++;
      const mv = suggest(st.grid, st.cols, st.rows, st.gates, st.blocks, st.cleared);
      if (!mv || mv.t !== 'mv') break;
      applyMove(st.grid, st.cols, mv.block, mv.side, mv.steps);
      slides++;
      fireSpawners(st);
    }

    return {
      cleared: st.blocks.filter(b => b.removed).length,
      total,
      avgBranch: branchCount ? branchSum / branchCount : 0,
      /* Averaged over EVERY turn, stuck ones included, so it can go below 1
         (and below 0.5) in a way avgBranch never can — avgBranch only counts
         turns where something could already leave. Below 0.5 means most turns
         of the level offer nothing at all and have to be opened up first. */
      exitsPerTurn: turns ? exitSum / turns : 0,
      stuckSteps,
      slides
    };
  }

  function countInitialExits(lv) {
    const st = initState(lv);
    let n = 0;
    for (const b of st.blocks) {
      if (b.pending || b.lock > 0) continue;
      if (R.exitOptions(st.grid, st.cols, st.rows, st.gates, b).length) n++;
    }
    return n;
  }

  /* ---------------------------------------------------------------- */
  /* Locks                                                             */
  /* ---------------------------------------------------------------- */

  /* For each block, how many blocks the reference solution had already
     cleared the first time it touches that block. Any lock value at or below
     that number is automatically compatible with the solution. */
  function clearedBeforeFirstUse(lv) {
    const first = new Map();
    let cleared = 0;
    for (const op of lv.solution) {
      if (!first.has(op.id)) first.set(op.id, cleared);
      if (op.t === 'exit') cleared++;
    }
    return first;
  }

  function assignLocks(rng, lv, count) {
    if (!count) return;
    const budget = clearedBeforeFirstUse(lv);
    const candidates = [];
    for (const b of lv.blocks) {
      const c = budget.get(b.id);
      if (c === undefined || c < 2) continue;
      if (b.spawned) continue;
      candidates.push({ block: b, max: c });
    }
    rng.shuffle(candidates);
    for (let i = 0; i < Math.min(count, candidates.length); i++) {
      const { block, max } = candidates[i];
      // lean towards the largest legal requirement, it reads better in play
      block.lock = rng.chance(0.6) ? max : 1 + rng.int(max);
    }
  }

  /* ---------------------------------------------------------------- */
  /* Assembly                                                          */
  /* ---------------------------------------------------------------- */

  function assemble(level, salt, d, rng) {
    const gates = placeGates(rng, d, d.mask);
    if (gates.length < d.colors) return null;

    /* Holes are punched before anything else, then are simply part of the
       board's shape for the rest of generation. */
    const budget = Math.round(d.cols * d.rows * d.holeRatio) + d.holeJitter;
    const punched = maskWithHoles(rng, d, d.mask, gates, Math.max(0, Math.min(7, budget)));
    d.mask = punched.mask;
    d.holes = punched.holes;

    const { blocks, ops, spawners, filled, playableCells } = buildBoard(rng, d, gates);
    if (blocks.length < 3) return null;

    const usedGateIds = new Set(blocks.map(b => b.gateId));
    const lv = {
      level, salt,
      cols: d.cols, rows: d.rows,
      mask: d.mask ? Array.from(d.mask) : null,
      holes: d.holes.map(c => c.slice()),
      gates: gates.filter(g => usedGateIds.has(g.id)),
      blocks, spawners,
      colorCount: d.colors,
      playableCells,
      fillPct: filled / Math.max(1, playableCells)
    };
    lv.solution = forwardSolution(ops);

    /* Capacity is exactly what the reference solution needs, plus whatever
       slack the difficulty curve allows. Because the reference solution is
       itself a legal play-through, the level always has room to finish — but
       with zero slack the player has to split blocks between same-coloured
       gates exactly right, and a wrong split strands something. */
    const usage = new Map();
    for (const op of lv.solution) {
      if (op.t === 'exit') usage.set(op.gateId, (usage.get(op.gateId) || 0) + 1);
    }
    for (const g of lv.gates) {
      g.used = 0;
      g.cap = (usage.get(g.id) || 0) + d.capSlack;
    }
    // a gate nobody ever uses would just sit there as a lie
    lv.gates = lv.gates.filter(g => g.cap > 0);
    if (!lv.gates.length) return null;

    assignLocks(rng, lv, Math.round(blocks.length * (d.lockRatio || 0)));

    /* The only thing that actually decides whether a level ships. */
    const bad = simulate(lv);
    if (bad) return null;

    lv.exitOnly = solve(lv).solved;
    lv.initialExits = countInitialExits(lv);

    /* A spawner that is already uncovered at the start just dumps its block
       out on move one, which wastes the mechanic. */
    lv.instantSpawners = initState(lv).spawners.filter(s => s.done).length;
    lv.moveCount = lv.solution.filter(o => o.t === 'mv').length;
    lv.lockCount = lv.blocks.filter(b => b.lock > 0).length;
    lv.spawnerCount = spawners.length;
    lv.holeCount = lv.holes.length;
    lv.spawnerCells = spawners.reduce((a, s) => a + s.cells.length, 0);

    lv.par = Math.round(blocks.length * 4.5 + playableCells * 0.4 + 15);
    return lv;
  }

  /* Structural checks, cheap enough to run on every candidate.
     `relax` goes 0 (full standards) to 1 (last resort). */
  function cheapGate(lv, d, relax) {
    const n = d.level;
    const blocks = lv.blocks.length;

    if (lv.fillPct < d.fill * (0.88 - relax * 0.3)) return false;
    if (blocks < Math.max(3, Math.round(lv.playableCells * d.fill / 3.4))) return false;

    /* Blocks that can simply be taken on turn one. Five of these meant five
       seconds of thought-free play at the start of every level, which is what
       made them feel trivial — so it stays capped even at last resort. */
    const cap = relax >= 1
      ? 3
      : (n >= 12 ? 2 : n >= 6 ? 2 : Math.max(2, Math.ceil(blocks * 0.25)));
    if (lv.initialExits > cap) return false;

    if (relax < 1) {
      if (d.requireSliding && lv.exitOnly) return false;
      if (lv.instantSpawners > 0) return false;
    }

    /* Having a spawner or a lock is a preference, not a requirement — they are
       scored in hardness() instead. Demanding them here rejected so many
       candidates that the search could no longer find boards with a tight
       opening, which matters more. */
    return true;
  }

  /* Checks that need a full play-through, so only candidates that already
     cleared cheapGate pay for them. */
  function probeGate(lv, d, relax) {
    if (relax >= 1) return true;
    const n = d.level;
    /* Taking whatever happens to be available must NOT clear the board. If it
       does, the level plays itself. */
    if (n >= 10 && lv.greedyCleared >= lv.blocks.length) return false;
    if (n >= 16 && lv.avgBranch > 3.2) return false;
    /* Most turns of the level should offer nothing at all. */
    if (n >= 12 && lv.exitsPerTurn > 0.85) return false;
    return true;
  }

  /* Lower is easier. Branching — how many blocks can leave at any moment — is
     the one that decides whether the board plays itself, so it dominates.
     Stuck turns are the moments the player has to actually open a lane, which
     is where the puzzle actually lives. */
  function hardness(lv) {
    return lv.stuckSteps * 3
      + lv.blocks.length * 0.8
      + lv.lockCount * 2
      + lv.spawnerCount * 3
      - lv.exitsPerTurn * 45      // dominant: how often anything is available
      - lv.avgBranch * 8
      - lv.initialExits * 8;
  }

  /* Building one acceptable level and shipping it turned out to be the reason
     levels felt flat: a random scramble lands on an average configuration, and
     average configurations are easy. So build a batch and keep the hardest.
     Deterministic — the same level number always searches the same candidates
     and so always yields the same board. */
  function generateLevel(level) {
    const base = difficultyFor(level);
    const passes = [0, 0.5, 1];
    const budget = level <= 3 ? 1 : 30;      // the first few stay gentle

    let best = null, bestScore = -Infinity, tried = 0;
    /* Anything that simulated correctly, quality gates aside. The gates are
       preferences; this is the guarantee that generation cannot fail. */
    let fallback = null, fallbackScore = -Infinity;

    for (let p = 0; p < passes.length; p++) {
      for (let salt = 0; salt < 70 && tried < budget * 3; salt++) {
        const seed = p * 1000 + salt;
        const rng = makeRNG(seedForLevel(level, seed));
        const d = Object.assign({}, base);
        d.mask = pickMask(rng, d);
        const lv = assemble(level, seed, d, rng);
        if (!lv) continue;

        /* Assigned before any quality gate: this is what makes generation
           unable to fail, however strict the gates get. */
        if (!fallback) fallback = lv;

        if (!cheapGate(lv, d, passes[p])) continue;

        const probe = probeDifficulty(lv);
        lv.avgBranch = probe.avgBranch;         // over turns that offered something
        lv.stuckSteps = probe.stuckSteps;       // turns where nothing can leave
        lv.greedyCleared = probe.cleared;

        /* If the probe gave up early it only sampled the opening, and a short
           sample reads as a low exits-per-turn for the wrong reason. Only
           trust the figure when most of the board actually got played. */
        lv.probeCoverage = probe.total ? probe.cleared / probe.total : 0;
        lv.exitsPerTurn = lv.probeCoverage >= 0.7 ? probe.exitsPerTurn : 0.75;

        const score = hardness(lv);
        if (score > fallbackScore) {
          fallbackScore = score;
          fallback = lv;
        }
        if (!probeGate(lv, d, passes[p])) continue;

        tried++;
        if (score > bestScore) {
          bestScore = score;
          lv.relaxed = passes[p];
          lv.hardness = score;
          best = lv;
        }
        if (tried >= budget) return best;
      }
      if (best) return best;
    }
    if (best) return best;
    if (fallback) {
      if (fallback.avgBranch === undefined) {
        const probe = probeDifficulty(fallback);
        fallback.avgBranch = probe.avgBranch;
        fallback.probeCoverage = probe.total ? probe.cleared / probe.total : 0;
        fallback.exitsPerTurn = fallback.probeCoverage >= 0.7 ? probe.exitsPerTurn : 0.75;
        fallback.stuckSteps = probe.stuckSteps;
        fallback.greedyCleared = probe.cleared;
      }
      fallback.relaxed = 1;
      fallback.hardness = hardness(fallback);
      return fallback;
    }
    throw new Error('level generation failed for level ' + level);
  }

  /* ---------------------------------------------------------------- */
  /* Hint search                                                       */
  /* ---------------------------------------------------------------- */

  function applyMove(grid, cols, block, side, steps) {
    const d = R.DIR[side];
    const before = block.cells;
    for (const [c, r] of before) grid[r * cols + c] = R.EMPTY;
    block.cells = before.map(([c, r]) => [c + d.dc * steps, r + d.dr * steps]);
    for (const [c, r] of block.cells) grid[r * cols + c] = block.id;
    return function undo() {
      for (const [c, r] of block.cells) grid[r * cols + c] = R.EMPTY;
      block.cells = before;
      for (const [c, r] of before) grid[r * cols + c] = block.id;
    };
  }

  /* Does this block now line up with a gate of its own colour, even if the
     way there is still blocked? Lining a block up is real progress, and it is
     the advice a human would give when nothing can leave yet. */
  function alignedWithOwnGate(gates, block) {
    for (const g of gates) {
      if (g.color !== block.color) continue;
      if (R.gateAccepts(g, block.cells)) return true;
    }
    return false;
  }

  /* Next useful action for the player. The recorded solution is no help once
     they have deviated from it, so this searches the live board:
       0. anything that can leave right now
       1. a single slide that lets the moved block leave
       2. a single slide that frees somebody else
       3. a single slide that at least lines a block up with its own gate
     Returns null only when even that is impossible. */
  function suggest(grid, cols, rows, gates, blocks, cleared) {
    const done = cleared || 0;
    const live = blocks.filter(b => !b.removed && !b.pending && !((b.lock || 0) > done));

    /* Prefer an exit that does not immediately strand a colour. With gate
       capacity in play, "anything that can leave" is no longer automatically
       a good move, and a hint that walks the player into a dead end is worse
       than no hint at all. */
    let fallback = null;
    let best = null, bestRoom = -1;
    for (const b of live) {
      for (const o of R.exitOptions(grid, cols, rows, gates, b)) {
        const move = { t: 'exit', block: b, side: o.side, gate: o.gate };
        o.gate.used++;
        b.removed = true;
        const doomed = R.capacityStranded(gates, blocks);
        o.gate.used--;
        b.removed = false;

        if (doomed >= 0) { if (!fallback) fallback = move; continue; }

        /* Among safe exits, spread the load: use whichever gate has the most
           room left. Filling one gate early is what strands the blocks that
           could only ever have used it. */
        const room = o.gate.cap === undefined ? Infinity : o.gate.cap - o.gate.used;
        if (room > bestRoom) { bestRoom = room; best = move; }
      }
    }
    if (best) return best;
    if (fallback) return fallback;

    for (let phase = 0; phase < 3; phase++) {
      for (const b of live) {
        const wasAligned = phase === 2 ? alignedWithOwnGate(gates, b) : false;
        for (const side of R.SIDES) {
          const max = R.freeSteps(grid, cols, rows, b.cells, side);
          for (let s = max; s >= 1; s--) {
            const undo = applyMove(grid, cols, b, side, s);
            let ok;
            if (phase === 0) {
              ok = R.exitOptions(grid, cols, rows, gates, b).length > 0;
            } else if (phase === 1) {
              ok = false;
              for (const o of live) {
                if (o === b) continue;
                if (R.exitOptions(grid, cols, rows, gates, o).length) { ok = true; break; }
              }
            } else {
              ok = !wasAligned && alignedWithOwnGate(gates, b);
            }
            undo();
            if (ok) return { t: 'mv', block: b, side, steps: s, weak: phase === 2 };
          }
        }
      }
    }
    return null;
  }

  global.Generator = {
    generateLevel, difficultyFor, solve, simulate, forwardSolution,
    countInitialExits, suggest, buildMask, probeDifficulty, MASK_STYLES
  };
})(window);
