/* Canvas rendering: board, gates, blocks, and all the juice. */
(function (global) {
  'use strict';

  const R = global.Rules;

  const PALETTE = [
    { base: '#ff5568', lite: '#ff93a1', dark: '#c22b3f', glyph: '●' },
    { base: '#4d8dff', lite: '#93b8ff', dark: '#2258c4', glyph: '▲' },
    { base: '#3fcf72', lite: '#8ae8a9', dark: '#1e964a', glyph: '■' },
    { base: '#ffc233', lite: '#ffdd8a', dark: '#c48c00', glyph: '◆' },
    { base: '#a96bff', lite: '#cfa8ff', dark: '#7534d0', glyph: '★' },
    { base: '#ff8a3c', lite: '#ffbb8a', dark: '#c45a12', glyph: '✚' },
    { base: '#2fd6c6', lite: '#8bece2', dark: '#149c8f', glyph: '▼' },
    { base: '#ff6fc7', lite: '#ffabdd', dark: '#c53a92', glyph: '✖' }
  ];

  const EASE_OUT = t => 1 - Math.pow(1 - t, 3);
  const EASE_IN = t => t * t;

  /* Rounded rectangle as a subpath (no ctx.roundRect dependency). */
  function rrect(p, x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);
    p.moveTo(x + r, y);
    p.lineTo(x + w - r, y);
    p.arcTo(x + w, y, x + w, y + r, r);
    p.lineTo(x + w, y + h - r);
    p.arcTo(x + w, y + h, x + w - r, y + h, r);
    p.lineTo(x + r, y + h);
    p.arcTo(x, y + h, x, y + h - r, r);
    p.lineTo(x, y + r);
    p.arcTo(x, y, x + r, y, r);
    p.closePath();
  }

  function Renderer(canvas, game) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.game = game;
    this.dpr = 1;
    this.W = 0; this.H = 0;
    this.cell = 40; this.ox = 0; this.oy = 0; this.band = 16;

    this.drag = null;          // { block, side, px }
    this.exits = [];           // flying-out blocks
    this.particles = [];
    this.shakes = [];          // { id, t0 }
    this.spawns = [];          // { id, t0 } — fade-in for freshly spawned blocks
    this.boardCells = [];
    this.innerHoles = [];
    this.flashes = [];         // { gateId, t0, bad }
    this.hint = null;          // { block, side, t0 }
    this.showGlyphs = false;
    this.reduceMotion = false;
  }

  Renderer.prototype.resize = function (cssW, cssH) {
    const dpr = Math.min(global.devicePixelRatio || 1, 3);
    this.dpr = dpr;
    this.W = Math.max(80, Math.floor(cssW));
    this.H = Math.max(80, Math.floor(cssH));
    this.canvas.width = Math.floor(this.W * dpr);
    this.canvas.height = Math.floor(this.H * dpr);
    this.canvas.style.width = this.W + 'px';
    this.canvas.style.height = this.H + 'px';
    this.computeLayout();
  };

  Renderer.prototype.computeLayout = function () {
    const g = this.game;
    if (!g || !g.cols) return;
    const pad = 10;
    /* Reserve 0.8 of a cell around the board: the gate bar itself needs 0.42,
       and its capacity badge sits outside that again. */
    const cw = (this.W - pad * 2) / (g.cols + 1.6);
    const ch = (this.H - pad * 2) / (g.rows + 1.6);
    this.cell = Math.floor(Math.min(cw, ch));
    this.band = this.cell * 0.42;
    this.ox = Math.round((this.W - g.cols * this.cell) / 2);
    this.oy = Math.round((this.H - g.rows * this.cell) / 2);
  };

  Renderer.prototype.cellAt = function (px, py) {
    const c = Math.floor((px - this.ox) / this.cell);
    const r = Math.floor((py - this.oy) / this.cell);
    return [c, r];
  };

  Renderer.prototype.blockAtPoint = function (px, py) {
    const [c, r] = this.cellAt(px, py);
    return this.game.blockAt(c, r);
  };

  /* ---------------- animation triggers ---------------- */

  Renderer.prototype.animateExit = function (block, side, gate) {
    const steps = R.freeSteps(this.game.grid, this.game.cols, this.game.rows, block.cells, side);
    this.exits.push({
      cells: block.cells.map(c => c.slice()),
      color: block.color,
      side, gate, steps,
      t0: performance.now(),
      dur: this.reduceMotion ? 120 : 260
    });
    if (!this.reduceMotion) this.spawnParticles(block, side, steps);
  };

  Renderer.prototype.spawnParticles = function (block, side, steps) {
    const d = R.DIR[side];
    let sx = 0, sy = 0;
    for (const [c, r] of block.cells) { sx += c; sy += r; }
    sx = this.ox + (sx / block.cells.length + 0.5) * this.cell + d.dc * (steps + 1) * this.cell;
    sy = this.oy + (sy / block.cells.length + 0.5) * this.cell + d.dr * (steps + 1) * this.cell;
    for (let i = 0; i < 12; i++) {
      const a = Math.random() * Math.PI * 2;
      const sp = (0.4 + Math.random() * 1.4) * this.cell / 100;
      this.particles.push({
        x: sx, y: sy,
        vx: Math.cos(a) * sp * 60 + d.dc * this.cell * 0.9,
        vy: Math.sin(a) * sp * 60 + d.dr * this.cell * 0.9,
        size: this.cell * (0.08 + Math.random() * 0.12),
        color: block.color,
        life: 0, ttl: 380 + Math.random() * 260,
        rot: Math.random() * 3
      });
    }
  };

  Renderer.prototype.shake = function (block) {
    if (this.reduceMotion) return;
    this.shakes.push({ id: block.id, t0: performance.now() });
  };

  Renderer.prototype.flashGate = function (gate, bad) {
    if (!gate) return;
    this.flashes.push({ gateId: gate.id, t0: performance.now(), bad: !!bad });
  };

  Renderer.prototype.setHint = function (block, side) {
    this.hint = block ? { block, side, t0: performance.now() } : null;
  };

  Renderer.prototype.busy = function () {
    return this.exits.length > 0 || this.particles.length > 0;
  };

  /* ---------------- drawing ---------------- */

  Renderer.prototype.draw = function () {
    const ctx = this.ctx;
    const now = performance.now();
    ctx.save();
    ctx.scale(this.dpr, this.dpr);
    ctx.clearRect(0, 0, this.W, this.H);

    if (this.game && this.game.cols) {
      this.drawBoard(ctx);
      this.drawGates(ctx, now);
      this.drawSpawners(ctx, now);
      this.drawBlocks(ctx, now);
      this.drawExits(ctx, now);
      this.drawSpawnerOverlay(ctx, now);
      this.drawParticles(ctx, now);
      this.drawHint(ctx, now);
    }
    ctx.restore();
  };

  /* Cache the board's own geometry: which cells exist, and which holes are
     fully enclosed and therefore need punching back out after the silhouette
     is filled (the outline walk only returns the outer loop). */
  Renderer.prototype.syncLevel = function () {
    const g = this.game;
    this.boardCells = [];
    this.innerHoles = [];
    this.holeGroups = [];
    if (!g || !g.cols) return;

    for (let r = 0; r < g.rows; r++) {
      for (let c = 0; c < g.cols; c++) {
        if (g.isBoard(c, r)) this.boardCells.push([c, r]);
      }
    }

    if (!g.mask) return;

    // flood the void from the border; anything unreached is an interior hole
    const seen = new Uint8Array(g.cols * g.rows);
    const stack = [];
    for (let c = 0; c < g.cols; c++) {
      if (g.isVoid(c, 0)) stack.push([c, 0]);
      if (g.isVoid(c, g.rows - 1)) stack.push([c, g.rows - 1]);
    }
    for (let r = 0; r < g.rows; r++) {
      if (g.isVoid(0, r)) stack.push([0, r]);
      if (g.isVoid(g.cols - 1, r)) stack.push([g.cols - 1, r]);
    }
    while (stack.length) {
      const [c, r] = stack.pop();
      const i = r * g.cols + c;
      if (seen[i]) continue;
      seen[i] = 1;
      const push = (cc, rr) => {
        if (cc < 0 || rr < 0 || cc >= g.cols || rr >= g.rows) return;
        if (!seen[rr * g.cols + cc] && g.isVoid(cc, rr)) stack.push([cc, rr]);
      };
      push(c - 1, r); push(c + 1, r); push(c, r - 1); push(c, r + 1);
    }
    for (let r = 0; r < g.rows; r++) {
      for (let c = 0; c < g.cols; c++) {
        if (!g.isBoard(c, r) && !seen[r * g.cols + c]) this.innerHoles.push([c, r]);
      }
    }

    /* Group touching holes, so a carved-out region reads as one opening
       instead of a tidy grid of little dark squares. */
    this.holeGroups = [];
    const pool = new Map(this.innerHoles.map(h => [h[0] + ',' + h[1], h]));
    while (pool.size) {
      const first = pool.keys().next().value;
      const group = [];
      const stack = [pool.get(first)];
      pool.delete(first);
      while (stack.length) {
        const cell = stack.pop();
        group.push(cell);
        for (const side of R.SIDES) {
          const d = R.DIR[side];
          const k = (cell[0] + d.dc) + ',' + (cell[1] + d.dr);
          if (pool.has(k)) { stack.push(pool.get(k)); pool.delete(k); }
        }
      }
      this.holeGroups.push(group);
    }
  };

  Renderer.prototype.drawBoard = function (ctx) {
    const g = this.game, cell = this.cell;
    if (!this.boardCells || !this.boardCells.length) this.syncLevel();
    const cells = this.boardCells;
    const y = this.oy, h = g.rows * cell;

    // silhouette of the playable region, expanded slightly for a lip
    const p = this.cellsPath(cells, 0, 0, -0.1, 0.3);

    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,.5)';
    ctx.shadowBlur = cell * 0.5;
    ctx.shadowOffsetY = cell * 0.14;
    const grad = ctx.createLinearGradient(0, y, 0, y + h);
    grad.addColorStop(0, '#2a3049');
    grad.addColorStop(1, '#1f2437');
    ctx.fillStyle = grad;
    ctx.fill(p);
    ctx.restore();

    ctx.save();
    ctx.clip(p);
    ctx.strokeStyle = 'rgba(255,255,255,.045)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (const [c, r] of cells) {
      const x0 = this.ox + c * cell, y0 = this.oy + r * cell;
      ctx.moveTo(x0, y0); ctx.lineTo(x0 + cell, y0);
      ctx.moveTo(x0, y0); ctx.lineTo(x0, y0 + cell);
    }
    ctx.stroke();
    ctx.restore();

    // punch enclosed holes back out, inset so they read as neat cut-outs
    for (const group of (this.holeGroups || [])) {
      const hp = this.cellsPath(group, 0, 0, 0.12, 0.22);
      ctx.save();
      ctx.fillStyle = '#12141f';
      ctx.fill(hp);
      ctx.strokeStyle = 'rgba(0,0,0,.45)';
      ctx.lineWidth = Math.max(1, cell * 0.03);
      ctx.stroke(hp);
      ctx.restore();
    }

    ctx.strokeStyle = 'rgba(255,255,255,.07)';
    ctx.lineWidth = 1.5;
    ctx.stroke(p);
  };

  /* Patches waiting to produce a block, drawn under everything else. */
  Renderer.prototype.drawSpawners = function (ctx, now) {
    const g = this.game;
    if (!g.spawners || !g.spawners.length) return;
    const pulse = 0.5 + 0.5 * Math.sin(now / 420);

    for (const sp of g.spawners) {
      if (sp.done) continue;
      const col = PALETTE[sp.color % PALETTE.length];
      const p = this.cellsPath(sp.cells, 0, 0, 0.16, 0.18);

      ctx.save();
      ctx.globalAlpha = 0.16 + pulse * 0.12;
      ctx.fillStyle = col.base;
      ctx.fill(p);
      ctx.restore();

      ctx.save();
      ctx.globalAlpha = 0.55 + pulse * 0.35;
      ctx.strokeStyle = col.base;
      ctx.lineWidth = Math.max(1.5, this.cell * 0.045);
      ctx.setLineDash([this.cell * 0.16, this.cell * 0.13]);
      ctx.lineDashOffset = -now / 55;
      ctx.stroke(p);
      ctx.restore();

      let sx = 0, sy = 0;
      for (const [c, r] of sp.cells) { sx += c; sy += r; }
      ctx.save();
      ctx.globalAlpha = 0.6 + pulse * 0.35;
      ctx.fillStyle = col.lite;
      ctx.font = 'bold ' + Math.round(this.cell * 0.42) + 'px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('+', this.ox + (sx / sp.cells.length + 0.5) * this.cell,
        this.oy + (sy / sp.cells.length + 0.5) * this.cell);
      ctx.restore();
    }
  };

  Renderer.prototype.gateRect = function (gate) {
    const cell = this.cell, t = this.band * 0.78, lip = this.cell * 0.1;
    const g = this.game;
    if (gate.side === 'top') {
      return { x: this.ox + gate.start * cell, y: this.oy - lip - t, w: gate.len * cell, h: t };
    }
    if (gate.side === 'bottom') {
      return { x: this.ox + gate.start * cell, y: this.oy + g.rows * cell + lip, w: gate.len * cell, h: t };
    }
    if (gate.side === 'left') {
      return { x: this.ox - lip - t, y: this.oy + gate.start * cell, w: t, h: gate.len * cell };
    }
    return { x: this.ox + g.cols * cell + lip, y: this.oy + gate.start * cell, w: t, h: gate.len * cell };
  };

  Renderer.prototype.drawGates = function (ctx, now) {
    const cell = this.cell;
    for (const gate of this.game.gates) {
      const col = PALETTE[gate.color % PALETTE.length];
      const q = this.gateRect(gate);
      const horiz = R.isHorizontalGate(gate.side);
      const room = gate.cap === undefined ? Infinity : gate.cap - gate.used;
      const shut = room <= 0;

      // flash state
      let flash = 0, bad = false;
      for (let i = this.flashes.length - 1; i >= 0; i--) {
        const f = this.flashes[i];
        if (f.gateId !== gate.id) continue;
        const t = (now - f.t0) / 420;
        if (t >= 1) { this.flashes.splice(i, 1); continue; }
        flash = Math.max(flash, 1 - t);
        bad = bad || f.bad;
      }

      const p = new Path2D();
      rrect(p, q.x, q.y, q.w, q.h, Math.min(q.w, q.h) * 0.42);

      ctx.save();
      if (shut) ctx.globalAlpha = 0.3;
      ctx.shadowColor = shut ? 'rgba(0,0,0,0)' : col.base + '66';
      ctx.shadowBlur = cell * (0.22 + flash * 0.6);
      const gr = horiz
        ? ctx.createLinearGradient(0, q.y, 0, q.y + q.h)
        : ctx.createLinearGradient(q.x, 0, q.x + q.w, 0);
      gr.addColorStop(0, shut ? '#6b7290' : col.lite);
      gr.addColorStop(1, shut ? '#464c66' : col.base);
      ctx.fillStyle = gr;
      ctx.fill(p);
      ctx.restore();

      if (flash > 0) {
        ctx.save();
        ctx.globalAlpha = flash * 0.85;
        ctx.fillStyle = bad ? '#ffffff' : '#ffffff';
        ctx.fill(p);
        ctx.restore();
      }

      // outward chevron
      ctx.save();
      ctx.strokeStyle = 'rgba(0,0,0,.38)';
      ctx.lineWidth = Math.max(2, cell * 0.07);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      const cx = q.x + q.w / 2, cy = q.y + q.h / 2;
      const a = Math.min(q.w, q.h) * 0.26;
      const d = R.DIR[gate.side];
      ctx.beginPath();
      if (horiz) {
        ctx.moveTo(cx - a, cy - d.dr * a * 0.55);
        ctx.lineTo(cx, cy + d.dr * a * 0.55);
        ctx.lineTo(cx + a, cy - d.dr * a * 0.55);
      } else {
        ctx.moveTo(cx - d.dc * a * 0.55, cy - a);
        ctx.lineTo(cx + d.dc * a * 0.55, cy);
        ctx.lineTo(cx - d.dc * a * 0.55, cy + a);
      }
      ctx.stroke();
      ctx.restore();

      if (this.showGlyphs) {
        ctx.save();
        ctx.fillStyle = 'rgba(0,0,0,.55)';
        ctx.font = 'bold ' + Math.round(cell * 0.3) + 'px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const ox2 = horiz ? 0 : (gate.side === 'left' ? -1 : 1) * 0;
        ctx.fillText(col.glyph, cx + ox2, cy + (horiz ? -q.h * 0.02 : 0));
        ctx.restore();
      }

      /* How many more blocks this gate will take. This is the number the
         whole puzzle now turns on, so it sits outside the gate where it stays
         readable rather than being squeezed into the bar. */
      if (room !== Infinity) {
        const out = this.band * 0.58;
        const d2 = R.DIR[gate.side];
        const bx = cx + d2.dc * out, by = cy + d2.dr * out;
        const rad = cell * 0.19;

        ctx.save();
        ctx.beginPath();
        ctx.arc(bx, by, rad, 0, Math.PI * 2);
        ctx.fillStyle = shut ? 'rgba(20,22,32,.9)' : 'rgba(12,14,22,.9)';
        ctx.fill();
        ctx.strokeStyle = shut ? 'rgba(255,255,255,.18)' : col.base;
        ctx.lineWidth = Math.max(1, cell * 0.028);
        ctx.stroke();

        ctx.fillStyle = shut ? 'rgba(255,255,255,.35)' : '#eef1fb';
        ctx.font = 'bold ' + Math.round(cell * 0.26) + 'px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(shut ? '×' : String(room), bx, by + cell * 0.01);
        ctx.restore();
      }
    }
  };

  /* A spawner buried under blocks would otherwise be invisible, and being
     ambushed by a block you had no way of knowing about is just unfair. Trace
     the covered patch faintly on top so it reads as "something is under here". */
  Renderer.prototype.drawSpawnerOverlay = function (ctx, now) {
    const g = this.game;
    if (!g.spawners || !g.spawners.length) return;
    const pulse = 0.5 + 0.5 * Math.sin(now / 420);

    for (const sp of g.spawners) {
      if (sp.done) continue;
      let covered = false;
      for (const [c, r] of sp.cells) {
        if (g.grid[r * g.cols + c] >= 0) { covered = true; break; }
      }
      if (!covered) continue;

      const col = PALETTE[sp.color % PALETTE.length];
      const p = this.cellsPath(sp.cells, 0, 0, 0.16, 0.18);
      ctx.save();
      ctx.globalAlpha = 0.3 + pulse * 0.25;
      ctx.strokeStyle = col.lite;
      ctx.lineWidth = Math.max(1.2, this.cell * 0.035);
      ctx.setLineDash([this.cell * 0.14, this.cell * 0.12]);
      ctx.lineDashOffset = -now / 55;
      ctx.stroke(p);
      ctx.restore();
    }
  };

  /* ---- silhouette ----
     Walk the boundary of the cell set into a single rectilinear loop, so a
     multi-cell block is drawn as one merged brick instead of separate rounded
     squares glued together. Drawing per-cell and stroking would leave visible
     seams down the middle of every piece. */
  function outlineLoop(cells) {
    const set = new Set();
    for (const [c, r] of cells) set.add(c + ',' + r);
    const has = (c, r) => set.has(c + ',' + r);
    const K = (x, y) => x + ',' + y;
    const next = new Map();

    /* Each cell contributes its unshared edges, traversed clockwise, which
       chains the whole union into one loop (interior stays on the right). */
    for (const [c, r] of cells) {
      if (!has(c, r - 1)) next.set(K(c, r), [c + 1, r]);
      if (!has(c + 1, r)) next.set(K(c + 1, r), [c + 1, r + 1]);
      if (!has(c, r + 1)) next.set(K(c + 1, r + 1), [c, r + 1]);
      if (!has(c - 1, r)) next.set(K(c, r + 1), [c, r]);
    }

    let s = cells[0];
    for (const cc of cells) if (cc[1] < s[1] || (cc[1] === s[1] && cc[0] < s[0])) s = cc;

    const pts = [];
    let cur = [s[0], s[1]];
    let guard = 0;
    do {
      pts.push(cur);
      const n = next.get(K(cur[0], cur[1]));
      if (!n) break;
      cur = n;
    } while ((cur[0] !== s[0] || cur[1] !== s[1]) && ++guard < 256);

    // drop collinear points so corners are only where the outline really turns
    const out = [];
    const L = pts.length;
    for (let i = 0; i < L; i++) {
      const p = pts[i], a = pts[(i - 1 + L) % L], b = pts[(i + 1) % L];
      if ((p[0] - a[0]) * (b[1] - p[1]) - (p[1] - a[1]) * (b[0] - p[0]) !== 0) out.push(p);
    }
    return out.length >= 4 ? out : pts;
  }

  function unit(x, y) {
    const m = Math.hypot(x, y) || 1;
    return [x / m, y / m];
  }

  /* Rounded, inset outline of the whole block. */
  Renderer.prototype.cellsPath = function (cells, dx, dy, shrink, radiusFactor) {
    const cell = this.cell;
    const inset = cell * (shrink === undefined ? 0.055 : shrink);
    const loop = outlineLoop(cells);
    const n = loop.length;

    const P = [];
    for (let i = 0; i < n; i++) {
      const cur = loop[i], prev = loop[(i - 1 + n) % n], nxt = loop[(i + 1) % n];
      const d1 = unit(cur[0] - prev[0], cur[1] - prev[1]);
      const d2 = unit(nxt[0] - cur[0], nxt[1] - cur[1]);
      // inward normal of a clockwise edge (dx,dy) is (-dy,dx)
      const nx = -d1[1] - d2[1], ny = d1[0] + d2[0];
      P.push([
        this.ox + cur[0] * cell + dx + nx * inset,
        this.oy + cur[1] * cell + dy + ny * inset
      ]);
    }

    let minEdge = Infinity;
    for (let i = 0; i < n; i++) {
      const a = P[i], b = P[(i + 1) % n];
      minEdge = Math.min(minEdge, Math.hypot(b[0] - a[0], b[1] - a[1]));
    }
    const r = Math.max(1, Math.min(cell * (radiusFactor === undefined ? 0.22 : radiusFactor), minEdge / 2 - 0.5));

    const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const p = new Path2D();
    const m0 = mid(P[0], P[1]);
    p.moveTo(m0[0], m0[1]);
    for (let i = 1; i <= n; i++) {
      const c = P[i % n], nx2 = P[(i + 1) % n], m = mid(c, nx2);
      p.arcTo(c[0], c[1], m[0], m[1], r);
    }
    p.closePath();
    return p;
  };

  Renderer.prototype.paintBlock = function (ctx, cells, colorIndex, dx, dy, alpha, lifted) {
    const col = PALETTE[colorIndex % PALETTE.length];
    const cell = this.cell;
    const p = this.cellsPath(cells, dx, dy);

    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const [c, r] of cells) {
      minX = Math.min(minX, c); maxX = Math.max(maxX, c);
      minY = Math.min(minY, r); maxY = Math.max(maxY, r);
    }
    const px = this.ox + minX * cell + dx, py = this.oy + minY * cell + dy;
    const pw = (maxX - minX + 1) * cell, ph = (maxY - minY + 1) * cell;

    const A = alpha === undefined ? 1 : alpha;

    // body
    ctx.save();
    ctx.globalAlpha = A;
    ctx.shadowColor = 'rgba(0,0,0,' + (lifted ? 0.55 : 0.38) + ')';
    ctx.shadowBlur = cell * (lifted ? 0.34 : 0.18);
    ctx.shadowOffsetY = cell * (lifted ? 0.14 : 0.08);
    const gr = ctx.createLinearGradient(0, py, 0, py + ph);
    gr.addColorStop(0, col.lite);
    gr.addColorStop(0.5, col.base);
    gr.addColorStop(1, col.dark);
    ctx.fillStyle = gr;
    ctx.fill(p);
    ctx.restore();

    // moulded plastic edge: light rim up-left, dark rim down-right, both
    // clipped to the silhouette so only the inner half of each stroke shows
    ctx.save();
    ctx.globalAlpha = A;
    ctx.clip(p);
    ctx.lineWidth = cell * 0.14;

    ctx.save();
    ctx.translate(cell * 0.045, cell * 0.045);
    ctx.strokeStyle = 'rgba(255,255,255,.30)';
    ctx.stroke(p);
    ctx.restore();

    ctx.save();
    ctx.translate(-cell * 0.045, -cell * 0.05);
    ctx.strokeStyle = 'rgba(0,0,0,.26)';
    ctx.stroke(p);
    ctx.restore();

    // sheen across the top
    const gl = ctx.createLinearGradient(0, py, 0, py + ph * 0.45);
    gl.addColorStop(0, 'rgba(255,255,255,.22)');
    gl.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = gl;
    ctx.fillRect(px - cell, py - cell, pw + cell * 2, ph * 0.55 + cell);
    ctx.restore();

    // one stud per cell — reads as a brick and shows how many cells it covers
    ctx.save();
    ctx.globalAlpha = A;
    const sr = cell * 0.155;
    for (const [c, r] of cells) {
      const scx = this.ox + (c + 0.5) * cell + dx;
      const scy = this.oy + (r + 0.5) * cell + dy;

      ctx.beginPath();
      ctx.arc(scx, scy + cell * 0.02, sr, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(0,0,0,.22)';
      ctx.fill();

      const sg = ctx.createLinearGradient(0, scy - sr, 0, scy + sr);
      sg.addColorStop(0, col.lite);
      sg.addColorStop(1, col.base);
      ctx.beginPath();
      ctx.arc(scx, scy, sr, 0, Math.PI * 2);
      ctx.fillStyle = sg;
      ctx.fill();

      ctx.beginPath();
      ctx.arc(scx, scy, sr, Math.PI * 1.15, Math.PI * 1.85);
      ctx.strokeStyle = 'rgba(255,255,255,.42)';
      ctx.lineWidth = Math.max(1, cell * 0.022);
      ctx.stroke();
    }
    ctx.restore();

    ctx.save();
    ctx.globalAlpha = A;
    ctx.strokeStyle = 'rgba(0,0,0,.34)';
    ctx.lineWidth = Math.max(1, cell * 0.03);
    ctx.stroke(p);
    ctx.restore();

    if (this.showGlyphs) {
      let sx = 0, sy = 0;
      for (const [c, r] of cells) { sx += c; sy += r; }
      ctx.save();
      ctx.globalAlpha = (alpha === undefined ? 1 : alpha) * 0.75;
      ctx.fillStyle = 'rgba(0,0,0,.5)';
      ctx.font = 'bold ' + Math.round(cell * 0.42) + 'px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(col.glyph,
        this.ox + (sx / cells.length + 0.5) * cell + dx,
        this.oy + (sy / cells.length + 0.5) * cell + dy);
      ctx.restore();
    }
  };

  /* Frozen block: darkened, with how many more clears it is waiting for. */
  Renderer.prototype.paintLock = function (ctx, block, dx, dy, need) {
    const cell = this.cell;
    const p = this.cellsPath(block.cells, dx, dy);

    ctx.save();
    ctx.globalAlpha = 0.52;
    ctx.fillStyle = '#0a0c15';
    ctx.fill(p);
    ctx.restore();

    ctx.save();
    ctx.clip(p);
    ctx.strokeStyle = 'rgba(255,255,255,.10)';
    ctx.lineWidth = Math.max(1, cell * 0.05);
    ctx.beginPath();
    for (let i = -3; i < 8; i++) {
      const off = i * cell * 0.34;
      ctx.moveTo(this.ox + dx + off, this.oy + dy - cell);
      ctx.lineTo(this.ox + dx + off + cell * 10, this.oy + dy + cell * 9);
    }
    ctx.stroke();
    ctx.restore();

    let sx = 0, sy = 0;
    for (const [c, r] of block.cells) { sx += c; sy += r; }
    const cx = this.ox + (sx / block.cells.length + 0.5) * cell + dx;
    const cy = this.oy + (sy / block.cells.length + 0.5) * cell + dy;
    const rad = cell * 0.28;

    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, rad, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(8,10,18,.88)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,.30)';
    ctx.lineWidth = Math.max(1, cell * 0.028);
    ctx.stroke();

    ctx.fillStyle = '#e9edff';
    ctx.font = 'bold ' + Math.round(cell * 0.3) + 'px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(need), cx, cy + cell * 0.015);
    ctx.restore();
  };

  Renderer.prototype.spawnFlash = function (block) {
    this.spawns.push({ id: block.id, t0: performance.now(), dur: 320 });
    if (this.reduceMotion) return;
    const cell = this.cell;
    for (const [c, r] of block.cells) {
      for (let i = 0; i < 5; i++) {
        const a = Math.random() * Math.PI * 2;
        const sp = 30 + Math.random() * 90;
        this.particles.push({
          x: this.ox + (c + 0.5) * cell, y: this.oy + (r + 0.5) * cell,
          vx: Math.cos(a) * sp, vy: Math.sin(a) * sp,
          size: cell * (0.07 + Math.random() * 0.1),
          color: block.color,
          life: 0, ttl: 340 + Math.random() * 220,
          rot: Math.random() * 3
        });
      }
    }
  };

  Renderer.prototype.drawBlocks = function (ctx, now) {
    const g = this.game;
    for (const b of g.blocks) {
      if (b.removed || b.pending) continue;

      let dx = 0, dy = 0, lifted = false;

      if (this.drag && this.drag.block === b) {
        dx = this.drag.rx || 0;
        dy = this.drag.ry || 0;
        lifted = true;
      }

      for (let i = this.shakes.length - 1; i >= 0; i--) {
        const s = this.shakes[i];
        const t = (now - s.t0) / 320;
        if (t >= 1) { this.shakes.splice(i, 1); continue; }
        if (s.id !== b.id) continue;
        dx += Math.sin(t * 42) * this.cell * 0.09 * (1 - t);
      }

      let alpha = 1;
      for (let i = this.spawns.length - 1; i >= 0; i--) {
        const s = this.spawns[i];
        const t = (now - s.t0) / s.dur;
        if (t >= 1) { this.spawns.splice(i, 1); continue; }
        if (s.id !== b.id) continue;
        alpha = Math.min(1, t * 1.6);
      }

      this.paintBlock(ctx, b.cells, b.color, dx, dy, alpha, lifted);

      if (g.isFrozen(b)) this.paintLock(ctx, b, dx, dy, g.locksLeft(b));
    }
  };

  Renderer.prototype.drawExits = function (ctx, now) {
    for (let i = this.exits.length - 1; i >= 0; i--) {
      const e = this.exits[i];
      const t = (now - e.t0) / e.dur;
      if (t >= 1) { this.exits.splice(i, 1); continue; }
      const k = EASE_IN(t) * 0.35 + EASE_OUT(t) * 0.65;
      const dist = (e.steps * this.cell) + this.band + this.cell * 1.5;
      const d = R.DIR[e.side];
      const alpha = t < 0.55 ? 1 : 1 - (t - 0.55) / 0.45;
      this.paintBlock(ctx, e.cells, e.color, d.dc * dist * k, d.dr * dist * k, alpha, true);
    }
  };

  Renderer.prototype.drawParticles = function (ctx, now) {
    if (!this.lastParticleTick) this.lastParticleTick = now;
    const dt = Math.min(64, now - this.lastParticleTick);
    this.lastParticleTick = now;
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.life += dt;
      if (p.life >= p.ttl) { this.particles.splice(i, 1); continue; }
      p.x += p.vx * dt / 1000;
      p.y += p.vy * dt / 1000;
      p.vy += 900 * dt / 1000;
      const a = 1 - p.life / p.ttl;
      const col = PALETTE[p.color % PALETTE.length];
      ctx.save();
      ctx.globalAlpha = a;
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot + p.life / 160);
      ctx.fillStyle = col.base;
      ctx.fillRect(-p.size / 2, -p.size / 2, p.size, p.size);
      ctx.restore();
    }
  };

  Renderer.prototype.drawHint = function (ctx, now) {
    if (!this.hint) return;
    const t = (now - this.hint.t0) / 2600;
    if (t >= 1 || this.hint.block.removed) { this.hint = null; return; }
    const pulse = 0.5 + 0.5 * Math.sin(now / 180);
    const p = this.cellsPath(this.hint.block.cells, 0, 0, 0.02);
    ctx.save();
    ctx.globalAlpha = (1 - t) * (0.55 + pulse * 0.45);
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = Math.max(2, this.cell * 0.06);
    ctx.stroke(p);
    ctx.restore();

    // arrow toward the exit
    const d = R.DIR[this.hint.side];
    let sx = 0, sy = 0;
    for (const [c, r] of this.hint.block.cells) { sx += c; sy += r; }
    const cx = this.ox + (sx / this.hint.block.cells.length + 0.5) * this.cell;
    const cy = this.oy + (sy / this.hint.block.cells.length + 0.5) * this.cell;
    const off = this.cell * (0.7 + pulse * 0.25);
    ctx.save();
    ctx.globalAlpha = (1 - t) * 0.9;
    ctx.translate(cx + d.dc * off, cy + d.dr * off);
    ctx.rotate(Math.atan2(d.dr, d.dc));
    ctx.fillStyle = '#ffffff';
    const s = this.cell * 0.2;
    ctx.beginPath();
    ctx.moveTo(s, 0); ctx.lineTo(-s * 0.7, -s * 0.8); ctx.lineTo(-s * 0.7, s * 0.8);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  };

  global.Renderer = Renderer;
  global.PALETTE = PALETTE;
})(window);
