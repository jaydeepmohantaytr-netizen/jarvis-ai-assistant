'use strict';
/* ============================================================
   ARC-REACTOR-OS visualizer.
   Drives three things from the live mic (Web Audio) + assistant state:
     • the full-screen particle field (drifts faster/brighter as you talk)
     • the arc-reactor core (scale + brightness pulse)
     • the vocal-interface waveform bars
   Exposed as window.Reactor { init(), setState(state) }.
   ============================================================ */
(function () {
  let pcanvas, pctx, W = 0, H = 0;
  let particles = [];
  const mouse = { x: -1e4, y: -1e4 };
  let core = null, bars = [];
  let state = 'idle', level = 0;
  let analyser = null, freq = null, audioCtx = null;
  const COUNT = 170;

  function resize() {
    if (!pcanvas) return;
    W = pcanvas.width = window.innerWidth;
    H = pcanvas.height = window.innerHeight;
  }
  const mk = () => ({
    x: Math.random() * (W || 800), y: Math.random() * (H || 600),
    vx: (Math.random() - 0.5) * 0.45, vy: (Math.random() - 0.5) * 0.45,
    s: Math.random() * 2 + 0.5, o: Math.random() * 0.5 + 0.2,
  });

  async function initAudio() {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { autoGainControl: false, noiseSuppression: false } });
      audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      if (audioCtx.state === 'suspended') { try { await audioCtx.resume(); } catch {} }
      const src = audioCtx.createMediaStreamSource(stream);
      analyser = audioCtx.createAnalyser();
      analyser.fftSize = 64;
      analyser.smoothingTimeConstant = 0.8;
      src.connect(analyser);
      freq = new Uint8Array(analyser.frequencyBinCount);
    } catch (e) { console.log('[reactor] mic visualizer unavailable:', e && e.message); }
  }
  function readLevel() {
    if (!analyser) return 0;
    analyser.getByteFrequencyData(freq);
    let s = 0; for (let i = 0; i < freq.length; i++) s += freq[i];
    return Math.min(1, (s / freq.length) / 110);
  }

  function frame(now) {
    requestAnimationFrame(frame);
    const speaking = state === 'speaking', listening = state === 'listening', thinking = state === 'thinking', off = state === 'off';
    level += (readLevel() - level) * 0.3;
    const breathe = 0.5 + 0.5 * Math.sin(now / 1200);
    let floor = off ? 0 : speaking ? 0.30 + 0.2 * breathe
              : thinking ? 0.20 + 0.13 * breathe
              : listening ? 0.12 : 0.05;
    const act = Math.max(level, floor);

    // particle field
    if (pctx) {
      pctx.clearRect(0, 0, W, H);
      const mult = 1 + act * 3.5;
      const hot = act > 0.55;
      pctx.fillStyle = hot ? '#a8f7ff' : '#00dddd';
      for (const p of particles) {
        p.x += p.vx * mult; p.y += p.vy * mult;
        const dx = mouse.x - p.x, dy = mouse.y - p.y, d = Math.hypot(dx, dy);
        if (d < 150) { const a = Math.atan2(dy, dx), f = (150 - d) / 150; p.x -= Math.cos(a) * f * 2; p.y -= Math.sin(a) * f * 2; }
        if (p.x < 0) p.x = W; if (p.x > W) p.x = 0; if (p.y < 0) p.y = H; if (p.y > H) p.y = 0;
        pctx.globalAlpha = Math.min(1, p.o * (0.5 + act * 1.6));
        pctx.beginPath(); pctx.arc(p.x, p.y, p.s * (1 + act * 0.9), 0, Math.PI * 2); pctx.fill();
      }
      pctx.globalAlpha = 1;
    }

    // reactor core
    if (core) {
      core.style.transform = `scale(${(1 + act * 0.18).toFixed(3)})`;
      core.style.filter = `brightness(${(1 + act * 0.7).toFixed(2)})`;
    }

    // vocal waveform bars
    for (let i = 0; i < bars.length; i++) {
      const b = analyser ? freq[(i * 2 + 1) % freq.length] / 255 : 0;
      const wob = 0.55 + 0.45 * Math.sin(now / 200 + i);
      const h = off ? 8 : 14 + Math.max(act * 62, b * 86) * wob;
      bars[i].style.height = Math.min(100, h).toFixed(0) + '%';
    }
  }

  window.Reactor = {
    init() {
      pcanvas = document.getElementById('reactorParticles');
      core = document.getElementById('reactorCore');
      const vb = document.getElementById('vocalBars');
      bars = vb ? Array.from(vb.children) : [];
      if (pcanvas) {
        pctx = pcanvas.getContext('2d');
        resize();
        window.addEventListener('resize', resize);
        for (let i = 0; i < COUNT; i++) particles.push(mk());
      }
      window.addEventListener('mousemove', (e) => { mouse.x = e.clientX; mouse.y = e.clientY; });
      window.addEventListener('click', () => { if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume(); });
      initAudio();
      requestAnimationFrame(frame);
    },
    setState(s) { state = s || 'idle'; },
  };
})();
