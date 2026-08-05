/* Block shapes.

   A shape is a list of [col,row] offsets, normalised so the minimum col and
   row are both 0. Every shape here is a connected polyomino, which matters:
   a connected polyomino occupies *every* column and *every* row of its
   bounding box (a gap would split it in two). That is what lets the rest of
   the code treat "bounding box width" as the block's cross-section when it
   slides vertically, and height as its cross-section horizontally. */
(function (global) {
  'use strict';

  function norm(cells) {
    let mc = Infinity, mr = Infinity;
    for (const [c, r] of cells) { if (c < mc) mc = c; if (r < mr) mr = r; }
    return cells.map(([c, r]) => [c - mc, r - mr]);
  }

  function make(name, cells, weight) {
    const n = norm(cells);
    let w = 0, h = 0;
    for (const [c, r] of n) { if (c + 1 > w) w = c + 1; if (r + 1 > h) h = r + 1; }
    return { name, cells: n, w, h, size: n.length, weight: weight };
  }

  const S = {
    dot:   make('dot',   [[0, 0]], 10),

    domH:  make('domH',  [[0, 0], [1, 0]], 9),
    domV:  make('domV',  [[0, 0], [0, 1]], 9),

    triH:  make('triH',  [[0, 0], [1, 0], [2, 0]], 5),
    triV:  make('triV',  [[0, 0], [0, 1], [0, 2]], 5),
    square:make('square',[[0, 0], [1, 0], [0, 1], [1, 1]], 6),

    // L-triominoes, all four rotations
    lA:    make('lA',    [[0, 0], [0, 1], [1, 1]], 3),
    lB:    make('lB',    [[0, 0], [1, 0], [1, 1]], 3),
    lC:    make('lC',    [[1, 0], [0, 1], [1, 1]], 3),
    lD:    make('lD',    [[0, 0], [1, 0], [0, 1]], 3),

    // a few tetrominoes that stay within a 3-wide gate
    tUp:   make('tUp',   [[0, 1], [1, 1], [2, 1], [1, 0]], 2),
    tDown: make('tDown', [[0, 0], [1, 0], [2, 0], [1, 1]], 2),
    sH:    make('sH',    [[1, 0], [2, 0], [0, 1], [1, 1]], 2),
    zH:    make('zH',    [[0, 0], [1, 0], [1, 1], [2, 1]], 2),
    jV:    make('jV',    [[1, 0], [1, 1], [0, 2], [1, 2]], 2),
    lV:    make('lV',    [[0, 0], [0, 1], [0, 2], [1, 2]], 2)
  };

  /* Difficulty tiers: later levels unlock chunkier, more awkward pieces. */
  const TIERS = [
    [S.dot, S.domH, S.domV],
    [S.dot, S.domH, S.domV, S.square, S.triH, S.triV],
    [S.dot, S.domH, S.domV, S.square, S.triH, S.triV,
     S.lA, S.lB, S.lC, S.lD],
    [S.dot, S.domH, S.domV, S.square, S.triH, S.triV,
     S.lA, S.lB, S.lC, S.lD,
     S.tUp, S.tDown, S.sH, S.zH, S.jV, S.lV]
  ];

  /* Weighted pick among the shapes that physically fit the gate and board.
     `sizeBias` skews the whole board's character: negative favours lots of
     small pieces, positive favours chunky ones. Rolled once per level so
     boards do not all feel like the same soup of dominoes. */
  function pickShape(rng, tier, maxCross, horizontalGate, cols, rows, sizeBias) {
    const pool = TIERS[Math.max(0, Math.min(TIERS.length - 1, tier))];
    const ok = pool.filter(s => {
      const cross = horizontalGate ? s.w : s.h;
      return cross <= maxCross && s.w <= cols && s.h <= rows;
    });
    if (!ok.length) return null;

    const bias = sizeBias || 0;
    const weigh = s => Math.max(0.04, s.weight * (1 + bias * (s.size - 1)));

    let total = 0;
    for (const s of ok) total += weigh(s);
    let r = rng.next() * total;
    for (const s of ok) { r -= weigh(s); if (r <= 0) return s; }
    return ok[ok.length - 1];
  }

  global.Shapes = { SHAPES: S, TIERS, pickShape };
})(window);
