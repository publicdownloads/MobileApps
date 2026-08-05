/* Wiring: input, HUD, overlays, persistence, main loop. */
(function (global) {
  'use strict';

  const R = global.Rules;
  const $ = sel => document.querySelector(sel);

  const SAVE_KEY = 'blockout.save.v2';
  const DEFAULT_SAVE = {
    current: 1,
    maxLevel: 1,
    best: {},
    settings: { sound: true, haptics: true, glyphs: false, motion: false, tap: true }
  };

  let save = loadSave();
  const game = new global.Game();
  const canvas = $('#board');
  const renderer = new global.Renderer(canvas, game);

  let levelCache = new Map();
  let winPending = false;
  let toastTimer = 0;
  let quietSpawns = true;      // no fanfare for spawners already open at load

  game.onSpawn = function (blocks) {
    if (quietSpawns) return;
    for (const b of blocks) renderer.spawnFlash(b);
    if (save.settings.sound) global.Sound.spawn();
    haptic(15);
    toast(blocks.length > 1
      ? blocks.length + ' new blocks appeared'
      : 'A new block appeared');
  };

  /* ---------------- persistence ---------------- */

  function loadSave() {
    try {
      const raw = localStorage.getItem(SAVE_KEY);
      if (!raw) return JSON.parse(JSON.stringify(DEFAULT_SAVE));
      const s = JSON.parse(raw);
      return Object.assign(JSON.parse(JSON.stringify(DEFAULT_SAVE)), s, {
        settings: Object.assign({}, DEFAULT_SAVE.settings, s.settings || {})
      });
    } catch (e) {
      return JSON.parse(JSON.stringify(DEFAULT_SAVE));
    }
  }

  function persist() {
    try { localStorage.setItem(SAVE_KEY, JSON.stringify(save)); } catch (e) { /* private mode */ }
  }

  /* ---------------- helpers ---------------- */

  function fmtTime(ms) {
    const s = Math.max(0, Math.floor(ms / 1000));
    return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  }

  /* Browsers refuse (and log a console error for) vibrate calls made before
     the user has touched the page at all. */
  let userHasTouched = false;
  document.addEventListener('pointerdown', () => { userHasTouched = true; }, true);

  function haptic(ms) {
    if (!save.settings.haptics || !userHasTouched) return;
    if (navigator.vibrate) { try { navigator.vibrate(ms); } catch (e) {} }
  }

  function toast(msg) {
    const el = $('#toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 1600);
  }

  function getLevel(n) {
    if (!levelCache.has(n)) {
      levelCache.set(n, global.Generator.generateLevel(n));
      if (levelCache.size > 24) levelCache.delete(levelCache.keys().next().value);
    }
    return levelCache.get(n);
  }

  /* Generating a level searches a batch of candidates for the hardest one,
     which costs a couple of hundred milliseconds. Build the next one while
     the player is busy with this one so that never lands on a transition. */
  function prefetch(n) {
    if (levelCache.has(n)) return;
    const idle = global.requestIdleCallback || (fn => setTimeout(fn, 1500));
    idle(() => { try { getLevel(n); } catch (e) { /* generated on demand instead */ } });
  }

  /* ---------------- level lifecycle ---------------- */

  function loadLevel(n) {
    n = Math.max(1, Math.min(999, n | 0));
    save.current = n;
    persist();

    quietSpawns = true;
    game.load(getLevel(n));
    quietSpawns = false;
    renderer.drag = null;
    renderer.exits.length = 0;
    renderer.particles.length = 0;
    renderer.shakes.length = 0;
    renderer.flashes.length = 0;
    renderer.spawns.length = 0;
    renderer.hint = null;
    renderer.syncLevel();
    winPending = false;

    $('#level-num').textContent = n;
    fitCanvas();
    updateHud();
    game.start();
    prefetch(n + 1);
  }

  function updateHud() {
    $('#blocks-left').textContent = game.remaining();
    $('#btn-undo').disabled = game.history.length === 0;
  }

  function starsFor(ms, par) {
    const s = ms / 1000;
    if (s <= par) return 3;
    if (s <= par * 1.7) return 2;
    return 1;
  }

  function finishLevel() {
    const n = save.current;
    const ms = game.time();
    const par = game.level.par;
    const stars = starsFor(ms, par);

    const prev = save.best[n];
    const isBest = !prev || ms < prev.ms;
    if (isBest) save.best[n] = { ms, stars };
    else save.best[n].stars = Math.max(save.best[n].stars, stars);
    save.maxLevel = Math.max(save.maxLevel, n + 1);
    persist();

    $('#win-time').textContent = fmtTime(ms);
    $('#win-best').textContent = fmtTime(save.best[n].ms);
    $('#win-par').textContent = fmtTime(par * 1000);
    const starEls = $('#win-stars').children;
    for (let i = 0; i < starEls.length; i++) starEls[i].classList.toggle('on', i < stars);

    $('#overlay-win').classList.remove('hidden');
    if (save.settings.sound) global.Sound.win();
    haptic([12, 60, 18]);
  }

  /* ---------------- moves ---------------- */

  function doExit(block, side, gate, path) {
    renderer.animateExit(block, side, gate);   // reads the grid, so before removal
    game.removeBlock(block, gate, path);
    renderer.flashGate(gate, false);
    renderer.hint = null;
    if (save.settings.sound) global.Sound.exit(block.color);
    haptic(11);
    updateHud();
    if (game.won) { winPending = true; return; }

    /* Capacity means a wrong choice can genuinely dead-end the board. Say so
       straight away rather than letting the player flail. */
    const stranded = game.strandedColor();
    if (stranded >= 0) toast('No gate room left for that colour — undo or restart');
  }

  function rejectPull(block, side) {
    const blame = game.blameFor(block, side);
    renderer.shake(block);
    if (save.settings.sound) global.Sound.reject();
    haptic(22);
    if (!blame) return;
    if (blame.reason === 'locked') {
      toast('Locked — clear ' + blame.need + ' more block' + (blame.need === 1 ? '' : 's'));
    } else if (blame.reason === 'misaligned' && blame.gate) {
      renderer.flashGate(blame.gate, true);
      toast('That gate is too narrow for this block');
    } else if (blame.reason === 'no-gate') {
      const near = game.gates.filter(g => g.side === side);
      if (near.length) renderer.flashGate(near[0], true);
    }
  }

  /* ---------------- input ---------------- */

  let pointerId = null;

  function localPoint(ev) {
    const r = canvas.getBoundingClientRect();
    return [ev.clientX - r.left, ev.clientY - r.top];
  }

  let lastStepSound = 0;

  function stepSound() {
    const now = performance.now();
    if (now - lastStepSound < 90) return;
    lastStepSound = now;
    if (save.settings.sound) global.Sound.slide();
    haptic(5);
  }

  canvas.addEventListener('pointerdown', ev => {
    if (pointerId !== null || game.won || !$('#overlay-menu').classList.contains('hidden')) return;
    global.Sound.unlock();
    const [x, y] = localPoint(ev);
    const block = renderer.blockAtPoint(x, y);
    if (!block) return;

    if (game.isFrozen(block)) {
      renderer.shake(block);
      if (save.settings.sound) global.Sound.reject();
      haptic(20);
      const need = game.locksLeft(block);
      toast('Locked — clear ' + need + ' more block' + (need === 1 ? '' : 's'));
      return;
    }

    pointerId = ev.pointerId;
    // Capture keeps the drag alive if the finger leaves the canvas. It can
    // throw for pointers the browser no longer tracks; the drag still works.
    try { canvas.setPointerCapture(pointerId); } catch (e) { /* not fatal */ }
    renderer.drag = {
      block, x0: x, y0: y,
      curC: 0, curR: 0,      // whole cells actually travelled so far
      rx: 0, ry: 0,          // sub-cell lag, purely visual
      path: [],              // every single-cell step, for undo
      moved: false, releasing: false
    };
    if (save.settings.sound) global.Sound.pick();
  });

  /* Follow the finger in both axes at once. Each frame we work out which cell
     the pointer is asking for and walk the block towards it one cell at a
     time, preferring whichever axis is further off and falling back to the
     other when that one is blocked — which is what lets a block round a
     corner in a single continuous drag. */
  canvas.addEventListener('pointermove', ev => {
    const d = renderer.drag;
    if (!d || ev.pointerId !== pointerId || d.releasing) return;

    const cell = renderer.cell;
    const [x, y] = localPoint(ev);
    const dx = x - d.x0, dy = y - d.y0;

    if (!d.moved) {
      if (Math.hypot(dx, dy) < cell * 0.16) return;
      d.moved = true;
    }

    const wantC = Math.round(dx / cell);
    const wantR = Math.round(dy / cell);

    let guard = 0;
    let stepped = false;
    while ((d.curC !== wantC || d.curR !== wantR) && guard++ < 40) {
      const remC = wantC - d.curC, remR = wantR - d.curR;
      const horizFirst = Math.abs(remC) >= Math.abs(remR);
      const order = horizFirst ? [remC && 'h', remR && 'v'] : [remR && 'v', remC && 'h'];

      let ok = false;
      for (const axis of order) {
        if (!axis) continue;
        const side = axis === 'h'
          ? (wantC - d.curC > 0 ? 'right' : 'left')
          : (wantR - d.curR > 0 ? 'bottom' : 'top');
        if (!game.stepBlock(d.block, side)) continue;
        if (axis === 'h') d.curC += (wantC - d.curC > 0 ? 1 : -1);
        else d.curR += (wantR - d.curR > 0 ? 1 : -1);
        d.path.push(side);
        ok = true;
        stepped = true;
        break;
      }
      if (!ok) break;
    }
    if (stepped) stepSound();

    /* Still pulling further than the block can travel: if that direction is a
       gate it fits, this is the player dragging it off the board. */
    const remC = wantC - d.curC, remR = wantR - d.curR;
    let wish = null;
    if (Math.abs(remC) >= Math.abs(remR)) {
      if (remC) wish = remC > 0 ? 'right' : 'left';
      else if (remR) wish = remR > 0 ? 'bottom' : 'top';
    } else {
      wish = remR > 0 ? 'bottom' : 'top';
    }

    if (wish) {
      const probe = game.probe(d.block, wish);
      if (probe.canExit) {
        const block = d.block, path = d.path;
        renderer.drag = null;
        releasePointer();
        doExit(block, wish, probe.gate, path);
        updateHud();
        if (game.won) winPending = true;
        return;
      }
      if (!d.flashed && probe.clear) {
        d.flashed = true;
        rejectPull(d.block, wish);
      }
    }

    // sub-cell lag so the block tracks the finger instead of snapping
    const lag = cell * 0.34;
    d.rx = Math.max(-lag, Math.min(lag, dx - d.curC * cell));
    d.ry = Math.max(-lag, Math.min(lag, dy - d.curR * cell));
  });

  function releasePointer() {
    if (pointerId !== null) {
      try { canvas.releasePointerCapture(pointerId); } catch (e) {}
      pointerId = null;
    }
  }

  function endDrag(ev) {
    const d = renderer.drag;
    if (!d || (ev && ev.pointerId !== pointerId)) return;
    releasePointer();

    if (!d.moved) {
      // tap
      const exits = game.exits(d.block);
      renderer.drag = null;
      if (exits.length === 1 && save.settings.tap) {
        doExit(d.block, exits[0].side, exits[0].gate, null);
        updateHud();
        if (game.won) winPending = true;
      } else if (exits.length > 1) {
        toast('Drag it toward the gate you want');
      } else {
        renderer.shake(d.block);
        if (save.settings.sound) global.Sound.reject();
        haptic(18);
      }
      return;
    }

    // The block already moved cell by cell during the drag; close the entry.
    if (d.path.length) {
      game.commitPath(d.block, d.path);
      renderer.hint = null;
      haptic(7);
      updateHud();
    }

    d.releasing = true;
    d.releaseAt = performance.now();
    d.releaseRX = d.rx;
    d.releaseRY = d.ry;
  }

  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);

  /* ---------------- buttons ---------------- */

  $('#btn-undo').addEventListener('click', () => {
    if (renderer.busy() || game.won) return;
    const b = game.undo();
    if (!b) return;
    renderer.hint = null;
    if (save.settings.sound) global.Sound.undo();
    haptic(9);
    updateHud();
  });

  $('#btn-hint').addEventListener('click', () => {
    if (game.won) return;
    const h = game.hint();
    if (!h) { toast('No single move helps here — try undo'); return; }
    game.hintsUsed++;
    renderer.setHint(h.block, h.side);
    if (save.settings.sound) global.Sound.hint();
    toast(h.t === 'exit' ? 'This one can leave now' : 'Slide this one out of the way');
  });

  $('#btn-restart').addEventListener('click', () => {
    quietSpawns = true;
    game.restart();
    quietSpawns = false;
    renderer.drag = null;
    renderer.hint = null;
    renderer.exits.length = 0;
    updateHud();
  });

  $('#btn-next').addEventListener('click', () => {
    $('#overlay-win').classList.add('hidden');
    loadLevel(save.current + 1);
  });

  $('#btn-replay').addEventListener('click', () => {
    $('#overlay-win').classList.add('hidden');
    loadLevel(save.current);
  });

  /* ---------------- menu ---------------- */

  function openMenu() {
    game.pause();
    buildLevelGrid();
    $('#jump-input').value = save.current;
    $('#overlay-menu').classList.remove('hidden');
  }

  function closeMenu() {
    $('#overlay-menu').classList.add('hidden');
    if (!game.won) game.start();
  }

  $('#btn-menu').addEventListener('click', openMenu);
  $('#btn-close-menu').addEventListener('click', closeMenu);

  document.querySelectorAll('.tab').forEach(tab => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('.tab').forEach(t => t.classList.toggle('active', t === tab));
      document.querySelectorAll('.tab-body').forEach(b => {
        b.classList.toggle('hidden', b.dataset.body !== tab.dataset.tab);
      });
    });
  });

  function buildLevelGrid() {
    const grid = $('#level-grid');
    grid.innerHTML = '';
    const top = Math.max(20, save.maxLevel + 9);
    for (let n = 1; n <= top; n++) {
      const b = document.createElement('button');
      b.textContent = n;
      if (n === save.current) b.classList.add('current');
      else if (save.best[n]) b.classList.add('done');
      b.addEventListener('click', () => { closeMenu(); loadLevel(n); });
      grid.appendChild(b);
    }
  }

  $('#btn-jump').addEventListener('click', () => {
    const n = parseInt($('#jump-input').value, 10);
    if (!n || n < 1) return;
    closeMenu();
    loadLevel(n);
  });

  /* settings */
  function bindToggle(id, key, apply) {
    const el = $(id);
    el.checked = !!save.settings[key];
    apply(el.checked);
    el.addEventListener('change', () => {
      save.settings[key] = el.checked;
      persist();
      apply(el.checked);
    });
  }

  bindToggle('#set-sound', 'sound', v => global.Sound.setEnabled(v));
  bindToggle('#set-haptics', 'haptics', () => {});
  bindToggle('#set-glyphs', 'glyphs', v => { renderer.showGlyphs = v; });
  bindToggle('#set-motion', 'motion', v => { renderer.reduceMotion = v; });
  bindToggle('#set-tap', 'tap', () => {});

  $('#btn-reset').addEventListener('click', () => {
    save = JSON.parse(JSON.stringify(DEFAULT_SAVE));
    persist();
    closeMenu();
    loadLevel(1);
    toast('Progress reset');
  });

  /* ---------------- keyboard (desktop convenience) ---------------- */

  document.addEventListener('keydown', ev => {
    if (ev.metaKey || ev.ctrlKey) return;
    const k = ev.key.toLowerCase();
    if (k === 'u') $('#btn-undo').click();
    else if (k === 'h') $('#btn-hint').click();
    else if (k === 'r') $('#btn-restart').click();
    else if (k === 'escape') {
      if ($('#overlay-menu').classList.contains('hidden')) openMenu(); else closeMenu();
    } else if (k === 'enter' && !$('#overlay-win').classList.contains('hidden')) {
      $('#btn-next').click();
    }
  });

  /* ---------------- layout + loop ---------------- */

  function fitCanvas() {
    const stage = document.querySelector('.stage');
    const r = stage.getBoundingClientRect();
    renderer.resize(r.width, r.height);
  }

  if (global.ResizeObserver) {
    new ResizeObserver(fitCanvas).observe(document.querySelector('.stage'));
  }
  global.addEventListener('resize', fitCanvas);
  global.addEventListener('orientationchange', () => setTimeout(fitCanvas, 120));

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) game.pause();
    else if (!game.won && $('#overlay-menu').classList.contains('hidden')) game.start();
  });

  function loop() {
    const now = performance.now();

    // ease the sub-cell lag back to zero once the finger lifts
    const d = renderer.drag;
    if (d && d.releasing) {
      const t = (now - d.releaseAt) / 140;
      if (t >= 1) {
        renderer.drag = null;
      } else {
        const k = (1 - t) * (1 - t);
        d.rx = d.releaseRX * k;
        d.ry = d.releaseRY * k;
      }
    }

    $('#timer').textContent = fmtTime(game.time());
    renderer.draw();

    if (winPending && !renderer.busy()) {
      winPending = false;
      finishLevel();
    }
    requestAnimationFrame(loop);
  }

  /* ---------------- go ---------------- */

  document.addEventListener('gesturestart', e => e.preventDefault());
  canvas.addEventListener('contextmenu', e => e.preventDefault());

  /* Offline support for the installed app. Service workers only run on https
     or localhost, so this is a no-op when the file is opened straight off a
     LAN address or from disk — the game still works, it just is not
     installable there. */
  if ('serviceWorker' in navigator &&
      (location.protocol === 'https:' || location.hostname === 'localhost')) {
    global.addEventListener('load', () => {
      navigator.serviceWorker.register('sw.js').catch(() => { /* fine without it */ });
    });
  }

  loadLevel(save.current || 1);
  requestAnimationFrame(loop);
  global.__blockout = { game, renderer, save, loadLevel, Generator: global.Generator };
})(window);
