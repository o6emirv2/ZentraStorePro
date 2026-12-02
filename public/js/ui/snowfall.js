// Winter mode: soft snow falling over the home page background.
//
// Two layers give the snow depth. Most flakes fall on a canvas behind the page content
// (between the page background and the panels, the same layering the offline pages use
// for their snow). A sparse veil of tiny, faint flakes falls in front of the content so
// the snowfall stays visible where the panels cover the background; it sits below the
// header, the menus and every dialog, and never takes a click. Flakes are soft round
// sprites that fall a little briskly with a gentle sway and a slowly turning wind. The
// loop pauses while the tab is hidden or a dialog covers the page, and adapts the flake
// count to the viewport and to a slow device.
//
// Visitors who ask for reduced motion (system setting or the store's own display
// setting) still see winter mode, as a still snowy scene drawn once: no motion at all.

const LAYERS = [
  { plane: 'back', share: 0.38, radius: [1.0, 1.8], speed: [48, 74], alpha: [0.36, 0.6], sway: 10 },
  { plane: 'back', share: 0.25, radius: [1.7, 2.8], speed: [72, 104], alpha: [0.52, 0.8], sway: 16 },
  { plane: 'back', share: 0.12, radius: [2.6, 4.0], speed: [98, 138], alpha: [0.64, 0.94], sway: 24 },
  { plane: 'front', share: 0.25, radius: [1.0, 2.2], speed: [86, 130], alpha: [0.3, 0.6], sway: 18 },
];
// Behind the content; in front of it but below the header (1200), the bottom menu
// (1100), search suggestions (80) and dialogs (2000).
const PLANES = { back: '-1', front: '60' };
const SPRITE = 64;
const FADE_MS = 900;
let active = null;

const between = ([min, max]) => min + Math.random() * (max - min);

function reducedMotion() {
  return document.documentElement.dataset.motion === 'reduce'
    || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
}

// A white disc that fades out at the edge: drawn scaled, it gives every flake a soft rim.
function sprite() {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = SPRITE;
  const context = canvas.getContext('2d');
  const gradient = context.createRadialGradient(SPRITE / 2, SPRITE / 2, 0, SPRITE / 2, SPRITE / 2, SPRITE / 2);
  gradient.addColorStop(0, 'rgba(255,255,255,1)');
  gradient.addColorStop(0.38, 'rgba(244,249,255,0.92)');
  gradient.addColorStop(0.72, 'rgba(226,238,255,0.32)');
  gradient.addColorStop(1, 'rgba(226,238,255,0)');
  context.fillStyle = gradient;
  context.fillRect(0, 0, SPRITE, SPRITE);
  return canvas;
}

function pickLayer() {
  let pick = Math.random();
  for (const layer of LAYERS) {
    if (pick < layer.share) return layer;
    pick -= layer.share;
  }
  return LAYERS[0];
}

function flake(width, height, layer, anywhere) {
  return {
    layer,
    x: Math.random() * width,
    y: anywhere ? Math.random() * height : -Math.random() * height * 0.25 - 8,
    radius: between(layer.radius),
    speed: between(layer.speed),
    alpha: between(layer.alpha),
    phase: Math.random() * Math.PI * 2,
    swing: 0.6 + Math.random() * 0.9,
  };
}

function surface(plane, still) {
  const canvas = document.createElement('canvas');
  canvas.className = 'snowfall';
  canvas.setAttribute('aria-hidden', 'true');
  canvas.dataset.snowfall = plane;
  canvas.dataset.snowfallMode = still ? 'still' : 'falling';
  // The falling snow fades in and out; the still scene simply appears and goes.
  canvas.style.cssText = `position:fixed;inset:0;width:100%;height:100%;z-index:${PLANES[plane]};pointer-events:none;display:block;opacity:${still ? 1 : 0}${still ? '' : `;transition:opacity ${FADE_MS}ms ease`}`;
  return { canvas, context: canvas.getContext('2d', { alpha: true }) };
}

function start() {
  if (active || typeof document === 'undefined') return;
  const still = reducedMotion();
  const planes = { back: surface('back', still), front: surface('front', still) };
  if (!planes.back.context || !planes.front.context) return;
  const image = sprite();
  const lowPower = (navigator.hardwareConcurrency || 8) <= 4 || (navigator.deviceMemory || 8) <= 4;
  const state = { flakes: [], width: 0, height: 0, frame: 0, last: 0, time: 0, slow: 0, scale: lowPower ? 0.6 : 1 };

  const target = () => Math.round(Math.min(170, Math.max(48, (state.width * state.height) / 7000)) * state.scale);
  const fill = (anywhere) => {
    const count = target();
    state.flakes.length = Math.min(state.flakes.length, count);
    while (state.flakes.length < count) state.flakes.push(flake(state.width, state.height, pickLayer(), anywhere));
  };
  const paint = () => {
    for (const { context } of Object.values(planes)) context.clearRect(0, 0, state.width, state.height);
    for (const item of state.flakes) {
      const size = item.radius * 4;
      const { context } = planes[item.layer.plane];
      context.globalAlpha = item.alpha;
      context.drawImage(image, item.x - size / 2, item.y - size / 2, size, size);
    }
    for (const { context } of Object.values(planes)) context.globalAlpha = 1;
  };
  const resize = () => {
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    state.width = window.innerWidth;
    state.height = window.innerHeight;
    for (const { canvas, context } of Object.values(planes)) {
      canvas.width = Math.round(state.width * ratio);
      canvas.height = Math.round(state.height * ratio);
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
    }
    fill(true);
    if (still) paint();
  };
  const draw = (now) => {
    state.frame = requestAnimationFrame(draw);
    const delta = state.last ? Math.min(0.05, (now - state.last) / 1000) : 0;
    state.last = now;
    state.time += delta;
    // A device that cannot keep up gets fewer flakes instead of a stuttering page.
    state.slow = delta > 0.034 ? state.slow + 1 : Math.max(0, state.slow - 1);
    if (state.slow > 90 && state.scale > 0.35) { state.scale *= 0.7; state.slow = 0; fill(false); }
    const wind = Math.sin(state.time / 9) * 14 + Math.sin(state.time / 3.7) * 4;
    for (const item of state.flakes) {
      item.y += item.speed * delta;
      item.x += (wind * (0.4 + item.layer.sway / 40) + Math.sin(state.time * item.swing + item.phase) * item.layer.sway) * delta;
      if (item.y - item.radius * 3 > state.height) Object.assign(item, flake(state.width, state.height, item.layer, false));
      if (item.x < -12) item.x += state.width + 24; else if (item.x > state.width + 12) item.x -= state.width + 24;
    }
    paint();
  };
  // Hidden tab or a dialog covering the page: nothing to see, so nothing is drawn.
  const covered = () => document.documentElement.classList.contains('app-dialog-open');
  const visibility = () => {
    cancelAnimationFrame(state.frame);
    state.last = 0;
    if (!still && !document.hidden && !covered()) state.frame = requestAnimationFrame(draw);
  };
  const dialogs = new MutationObserver(visibility);
  // A changed motion preference switches between the falling and the still snow.
  const motion = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  const motionChange = () => { if (reducedMotion() !== still) { stop(); start(); } };

  // The page's own stacking context keeps the back layer above the page background.
  document.body.style.isolation = 'isolate';
  document.body.prepend(planes.back.canvas);
  document.body.append(planes.front.canvas);
  resize();
  window.addEventListener('resize', resize, { passive: true });
  motion?.addEventListener?.('change', motionChange);
  if (!still) {
    document.addEventListener('visibilitychange', visibility);
    dialogs.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    visibility();
    // The snow drifts in instead of appearing at once.
    requestAnimationFrame(() => { for (const { canvas } of Object.values(planes)) canvas.style.opacity = '1'; });
  }
  active = () => {
    window.removeEventListener('resize', resize);
    document.removeEventListener('visibilitychange', visibility);
    dialogs.disconnect();
    motion?.removeEventListener?.('change', motionChange);
    for (const { canvas } of Object.values(planes)) canvas.style.opacity = '0';
    setTimeout(() => {
      cancelAnimationFrame(state.frame);
      for (const { canvas } of Object.values(planes)) canvas.remove();
      if (!document.querySelector('canvas[data-snowfall]')) document.body.style.isolation = '';
    }, still ? 0 : FADE_MS);
  };
}

function stop() {
  const cleanup = active;
  active = null;
  cleanup?.();
}

export function setSnowfall(enabled) {
  if (enabled) start(); else stop();
  return Boolean(active);
}
