// RETRO CODE background: a calm field of blue dots on a tilted plane that waves slowly,
// with a small ripple near the cursor. Canvas 2D, capped at 30 fps, pauses when hidden or idle.
(function () {
  const FPS = 30, IDLE_MS = 20000;
  function start(canvas, opts) {
    opts = opts || {};
    const ctx = canvas.getContext('2d');
    let w = 0, h = 0, dpr = 1, last = 0, t = 0, running = true, lastInput = performance.now();
    const mouse = { x: -9999, y: -9999, tx: -9999, ty: -9999 };
    const ripples = [];
    function size() {
      dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      w = canvas.clientWidth; h = canvas.clientHeight;
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    function colour() {
      const cs = getComputedStyle(document.documentElement);
      return { dot: cs.getPropertyValue('--dot').trim() || '79,143,203', max: parseFloat(cs.getPropertyValue('--dot-alpha')) || 0.5 };
    }
    let col = colour();
    function frame(now) {
      if (!running) return;
      requestAnimationFrame(frame);
      if (now - last < 1000 / FPS) return;
      const dt = Math.min(0.1, (now - last) / 1000); last = now;
      const still = document.documentElement.dataset.motion === 'reduced';
      if (still) { ripples.length = 0; draw(); running = false; return; }
      t += dt;
      if (now - lastInput > IDLE_MS && !opts.neverIdle) { draw(); running = false; return; }
      mouse.x += (mouse.tx - mouse.x) * 0.12; mouse.y += (mouse.ty - mouse.y) * 0.12;
      draw();
    }
    function draw() {
      ctx.clearRect(0, 0, w, h);
      const still = document.documentElement.dataset.motion === 'reduced';
      const gap = 26, cols = Math.ceil(w / gap) + 8, rows = 46;
      const horizon = h * 0.18, cam = 560;
      for (let r = 0; r < rows; r++) {
        const z = 1 + r * 0.42;                       // depth, near rows first
        for (let c = -4; c < cols; c++) {
          const gx = (c * gap - w / 2) ;
          const wave = still ? 0 : Math.sin(gx * 0.006 + t * 0.55 + r * 0.32) * 14 + Math.sin(gx * 0.013 - t * 0.35 + r * 0.11) * 7;
          const s = cam / (cam + z * 60);               // perspective scale
          let x = w / 2 + gx * s * 1.6;
          let y = h - (h - horizon) * (1 - s) * 1.35 - wave * s;
          // cursor: gentle lift and ripple
          const dx = x - mouse.x, dy = y - mouse.y, d = Math.hypot(dx, dy);
          if (d < 170 && !still) {
            const k = 1 - d / 170;
            y -= Math.sin(d * 0.06 - t * 4) * 5 * k * k;
            x += dx / (d + 1) * 6 * k * k;
          }
          for (const rp of ripples) {
            const rd = Math.hypot(x - rp.x, y - rp.y), front = (t - rp.t) * 260;
            const band = 1 - Math.min(1, Math.abs(rd - front) / 40);
            if (band > 0) y -= band * 6 * Math.max(0, 1 - (t - rp.t) / 1.6);
          }
          if (y < horizon - 10 || x < -20 || x > w + 20) continue;
          const depthA = Math.pow(s, 1.6);
          const near = d < 170 && !still ? (1 - d / 170) * 0.35 : 0;
          const a = Math.min(1, col.max * depthA + near * col.max);
          const rad = Math.max(0.6, 2.1 * s);
          ctx.fillStyle = `rgba(${col.dot},${a.toFixed(3)})`;
          ctx.beginPath(); ctx.arc(x, y, rad, 0, Math.PI * 2); ctx.fill();
        }
      }
      while (ripples.length && t - ripples[0].t > 1.6) ripples.shift();
    }
    function wake() { if (document.documentElement.dataset.motion === 'reduced') return; lastInput = performance.now(); if (!running && !document.hidden) { running = true; last = 0; requestAnimationFrame(frame); } }
    window.addEventListener('resize', () => { size(); draw(); });
    window.addEventListener('pointermove', e => { mouse.tx = e.clientX; mouse.ty = e.clientY; if (mouse.x < -999) { mouse.x = e.clientX; mouse.y = e.clientY; } wake(); });
    window.DotField.ripple = (x, y) => { if (document.documentElement.dataset.motion !== 'reduced') { ripples.push({ x, y, t }); wake(); } };
    window.addEventListener('pointerdown', e => window.DotField.ripple(e.clientX, e.clientY));
    window.addEventListener('keydown', wake);
    document.addEventListener('visibilitychange', () => { if (document.hidden) running = false; else wake(); });
    new MutationObserver(() => { col = colour(); draw(); wake(); }).observe(document.documentElement, { attributes: true });
    size(); requestAnimationFrame(frame);
  }
  window.DotField = { start };
})();
