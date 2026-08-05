/* Deterministic RNG so that "level N" is always the exact same puzzle,
   on every device, without shipping any level data. */
(function (global) {
  'use strict';

  function makeRNG(seed) {
    let a = (seed >>> 0) || 0x9e3779b9;
    const rng = {
      next() {
        a = (a + 0x6d2b79f5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      },
      int(n) { return Math.floor(rng.next() * n); },
      range(lo, hi) { return lo + rng.int(hi - lo + 1); },
      pick(arr) { return arr[rng.int(arr.length)]; },
      chance(p) { return rng.next() < p; },
      shuffle(arr) {
        for (let i = arr.length - 1; i > 0; i--) {
          const j = rng.int(i + 1);
          const t = arr[i]; arr[i] = arr[j]; arr[j] = t;
        }
        return arr;
      },
      /* Pick an index from 0..n-1, biased toward the high end.
         power 1 = uniform-ish, higher = stronger bias to the last entries. */
      biasedIndex(n, power) {
        let total = 0;
        const w = new Array(n);
        for (let i = 0; i < n; i++) { w[i] = Math.pow(i + 1, power); total += w[i]; }
        let r = rng.next() * total;
        for (let i = 0; i < n; i++) { r -= w[i]; if (r <= 0) return i; }
        return n - 1;
      }
    };
    return rng;
  }

  /* Mix a level number into a well-spread seed so neighbouring levels
     don't produce suspiciously similar boards. */
  function seedForLevel(level, salt) {
    let h = (level * 2654435761) ^ ((salt || 0) * 40503);
    h = Math.imul(h ^ (h >>> 16), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    return (h ^ (h >>> 16)) >>> 0;
  }

  global.RNG = { makeRNG, seedForLevel };
})(window);
