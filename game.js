// Gift Drop: fly the sleigh over a snowy town and drop gifts down the chimneys.
(() => {
'use strict';

// ---------- canvas & scaling ----------
const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
const VIEW_H = 960;            // logical height; logical width follows the screen's aspect ratio
const GY = 880;                // top of the snowy ground
const SY = 270;                // sleigh height
const G = 1900;                // gravity for falling gifts
const DROP_VY = 120;           // small downward toss when a gift is dropped
const MAX_HEARTS = 3;
const SAVE_KEY = 'giftdrop.save.v1';

let W = 540, H = VIEW_H, scale = 1, dpr = 1;
function resize() {
  dpr = Math.min(window.devicePixelRatio || 1, 2);
  const cw = window.innerWidth, ch = window.innerHeight;
  canvas.width = Math.max(1, Math.round(cw * dpr));
  canvas.height = Math.max(1, Math.round(ch * dpr));
  scale = canvas.height / VIEW_H;
  W = canvas.width / scale;
  H = VIEW_H;
}
window.addEventListener('resize', resize);
resize();

const rand = (a, b) => a + Math.random() * (b - a);
const lerp = (a, b, t) => a + (b - a) * t;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const SLX = () => clamp(W * 0.24, 100, 340);   // sleigh's screen x

// ---------- save ----------
const save = { best: 0, coins: 0, muted: false, skins: ['classic'], skin: 'classic', runs: 0 };
function loadSave() {
  try { const raw = Portal.getItem(SAVE_KEY); if (raw) Object.assign(save, JSON.parse(raw)); } catch (e) { /* fresh save */ }
  if (!Array.isArray(save.skins) || !save.skins.includes('classic')) save.skins = ['classic'];
  if (!SKINS.some(s => s.id === save.skin && save.skins.includes(s.id))) save.skin = 'classic';
}
function writeSave() { Portal.setItem(SAVE_KEY, JSON.stringify(save)); }

// ---------- skins (sleigh colours) ----------
// hue < 0 means "aurora": the colour cycles over time.
const SKINS = [
  { id: 'classic',  name: 'Classic',   price: 0,   body: '#d62d2d', trim: '#ffd54a' },
  { id: 'pine',     name: 'Evergreen', price: 60,  body: '#1f9d55', trim: '#f4e7c5' },
  { id: 'frost',    name: 'Frost',     price: 120, body: '#5fb8f0', trim: '#ffffff', sparkle: true },
  { id: 'candy',    name: 'Candy',     price: 200, body: '#f4f4f4', trim: '#e0303a', stripes: true },
  { id: 'royal',    name: 'Royal',     price: 300, body: '#7b4ae2', trim: '#ffd54a' },
  { id: 'midnight', name: 'Midnight',  price: 420, body: '#1c2044', trim: '#7fe7ff', glow: true },
  { id: 'gold',     name: 'Gold',      price: 600, body: '#f2c335', trim: '#fff6c8', sparkle: true },
  { id: 'aurora',   name: 'Aurora',    price: 850, body: null, trim: '#ffffff', hue: -1 },
];
const skinById = id => SKINS.find(s => s.id === id) || SKINS[0];
const skinBody = sk => sk.hue < 0 ? `hsl(${(S.t * 90) % 360},75%,55%)` : sk.body;

// ---------- sound ----------
// Synthesized in code. The Playgama build plays the same sounds from recorded mp3 files instead
// (Playgama rejects code-generated sound): see SFX_COUNT and tools/sfx.html.
let adActive = false;
// files that ship next to game.js (src/ while developing, the build folder after build.mjs)
const ASSET_BASE = (document.currentScript && document.currentScript.src) || location.href;
// background music: "Joy to the World", US Air Force Band Concert Band (public domain, US government work,
// Wikimedia Commons), one verse cut to a 28.7 s loop
const MUSIC_FILE = 'joy-to-the-world.mp3', MUSIC_VOL = 0.25;

const Sound = {
  ac: null, master: null,
  music: null, musicSrc: null, musicGain: null, musicStart: 0,   // music: decoded loop
  useFiles: false, files: null,   // files: name -> AudioBuffer
  unlock() {
    if (this.ac) { if (this.ac.state === 'suspended') this.ac.resume(); return; }
    try {
      this.ac = new (window.AudioContext || window.webkitAudioContext)();
      this.master = this.ac.createGain();
      this.master.connect(this.ac.destination);
      this.apply();
      this.loadFiles();
      this.loadMusic();
    } catch (e) { this.ac = null; }
  },
  loadFiles() {
    if (!this.useFiles || !this.ac || this.files) return;
    this.files = {};
    for (const name of sfxFileNames()) {
      fetch(`sfx/${name}.mp3`).then(r => r.arrayBuffer())
        .then(b => new Promise((ok, bad) => this.ac.decodeAudioData(b, ok, bad)))
        .then(buf => { this.files[name] = buf; })
        .catch(e => console.warn('[sound] missing', name, e));
    }
  },
  loadMusic() {
    fetch(new URL(MUSIC_FILE, ASSET_BASE)).then(r => { if (!r.ok) throw new Error(r.status); return r.arrayBuffer(); })
      .then(b => new Promise((ok, bad) => this.ac.decodeAudioData(b, ok, bad)))
      .then(buf => {
        // mp3 decoders may add a little silence in front: loop from the first real sample
        const d = buf.getChannelData(0);
        let i = 0;
        while (i < d.length && Math.abs(d[i]) < 1e-4) i++;
        this.musicStart = Math.min(i / buf.sampleRate, 0.1);
        this.music = buf;
      })
      .catch(e => console.warn('[sound] music missing', e));
  },
  // music plays during a round; it goes quiet with everything else through the master gain
  startMusic() {
    if (!this.music || this.musicSrc) return;
    const t = this.ac.currentTime, s = this.ac.createBufferSource(), g = this.ac.createGain();
    s.buffer = this.music; s.loop = true;
    s.loopStart = this.musicStart; s.loopEnd = this.music.duration;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(MUSIC_VOL, t + 0.6);
    s.connect(g); g.connect(this.master);
    s.start(t, this.musicStart);
    this.musicSrc = s; this.musicGain = g;
  },
  stopMusic(fade = 0.8) {
    const s = this.musicSrc, g = this.musicGain;
    if (!s) return;
    this.musicSrc = null; this.musicGain = null;
    const t = this.ac.currentTime;
    g.gain.cancelScheduledValues(t);
    g.gain.setValueAtTime(Math.max(g.gain.value, 0.0001), t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + fade);
    s.stop(t + fade + 0.05);
  },
  sample(name) {
    const b = this.files && this.files[name];
    if (!b || this.silent()) return;
    const s = this.ac.createBufferSource();
    s.buffer = b; s.connect(this.master); s.start();
  },
  silent() { return save.muted || adActive || Portal.portalMuted || Portal.platformPaused || document.hidden; },
  apply() { if (this.master) this.master.gain.value = this.silent() ? 0 : 0.5; },
  tone(f, dur = 0.12, type = 'sine', vol = 0.3, f2 = 0, delay = 0) {
    if (!this.ac || this.silent()) return;
    const t = this.ac.currentTime + delay;
    const o = this.ac.createOscillator(), g = this.ac.createGain();
    o.type = type;
    o.frequency.setValueAtTime(f, t);
    if (f2) o.frequency.exponentialRampToValueAtTime(f2, t + dur);
    g.gain.setValueAtTime(0.0001, this.ac.currentTime);
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    o.connect(g); g.connect(this.master);
    o.start(t); o.stop(t + dur + 0.02);
  },
  bell(f, vol = 0.22, delay = 0) {   // two partials make a soft bell
    this.tone(f, 0.5, 'sine', vol, 0, delay);
    this.tone(f * 2.76, 0.25, 'sine', vol * 0.35, 0, delay);
  },
};
const SCALE = [0, 2, 4, 7, 9, 12, 14, 16, 19, 21, 24];
const note = n => 523 * Math.pow(2, SCALE[Math.min(n, SCALE.length - 1)] / 12);
// Each recipe takes a variant index i (0 .. SFX_COUNT[name]-1); sfxPick maps a game value to it.
const synth = {
  drop: () => Sound.tone(700, 0.18, 'triangle', 0.14, 320),
  deliver: i => Sound.bell(note(i)),
  perfect: i => { Sound.bell(note(i)); Sound.bell(note(i) * 1.5, 0.18, 0.08); },
  golden: () => [0, 2, 4, 7].forEach((s, i) => Sound.bell(note(s), 0.2, i * 0.07)),
  miss: () => Sound.tone(150, 0.22, 'square', 0.12, 80),
  hurt: () => Sound.tone(300, 0.35, 'sawtooth', 0.16, 110),
  die: () => Sound.tone(330, 0.7, 'sawtooth', 0.2, 55),
  coin: () => { Sound.tone(1320, 0.07, 'square', 0.08); Sound.tone(1760, 0.1, 'square', 0.07, 0, 0.06); },
  click: () => Sound.tone(700, 0.05, 'triangle', 0.15),
  buy: () => [660, 990, 1320].forEach((f, i) => Sound.tone(f, i === 2 ? 0.16 : 0.08, 'square', 0.11, 0, i * 0.08)),
  nope: () => Sound.tone(180, 0.15, 'square', 0.12),
};
const SFX_COUNT = { deliver: 5, perfect: SCALE.length };   // others: 1
const sfxPick = { deliver: n => n % 5, perfect: n => Math.min(n, SCALE.length - 1) };
const sfxFileNames = () => Object.keys(synth).flatMap(k => Array.from({ length: SFX_COUNT[k] || 1 }, (_, i) => k + i));
const sfx = {};
for (const name of Object.keys(synth)) {
  sfx[name] = (n = 0) => {
    const i = sfxPick[name] ? sfxPick[name](n) : 0;
    if (Sound.useFiles) Sound.sample(name + i); else synth[name](i);
  };
}

// ---------- scenery ----------
const bgStars = Array.from({ length: 110 }, () => ({ x: Math.random(), y: Math.random() * 520, s: Math.random() < 0.15 ? 2.2 : 1.2, tw: rand(0, 6.28) }));
const flakes = Array.from({ length: 140 }, () => ({ x: Math.random(), y: Math.random() * VIEW_H, r: rand(1.2, 3.4), v: rand(40, 110), ph: rand(0, 6.28) }));
const hill = (x, a, b, c) => Math.sin(x * a) * 26 + Math.sin(x * b + 1.7) * 18 + Math.sin(x * c + 4.1) * 10;
const WALLS = ['#b5523b', '#3f6fa8', '#4f8a5b', '#c9a76b', '#8a4f7d', '#c07a3d', '#5d6b8a'];

// ---------- state ----------
const S = {
  mode: 'title',          // title | play | dead | shop
  t: 0, score: 0, delivered: 0, runCoins: 0, hearts: MAX_HEARTS,
  camX: 0, speed: 220, houses: [], gifts: [], parts: [], texts: [], smoke: [],
  shake: 0, deadT: 0, cool: 0, hurtT: 0,
  continued: false, newBest: false, busy: false,
  streak: 0, prevMode: 'title', shopMsg: '', shopMsgT: 0, bob: 0,
};
let houseCount = 0;

function difficulty() { return clamp(S.delivered / 50, 0, 1); }
const sleighX = () => S.camX + SLX();

function makeHouse(x) {
  const d = difficulty();
  const idx = houseCount++;
  const w = rand(150, 240);
  const top = idx < 2 ? rand(640, 700) : rand(lerp(600, 520, d), lerp(710, 770, d));
  const roofH = rand(60, 95);
  const h = { idx, x, w, top, roofH, wall: WALLS[Math.floor(Math.random() * WALLS.length)],
    delivered: false, penalized: false, golden: idx > 4 && Math.random() < 0.12, lights: Math.random() < 0.6,
    lightHue: Math.floor(rand(0, 4)), win: Math.random() < 0.5 ? 2 : 3 };
  const cw = lerp(84, 48, d) * rand(0.95, 1.08);
  const side = Math.random() < 0.5 ? -1 : 1;
  const cx = x + w / 2 + side * w * rand(0.16, 0.3);
  // the chimney always pokes above the roof peak, so a well-timed gift can't clip the roof on the way
  h.chim = { x: cx, w: cw, top: Math.min(roofY(h, cx) - 42, top - roofH - 16) };
  return h;
}
function roofY(h, xx) {
  const half = h.w / 2 + 12;
  return h.top - h.roofH * clamp(1 - Math.abs(xx - (h.x + h.w / 2)) / half, 0, 1);
}

function ensureHouses() {
  for (;;) {
    const last = S.houses[S.houses.length - 1];
    const end = last ? last.x + last.w : S.camX + Math.min(W + 80, SLX() + 640);   // first house soon, even on wide screens
    if (last && end > S.camX + W + 400) break;
    const d = difficulty();
    const gap = last ? rand(lerp(150, 70, d), lerp(330, 210, d)) : 0;
    S.houses.push(makeHouse(end + gap));
  }
  S.houses = S.houses.filter(h => h.x + h.w > S.camX - 120);
}

function newRun() {
  S.houses = []; S.gifts = []; S.parts = []; S.texts = []; S.smoke = [];
  houseCount = 0;
  S.score = 0; S.delivered = 0; S.runCoins = 0; S.hearts = MAX_HEARTS; S.continued = false; S.newBest = false;
  S.streak = 0; S.cool = 0; S.hurtT = 0;
  S.camX = 0; S.speed = 220 * clamp(W / 720, 0.72, 1);
  ensureHouses();
}

// ---------- effects ----------
function burst(x, y, hue, n, spd = 260, light = 65) {
  for (let i = 0; i < n; i++) {
    const a = rand(0, 6.28), v = rand(spd * 0.3, spd);
    S.parts.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 60, life: rand(0.4, 0.9), max: 0.9, hue, light, size: rand(2, 5), g: 300 });
  }
}
function floatText(x, y, txt, color = '#fff', size = 30) { S.texts.push({ x, y, txt, color, size, life: 1 }); }

// ---------- actions ----------
function startPlay() {
  S.mode = 'play';
  Portal.gameplayStart();
}

const GIFT_COLS = [['#e53950', '#ffd54a'], ['#2fa15a', '#ff6b6b'], ['#3b7ddb', '#ffffff'], ['#a35be0', '#7ff0c0'], ['#f08a24', '#2a6fd6']];
function drop() {
  if (S.cool > 0 || S.gifts.length >= 2) return;
  const c = GIFT_COLS[Math.floor(Math.random() * GIFT_COLS.length)];
  S.gifts.push({ x: sleighX() - 6, y: SY + 26, vx: S.speed, vy: DROP_VY, rot: rand(-0.3, 0.3), vr: rand(-3, 3), box: c[0], ribbon: c[1] });
  S.cool = 0.18;
  sfx.drop();
}

function press() {
  if (S.mode === 'title') startPlay();
  else if (S.mode === 'play') drop();
  else if (S.mode === 'dead' && S.deadT > 0.7) doRetry();
}

// where a gift dropped right now would cross the chimney top of house h (world x)
function landingX(h) {
  const D = h.chim.top - (SY + 26);
  if (D <= 0) return Infinity;
  const t = (-DROP_VY + Math.sqrt(DROP_VY * DROP_VY + 2 * G * D)) / G;
  return sleighX() - 6 + S.speed * t;
}
function wouldHit(h) { return Math.abs(landingX(h) - h.chim.x) <= h.chim.w / 2 - 8; }
// the next chimney a gift dropped now could still reach
const nextHouse = () => S.houses.find(h => !h.delivered && !h.penalized && landingX(h) <= h.chim.x + h.chim.w / 2 - 8);

function deliver(g, h) {
  h.delivered = true;
  const off = Math.abs(g.x - h.chim.x);
  const perfect = off <= h.chim.w * 0.2;
  S.streak = perfect ? S.streak + 1 : 0;
  S.delivered++;
  const before = S.score;
  let pts = 1 + (perfect ? 1 : 0) + (h.golden ? 2 : 0);
  S.score += pts;
  let cookies = 1 + (perfect ? 1 : 0) + (h.golden ? 3 : 0);
  save.coins += cookies; S.runCoins += cookies;
  const ty = h.chim.top - 30;
  if (h.golden) { floatText(h.chim.x, ty - 36, 'GOLDEN +3', '#ffd54a'); sfx.golden(); }
  if (perfect) { floatText(h.chim.x, ty, S.streak > 1 ? `PERFECT x${S.streak}` : 'PERFECT +2', '#8ff', 30); if (!h.golden) sfx.perfect(S.streak); }
  else { floatText(h.chim.x, ty, '+1'); if (!h.golden) sfx.deliver(S.delivered); }
  if (S.streak >= 3) { save.coins++; S.runCoins++; }
  burst(h.chim.x, h.chim.top, h.golden ? 48 : 50, perfect ? 30 : 16, perfect ? 300 : 200, 70);
  h.flash = 0.6;
  if (Math.floor(S.score / 10) > Math.floor(before / 10)) {
    Portal.happy();
    floatText(h.chim.x, ty - 76, `${Math.floor(S.score / 10) * 10}!`, '#7cf', 40);
  }
}

function hurt(x, y, label) {
  S.hearts--; S.streak = 0; S.hurtT = 0.5; S.shake = 0.25;
  floatText(x, y, label, '#ff8a8a');
  sfx.hurt();
  if (S.hearts <= 0) die();
}

function missGift(g) {
  burst(g.x, g.y, 0, 14, 200, 92);   // snow puff
  sfx.miss();
  if (S.mode !== 'play') return;
  // a missed gift counts against the closest house still waiting, so one house never costs two hearts
  let best = null, bd = Infinity;
  for (const h of S.houses) {
    if (h.delivered || h.penalized) continue;
    const dd = Math.abs(h.chim.x - g.x);
    if (dd < bd) { bd = dd; best = h; }
  }
  if (best && bd < 400) best.penalized = true;
  hurt(g.x, g.y - 40, 'Missed!');
}

function die() {
  S.mode = 'dead'; S.deadT = 0; S.shake = 0.45;
  Sound.stopMusic();
  sfx.die();
  Portal.gameplayStop();
  save.runs++;
  if (S.score > save.best) { save.best = S.score; S.newBest = true; }
  writeSave();
}

async function doContinue() {
  if (S.busy || S.continued) return;
  S.busy = true;
  const ok = await Portal.rewarded();
  S.busy = false;
  if (!ok) { S.shopMsg = 'No ad available right now'; S.shopMsgT = 2.5; return; }
  S.continued = true;
  S.hearts = 2; S.gifts = [];
  // houses right in front of the sleigh would be unfair: let them go
  for (const h of S.houses) if (h.chim.x < sleighX() + 260 && !h.delivered) h.penalized = true;
  floatText(sleighX() + 120, SY - 60, 'Second chance!', '#8f8');
  startPlay();
}

async function doRetry() {
  if (S.busy) return;
  S.busy = true;
  await Portal.midgame();
  S.busy = false;
  newRun();
  S.mode = 'title';   // the next tap starts play, same as the first run
}

// ---------- update ----------
function update(dt) {
  S.t += dt;
  const d = difficulty();
  // narrow (portrait) screens show less of what's coming, so the sleigh flies slower there
  const target = S.mode === 'dead' ? 70 : lerp(220, 390, d) * clamp(W / 720, 0.72, 1);
  S.speed = lerp(S.speed, target, 1 - Math.exp(-dt * 1.5));
  S.camX += S.speed * dt;
  S.cool = Math.max(0, S.cool - dt);
  S.hurtT = Math.max(0, S.hurtT - dt);
  ensureHouses();

  // gifts
  for (const g of S.gifts) {
    const py = g.y;
    g.vy += G * dt; g.x += g.vx * dt; g.y += g.vy * dt; g.rot += g.vr * dt;
    for (const h of S.houses) {
      const c = h.chim;
      if (Math.abs(g.x - c.x) <= c.w / 2 + 10 && py < c.top && g.y >= c.top) {
        g.dead = true;
        if (!h.delivered && Math.abs(g.x - c.x) <= c.w / 2 - 4) deliver(g, h);
        else { g.y = c.top; missGift(g); }
        break;
      }
      if (g.x > h.x - 12 && g.x < h.x + h.w + 12 && g.y >= roofY(h, g.x)) { g.dead = true; g.y = roofY(h, g.x); missGift(g); break; }
    }
    if (!g.dead && g.y >= GY) { g.dead = true; g.y = GY; missGift(g); }
  }
  S.gifts = S.gifts.filter(g => !g.dead);

  // a house that slides behind the sleigh without a gift costs a heart
  if (S.mode === 'play') {
    Sound.startMusic();   // no-op until the file has loaded, or while it already plays
    for (const h of S.houses) {
      if (!h.delivered && !h.penalized && h.chim.x + h.chim.w / 2 < sleighX() - 30) {
        h.penalized = true;
        hurt(h.chim.x, h.chim.top - 30, 'No gift!');
        if (S.mode !== 'play') break;
      }
    }
  } else if (S.mode === 'title') {
    for (const h of S.houses) if (h.chim.x < sleighX() + 40) h.penalized = true;
  }
  if (S.mode === 'dead') S.deadT += dt;

  // chimney smoke from happy houses, sleigh sparkle trail
  for (const h of S.houses) {
    if (h.flash) h.flash = Math.max(0, h.flash - dt);
    if (h.delivered && Math.random() < dt * 6) S.smoke.push({ x: h.chim.x + rand(-6, 6), y: h.chim.top - 6, r: rand(8, 13), life: 1.6 });
  }
  for (const s of S.smoke) { s.y -= 34 * dt; s.x -= 10 * dt; s.r += 7 * dt; s.life -= dt; }
  S.smoke = S.smoke.filter(s => s.life > 0);
  const sk = skinById(save.skin);
  if (S.mode !== 'dead' && Math.random() < dt * 40) {
    S.parts.push({ x: sleighX() - 70 + rand(-6, 6), y: SY + 30 + rand(-6, 6), vx: -S.speed * 0.2 + rand(-20, 20), vy: rand(-15, 25),
      life: 0.6, max: 0.6, hue: sk.sparkle ? 200 : 48, light: 75, size: rand(1.5, 3.5), g: 0, spark: sk.sparkle && Math.random() < 0.4 });
  }

  const damp = Math.pow(0.96, dt * 60);
  for (const p of S.parts) { p.vy += p.g * dt; p.x += p.vx * dt; p.y += p.vy * dt; p.vx *= damp; p.vy *= damp; p.life -= dt; }
  S.parts = S.parts.filter(p => p.life > 0);
  for (const t of S.texts) { t.y -= 40 * dt; t.life -= dt * 0.9; }
  S.texts = S.texts.filter(t => t.life > 0);
  for (const f of flakes) { f.y += f.v * dt; if (f.y > H + 5) { f.y = -5; f.x = Math.random(); } }
  if (S.shopMsgT > 0) S.shopMsgT -= dt;
  S.shake = Math.max(0, S.shake - dt);
}

// ---------- drawing helpers ----------
let buttons = [];
function rr(x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}
function text(str, x, y, size, color = '#fff', align = 'center', weight = '800') {
  ctx.font = `${weight} ${size}px system-ui, -apple-system, "Segoe UI", sans-serif`;
  ctx.textAlign = align; ctx.textBaseline = 'middle';
  ctx.fillStyle = color; ctx.fillText(str, x, y);
}
function button(x, y, w, h, label, color, cb, size = 30) {
  rr(x, y + 6, w, h, 18); ctx.fillStyle = 'rgba(0,0,0,0.35)'; ctx.fill();
  rr(x, y, w, h, 18); ctx.fillStyle = color; ctx.fill();
  text(label, x + w / 2, y + h / 2 + 1, size);
  buttons.push({ x, y, w, h, cb });
}
function cookie(x, y, r) {
  ctx.fillStyle = '#c98a45'; ctx.beginPath(); ctx.arc(x, y, r, 0, 6.283); ctx.fill();
  ctx.fillStyle = '#e0a862'; ctx.beginPath(); ctx.arc(x - r * 0.15, y - r * 0.15, r * 0.78, 0, 6.283); ctx.fill();
  ctx.fillStyle = '#4a2a14';
  [[-0.35, -0.3], [0.3, -0.1], [-0.05, 0.35], [0.35, 0.4], [-0.45, 0.2]].forEach(([a, b]) => { ctx.beginPath(); ctx.arc(x + a * r, y + b * r, r * 0.13, 0, 6.283); ctx.fill(); });
}
function heart(x, y, s, full) {
  ctx.beginPath();
  ctx.moveTo(x, y + s * 0.35);
  ctx.bezierCurveTo(x - s * 1.1, y - s * 0.35, x - s * 0.5, y - s * 1.05, x, y - s * 0.45);
  ctx.bezierCurveTo(x + s * 0.5, y - s * 1.05, x + s * 1.1, y - s * 0.35, x, y + s * 0.35);
  ctx.closePath();
  ctx.fillStyle = full ? '#ff4d6a' : 'rgba(255,255,255,0.18)'; ctx.fill();
}
function starPath(x, y, R, a) {
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const rad = i % 2 ? R * 0.45 : R, ang = a + i * Math.PI / 5 - Math.PI / 2;
    ctx.lineTo(x + Math.cos(ang) * rad, y + Math.sin(ang) * rad);
  }
  ctx.closePath();
}

// ---------- render ----------
function render() {
  buttons = [];
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  const g = ctx.createLinearGradient(0, 0, 0, canvas.height);
  g.addColorStop(0, '#070b26'); g.addColorStop(0.6, '#1a2a5e'); g.addColorStop(1, '#3a4f86');
  ctx.fillStyle = g; ctx.fillRect(0, 0, canvas.width, canvas.height);

  const sh = S.shake * 18;
  ctx.setTransform(scale, 0, 0, scale, rand(-sh, sh) * scale, rand(-sh, sh) * scale);
  drawSky();
  drawWorld();
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  drawSnow();
  if (S.mode === 'cover') return;   // tools/media.html: scenery only, for store art
  drawTutorial();
  drawHUD();
  if (S.hurtT > 0) { ctx.fillStyle = `rgba(255,60,80,${S.hurtT * 0.35})`; ctx.fillRect(0, 0, W, H); }
  if (S.mode === 'title') drawTitle();
  if (S.mode === 'dead' && S.deadT > 0.7) drawGameOver();
  if (S.mode === 'shop') { buttons = []; drawShop(); }
  if (adActive) { ctx.fillStyle = 'rgba(0,0,0,0.6)'; ctx.fillRect(0, 0, W, H); text('Ad playing…', W / 2, H / 2, 32); }
  else if (S.busy) { ctx.fillStyle = 'rgba(0,0,0,0.45)'; ctx.fillRect(0, 0, W, H); text('Loading ad…', W / 2, H / 2, 32); }
}

function drawSky() {
  for (const s of bgStars) {
    ctx.globalAlpha = 0.4 + 0.4 * Math.sin(S.t * 2 + s.tw);
    ctx.fillStyle = '#dfe8ff';
    ctx.fillRect(s.x * W, s.y, s.s, s.s);
  }
  ctx.globalAlpha = 1;
  // moon
  // keep the moon clear of the title on phones and on store covers
  const mx = W * (S.mode === 'cover' ? 0.9 : 0.78), my = S.mode === 'cover' || W < 600 ? 360 : 130;
  const mg = ctx.createRadialGradient(mx, my, 20, mx, my, 150);
  mg.addColorStop(0, 'rgba(255,250,220,0.35)'); mg.addColorStop(1, 'rgba(255,250,220,0)');
  ctx.fillStyle = mg; ctx.beginPath(); ctx.arc(mx, my, 150, 0, 6.283); ctx.fill();
  ctx.fillStyle = '#fff8dc'; ctx.beginPath(); ctx.arc(mx, my, 46, 0, 6.283); ctx.fill();
  ctx.fillStyle = 'rgba(200,190,150,0.35)';
  [[-14, -10, 9], [12, 8, 7], [-4, 18, 5]].forEach(([a, b, r]) => { ctx.beginPath(); ctx.arc(mx + a, my + b, r, 0, 6.283); ctx.fill(); });
  // two layers of snowy hills
  [[0.12, 640, '#24356a', 0.004, 0.011, 0.023], [0.3, 730, '#2c4178', 0.006, 0.014, 0.031]].forEach(([par, base, col, a, b, c]) => {
    const off = S.camX * par;
    ctx.fillStyle = col; ctx.beginPath(); ctx.moveTo(0, H);
    for (let x = 0; x <= W + 20; x += 20) ctx.lineTo(x, base + hill(x + off, a, b, c));
    ctx.lineTo(W + 20, H); ctx.closePath(); ctx.fill();
  });
  // distant pine trees on the near hill
  const off = S.camX * 0.3;
  ctx.fillStyle = '#1b2a55';
  const step = 90, first = Math.floor(off / step) * step;
  for (let wx = first; wx < off + W + step; wx += step) {
    const seed = Math.sin(wx * 12.9898) * 43758.5453, r = seed - Math.floor(seed);
    if (r < 0.45) continue;
    const x = wx - off + r * 40, y = 730 + hill(x + off, 0.006, 0.014, 0.031) + 4, s = 0.7 + r * 0.6;
    ctx.beginPath(); ctx.moveTo(x, y - 70 * s); ctx.lineTo(x + 24 * s, y); ctx.lineTo(x - 24 * s, y); ctx.closePath(); ctx.fill();
  }
}

function drawWorld() {
  const X = x => x - S.camX;
  // ground
  const gg = ctx.createLinearGradient(0, GY, 0, H);
  gg.addColorStop(0, '#f1f6ff'); gg.addColorStop(1, '#c7d6f2');
  ctx.fillStyle = gg; ctx.fillRect(-20, GY, W + 40, H - GY + 20);

  // drop guide (first runs): highlight the chimney a gift dropped now would reach
  const guide = S.mode === 'play' && (save.best < 5 || S.score < 3);
  const nh = guide ? nextHouse() : null;
  const hitNow = nh && wouldHit(nh);

  for (const h of S.houses) {
    const hx = X(h.x);
    if (hx > W + 40 || hx + h.w < -40) continue;
    drawHouse(h, hx, h === nh, hitNow);
  }

  // smoke
  for (const s of S.smoke) {
    ctx.globalAlpha = clamp(s.life / 1.6, 0, 1) * 0.35;
    ctx.fillStyle = '#d9e2f5'; ctx.beginPath(); ctx.arc(X(s.x), s.y, s.r, 0, 6.283); ctx.fill();
  }
  ctx.globalAlpha = 1;

  if (guide) {
    ctx.fillStyle = hitNow ? 'rgba(140,255,170,0.9)' : 'rgba(255,255,255,0.35)';
    for (let y = SY + 50; y < GY; y += 22) { ctx.beginPath(); ctx.arc(SLX() - 6, y, 2.6, 0, 6.283); ctx.fill(); }
  }

  // gifts
  for (const g of S.gifts) drawGift(X(g.x), g.y, g.rot, g.box, g.ribbon, g.k || 1);

  // particles
  ctx.globalCompositeOperation = 'lighter';
  for (const p of S.parts) {
    ctx.globalAlpha = clamp(p.life / p.max, 0, 1);
    const px = X(p.x);
    if (p.spark) { ctx.fillStyle = '#fff'; ctx.fillRect(px - 1, p.y - p.size, 2, p.size * 2); ctx.fillRect(px - p.size, p.y - 1, p.size * 2, 2); continue; }
    ctx.fillStyle = `hsl(${p.hue},90%,${p.light}%)`;
    ctx.beginPath(); ctx.arc(px, p.y, p.size, 0, 6.283); ctx.fill();
  }
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';

  // sleigh
  const bob = Math.sin(S.t * 3) * 6;
  if (S.mode !== 'dead' || S.deadT < 0.01) drawSleigh(SLX(), SY + bob, skinById(save.skin), 1);
  else drawSleigh(SLX() + S.deadT * 60, SY + bob - S.deadT * 30, skinById(save.skin), 1);

  for (const t of S.texts) {
    ctx.globalAlpha = clamp(t.life * 1.5, 0, 1);
    ctx.save(); ctx.shadowColor = 'rgba(0,0,0,0.6)'; ctx.shadowBlur = 8;
    text(t.txt, X(t.x), t.y, t.size, t.color);
    ctx.restore();
  }
  ctx.globalAlpha = 1;
}

function drawHouse(h, hx, isNext, hitNow) {
  const c = h.chim, cx = c.x - S.camX;
  // chimney (drawn first so the roof covers its base)
  const cb = roofY(h, c.x) + 20;
  ctx.fillStyle = '#8d3b2b'; ctx.fillRect(cx - c.w / 2 + 4, c.top, c.w - 8, cb - c.top);
  ctx.fillStyle = 'rgba(0,0,0,0.18)';
  for (let y = c.top + 10; y < cb; y += 14) ctx.fillRect(cx - c.w / 2 + 4, y, c.w - 8, 2);
  // chimney cap + opening
  ctx.fillStyle = '#6f2c20'; rr(cx - c.w / 2, c.top - 4, c.w, 14, 4); ctx.fill();
  ctx.fillStyle = '#1a0f0c'; ctx.fillRect(cx - c.w / 2 + 8, c.top - 3, c.w - 16, 5);
  ctx.fillStyle = '#fbfdff'; rr(cx - c.w / 2 - 2, c.top - 9, 14, 8, 4); ctx.fill(); rr(cx + c.w / 2 - 12, c.top - 9, 14, 8, 4); ctx.fill();

  // wall
  const wy = h.top, wh = GY - h.top;
  ctx.fillStyle = h.wall; ctx.fillRect(hx, wy, h.w, wh);
  ctx.fillStyle = 'rgba(0,0,0,0.12)'; ctx.fillRect(hx + h.w * 0.62, wy, h.w * 0.38, wh);
  // windows
  const lit = h.delivered ? '#ffe28a' : '#f7c85a';
  const cols = h.win, ww = 30, wsp = (h.w - cols * ww) / (cols + 1);
  for (let row = 0; row < 3; row++) {
    const y = wy + 34 + row * 70;
    if (y + 44 > GY - 70) break;
    for (let i = 0; i < cols; i++) {
      const x = hx + wsp + i * (ww + wsp);
      ctx.fillStyle = (i + row + h.idx) % 3 === 0 && !h.delivered ? '#22305a' : lit; ctx.fillRect(x, y, ww, 38);
      ctx.fillStyle = 'rgba(70,40,20,0.8)'; ctx.fillRect(x + ww / 2 - 1.5, y, 3, 38); ctx.fillRect(x, y + 17, ww, 3);
      ctx.fillStyle = '#fbfdff'; ctx.fillRect(x - 3, y + 36, ww + 6, 5);
    }
  }
  // door with wreath
  const dx = hx + h.w * 0.5 - 18;
  ctx.fillStyle = '#5a3320'; rr(dx, GY - 66, 36, 66, 8); ctx.fill();
  ctx.strokeStyle = '#2f8a46'; ctx.lineWidth = 5; ctx.beginPath(); ctx.arc(dx + 18, GY - 44, 9, 0, 6.283); ctx.stroke();
  ctx.fillStyle = '#e53950'; ctx.beginPath(); ctx.arc(dx + 18, GY - 34, 3, 0, 6.283); ctx.fill();
  // roof with snow
  const half = h.w / 2 + 12, mid = hx + h.w / 2;
  ctx.fillStyle = '#3a2a3a';
  ctx.beginPath(); ctx.moveTo(mid - half, wy + 4); ctx.lineTo(mid, wy - h.roofH); ctx.lineTo(mid + half, wy + 4); ctx.closePath(); ctx.fill();
  ctx.fillStyle = '#fbfdff';
  ctx.beginPath(); ctx.moveTo(mid - half - 4, wy + 4); ctx.lineTo(mid, wy - h.roofH - 6); ctx.lineTo(mid + half + 4, wy + 4);
  ctx.lineTo(mid + half - 6, wy + 10); ctx.lineTo(mid, wy - h.roofH + 10); ctx.lineTo(mid - half + 6, wy + 10); ctx.closePath(); ctx.fill();
  // string lights along the eaves
  if (h.lights) {
    const hues = [0, 120, 48, 210];
    for (let i = 0; i <= 8; i++) {
      const t = i / 8, x = mid - half + t * half * 2, y = wy + 14 + Math.sin(t * Math.PI * 4) * 3;
      const on = Math.sin(S.t * 4 + i * 1.3 + h.idx) > -0.3;
      ctx.fillStyle = `hsl(${hues[(i + h.lightHue) % 4]},90%,${on ? 62 : 35}%)`;
      ctx.beginPath(); ctx.arc(x, y, 4, 0, 6.283); ctx.fill();
    }
  }
  // golden house: a star floating over its chimney
  if (h.golden && !h.delivered) {
    const gy = c.top - 44 + Math.sin(S.t * 3) * 4;
    const gl = ctx.createRadialGradient(cx, gy, 2, cx, gy, 34);
    gl.addColorStop(0, 'rgba(255,213,74,0.6)'); gl.addColorStop(1, 'rgba(255,213,74,0)');
    ctx.fillStyle = gl; ctx.beginPath(); ctx.arc(cx, gy, 34, 0, 6.283); ctx.fill();
    starPath(cx, gy, 17, S.t * 0.6); ctx.fillStyle = '#ffd54a'; ctx.fill();
  }
  // guide highlight on the next chimney
  if (isNext) {
    const k = (S.t * 1.6) % 1;
    ctx.strokeStyle = hitNow ? 'rgba(140,255,170,0.95)' : `rgba(255,230,120,${0.9 * (1 - k)})`;
    ctx.lineWidth = 4;
    rr(cx - c.w / 2 - 8 - k * 6, c.top - 16 - k * 6, c.w + 16 + k * 12, 30 + k * 12, 10); ctx.stroke();
  }
  if (h.flash) {
    ctx.globalAlpha = h.flash;
    const fg = ctx.createRadialGradient(cx, c.top, 4, cx, c.top, 80);
    fg.addColorStop(0, 'rgba(255,240,170,0.9)'); fg.addColorStop(1, 'rgba(255,240,170,0)');
    ctx.fillStyle = fg; ctx.beginPath(); ctx.arc(cx, c.top, 80, 0, 6.283); ctx.fill();
    ctx.globalAlpha = 1;
  }
}

function drawGift(x, y, rot, box, ribbon, k) {
  ctx.save(); ctx.translate(x, y); ctx.rotate(rot); ctx.scale(k, k);
  ctx.fillStyle = box; rr(-12, -11, 24, 22, 3); ctx.fill();
  ctx.fillStyle = 'rgba(0,0,0,0.15)'; ctx.fillRect(2, -11, 10, 22);
  ctx.fillStyle = ribbon; ctx.fillRect(-2.5, -11, 5, 22); ctx.fillRect(-12, -2.5, 24, 5);
  ctx.beginPath(); ctx.ellipse(-5, -14, 5, 3.5, -0.5, 0, 6.283); ctx.ellipse(5, -14, 5, 3.5, 0.5, 0, 6.283); ctx.fill();
  ctx.restore();
}

// sleigh facing right with one reindeer pulling; (x, y) is the sleigh's sack
function drawSleigh(x, y, sk, k) {
  ctx.save(); ctx.translate(x, y); ctx.scale(k, k);
  const body = skinBody(sk);
  if (sk.glow) {
    const gl = ctx.createRadialGradient(0, 10, 10, 0, 10, 90);
    gl.addColorStop(0, 'rgba(127,231,255,0.35)'); gl.addColorStop(1, 'rgba(127,231,255,0)');
    ctx.fillStyle = gl; ctx.beginPath(); ctx.arc(0, 10, 90, 0, 6.283); ctx.fill();
  }
  // reindeer
  const leg = Math.sin(S.t * 10) * 6;
  ctx.strokeStyle = '#6b4226'; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(38, 14); ctx.lineTo(92, 4); ctx.stroke();
  ctx.fillStyle = '#8a5a34';
  ctx.beginPath(); ctx.ellipse(112, 6, 26, 13, 0, 0, 6.283); ctx.fill();                       // body
  ctx.strokeStyle = '#6b4226'; ctx.lineWidth = 5; ctx.lineCap = 'round';
  ctx.beginPath(); ctx.moveTo(98, 14); ctx.lineTo(92 - leg, 32); ctx.moveTo(124, 14); ctx.lineTo(132 + leg, 30); ctx.stroke();
  ctx.fillStyle = '#8a5a34';
  ctx.beginPath(); ctx.moveTo(126, 0); ctx.lineTo(138, -18); ctx.lineTo(146, -14); ctx.lineTo(136, 4); ctx.closePath(); ctx.fill(); // neck
  ctx.beginPath(); ctx.ellipse(146, -20, 11, 8, 0.3, 0, 6.283); ctx.fill();                   // head
  ctx.fillStyle = '#3a2416'; ctx.beginPath(); ctx.arc(156, -17, 3, 0, 6.283); ctx.fill();     // nose
  ctx.fillStyle = '#111'; ctx.beginPath(); ctx.arc(147, -23, 1.8, 0, 6.283); ctx.fill();      // eye
  ctx.strokeStyle = '#d8c39a'; ctx.lineWidth = 3;
  ctx.beginPath(); ctx.moveTo(141, -26); ctx.lineTo(136, -40); ctx.lineTo(130, -44); ctx.moveTo(136, -40); ctx.lineTo(140, -48);
  ctx.moveTo(145, -27); ctx.lineTo(146, -42); ctx.lineTo(152, -48); ctx.stroke();
  ctx.fillStyle = sk.trim; ctx.beginPath(); ctx.arc(126, 8, 4, 0, 6.283); ctx.fill();         // bell
  // sack
  ctx.fillStyle = '#9b6b3e'; ctx.beginPath(); ctx.ellipse(-26, -8, 26, 22, -0.2, 0, 6.283); ctx.fill();
  drawGift(-20, -30, 0.2, '#2fa15a', '#ffd54a', 0.7);
  // rider
  ctx.fillStyle = '#c62f2f'; rr(-2, -26, 30, 30, 10); ctx.fill();
  ctx.fillStyle = '#f2c9a0'; ctx.beginPath(); ctx.arc(14, -34, 10, 0, 6.283); ctx.fill();
  ctx.fillStyle = '#ffffff'; ctx.beginPath(); ctx.arc(16, -27, 8, 0, Math.PI); ctx.fill();
  ctx.fillStyle = '#c62f2f'; ctx.beginPath(); ctx.moveTo(4, -38); ctx.lineTo(24, -40); ctx.lineTo(4, -56); ctx.closePath(); ctx.fill();
  ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(4, -56, 4, 0, 6.283); ctx.fill(); rr(2, -42, 24, 6, 3); ctx.fill();
  // sleigh body
  ctx.fillStyle = body;
  ctx.beginPath(); ctx.moveTo(-58, -6); ctx.quadraticCurveTo(-62, 22, -40, 24); ctx.lineTo(30, 24);
  ctx.quadraticCurveTo(46, 22, 44, 2); ctx.lineTo(30, 4); ctx.lineTo(24, 10); ctx.lineTo(-40, 10); ctx.quadraticCurveTo(-48, 6, -46, -6); ctx.closePath(); ctx.fill();
  if (sk.stripes) {
    ctx.save(); ctx.clip();
    ctx.fillStyle = sk.trim;
    for (let i = -80; i < 60; i += 16) { ctx.beginPath(); ctx.moveTo(i, 30); ctx.lineTo(i + 8, 30); ctx.lineTo(i + 28, -10); ctx.lineTo(i + 20, -10); ctx.closePath(); ctx.fill(); }
    ctx.restore();
  }
  ctx.strokeStyle = sk.trim; ctx.lineWidth = 3;
  ctx.beginPath(); ctx.moveTo(-40, 16); ctx.lineTo(30, 16); ctx.stroke();
  // runner
  ctx.strokeStyle = '#c9ced8'; ctx.lineWidth = 4;
  ctx.beginPath(); ctx.moveTo(-50, 34); ctx.lineTo(40, 34); ctx.quadraticCurveTo(58, 34, 54, 20); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(-30, 24); ctx.lineTo(-30, 34); ctx.moveTo(20, 24); ctx.lineTo(20, 34); ctx.stroke();
  if (sk.sparkle) {
    ctx.fillStyle = '#fff';
    for (let i = 0; i < 3; i++) {
      const a = S.t * 3 + i * 2.1, px = Math.cos(a) * 40, py = 10 + Math.sin(a * 1.3) * 18, s = 3 + Math.sin(a * 2) * 2;
      ctx.fillRect(px - 0.8, py - s, 1.6, s * 2); ctx.fillRect(px - s, py - 0.8, s * 2, 1.6);
    }
  }
  ctx.restore();
}

function drawSnow() {
  ctx.fillStyle = '#ffffff';
  const wind = Math.sin(S.t * 0.3) * 30;
  for (const f of flakes) {
    const x = (((f.x * W + Math.sin(S.t + f.ph) * 14 + wind * (f.y / H) - S.camX * 0.05 * f.r) % W) + W) % W;
    ctx.globalAlpha = 0.35 + f.r * 0.12;
    ctx.beginPath(); ctx.arc(x, f.y, f.r, 0, 6.283); ctx.fill();
  }
  ctx.globalAlpha = 1;
}

function drawHUD() {
  if (S.mode === 'play' || S.mode === 'dead') {
    ctx.save(); ctx.shadowColor = 'rgba(0,0,0,0.5)'; ctx.shadowBlur = 12;
    text(String(S.score), W / 2, 70, 68);
    ctx.restore();
    if (S.streak > 1 && S.mode === 'play') text(`streak x${S.streak}`, W / 2, 120, 26, '#8ff', 'center', '700');
    for (let i = 0; i < MAX_HEARTS; i++) heart(36 + i * 40, 98, 15, i < S.hearts);
  }
  cookie(38, 44, 15);
  text(String(save.coins), 62, 46, 28, '#ffe9c0', 'left');
  // mute button
  const bx = W - 70, by = 16;
  rr(bx, by, 54, 54, 14); ctx.fillStyle = 'rgba(255,255,255,0.14)'; ctx.fill();
  drawSpeaker(bx + 27, by + 27, save.muted);
  buttons.push({ x: bx, y: by, w: 54, h: 54, cb: () => { save.muted = !save.muted; Sound.apply(); writeSave(); } });
}

function drawSpeaker(x, y, muted) {
  ctx.fillStyle = '#fff';
  ctx.beginPath();
  ctx.moveTo(x - 14, y - 6); ctx.lineTo(x - 6, y - 6); ctx.lineTo(x + 3, y - 14); ctx.lineTo(x + 3, y + 14);
  ctx.lineTo(x - 6, y + 6); ctx.lineTo(x - 14, y + 6); ctx.closePath(); ctx.fill();
  ctx.strokeStyle = '#fff'; ctx.lineWidth = 3;
  if (muted) {
    ctx.beginPath(); ctx.moveTo(x + 8, y - 7); ctx.lineTo(x + 18, y + 7); ctx.moveTo(x + 18, y - 7); ctx.lineTo(x + 8, y + 7); ctx.stroke();
  } else {
    ctx.beginPath(); ctx.arc(x + 4, y, 8, -0.9, 0.9); ctx.stroke();
    ctx.beginPath(); ctx.arc(x + 4, y, 14, -0.9, 0.9); ctx.stroke();
  }
}

function drawTitle() {
  const size = Math.min(84, W * 0.15);
  const ty = W < 600 ? 135 : 110;
  ctx.save(); ctx.shadowColor = 'rgba(255,90,90,0.8)'; ctx.shadowBlur = 24;
  text('GIFT DROP', W / 2, ty, size);
  ctx.restore();
  text('Drop the gifts down the chimneys!', W / 2, ty + size * 0.8, Math.min(28, W * 0.05), '#dfe6ff', 'center', '600');
  button(W / 2 - 110, H * 0.68, 220, 62, 'Sleighs', 'rgba(200,50,70,0.9)', openShop, 28);
  const pulse = 0.6 + 0.4 * Math.sin(S.t * 4);
  rr(W / 2 - 190, H * 0.77, 380, 110, 24); ctx.fillStyle = 'rgba(10,16,50,0.55)'; ctx.fill();
  ctx.globalAlpha = pulse;
  text('TAP TO PLAY', W / 2, H * 0.77 + 42, 42, '#fff');
  ctx.globalAlpha = 1;
  if (save.best > 0) text(`Best ${save.best}`, W / 2, H * 0.77 + 84, 28, '#c8d4f0', 'center', '700');
}

// first-run help
function drawTutorial() {
  if (S.mode !== 'play' || save.best >= 5 || S.score >= 3) return;
  rr(W / 2 - 230, H * 0.44 - 44, 460, 88, 20); ctx.fillStyle = 'rgba(10,16,50,0.6)'; ctx.fill();
  text('Tap to drop a gift.', W / 2, H * 0.44 - 18, 30, '#ffe9a8', 'center', '700');
  text('Drop when the chimney turns green!', W / 2, H * 0.44 + 20, 26, '#bfffd0', 'center', '700');
}

function drawGameOver() {
  ctx.fillStyle = 'rgba(5,8,28,0.55)'; ctx.fillRect(0, 0, W, H);
  const pw = Math.min(440, W - 40), ph = S.continued ? 470 : 560;
  const px = (W - pw) / 2, py = H * 0.5 - ph / 2;
  rr(px, py, pw, ph, 28); ctx.fillStyle = 'rgba(28,34,80,0.95)'; ctx.fill();
  ctx.strokeStyle = 'rgba(200,220,255,0.35)'; ctx.lineWidth = 2; ctx.stroke();
  text("NIGHT'S OVER", W / 2, py + 52, 34, '#c8d4f0');
  text(String(S.score), W / 2, py + 135, 96);
  text(S.newBest ? 'NEW BEST!' : `Best ${save.best}`, W / 2, py + 205, 28, S.newBest ? '#ffd54a' : '#9ab');
  if (S.shopMsgT > 0) text(S.shopMsg, W / 2, py + ph + 30, 26, '#ffb4a8', 'center', '700');
  const bw = pw - 70, bx = px + 35;
  let y = py + 250;
  if (!S.continued) {
    button(bx, y, bw, 76, Portal.adsOff ? '▶  Continue' : '▶  Continue (ad)', '#22a35a', doContinue);
    y += 96;
  }
  button(bx, y, bw, 76, '↻  Play again', '#3b5bdb', doRetry);
  y += 96;
  const nextSkin = SKINS.find(s => !save.skins.includes(s.id));
  const label = nextSkin && save.coins >= nextSkin.price ? 'New sleigh ready!' : 'Sleighs';
  button(bx, y, bw, 66, label, 'rgba(200,50,70,0.9)', openShop, 28);
}

// ---------- sleigh shop ----------
function openShop() { S.prevMode = S.mode; S.mode = 'shop'; }
function closeShop() { S.mode = S.prevMode; }

function pickSkin(sk) {
  if (save.skins.includes(sk.id)) { save.skin = sk.id; writeSave(); return; }
  if (save.coins >= sk.price) {
    save.coins -= sk.price; save.skins.push(sk.id); save.skin = sk.id; writeSave();
    sfx.buy(); S.shopMsg = `${sk.name} unlocked!`; S.shopMsgT = 2;
    Portal.happy();
  } else {
    sfx.nope(); S.shopMsg = `Need ${sk.price - save.coins} more cookies`; S.shopMsgT = 2;
  }
}

async function freeCoins() {
  if (S.busy || Portal.adsOff) return;
  S.busy = true;
  const ok = await Portal.rewarded();
  S.busy = false;
  if (ok && Portal.adsOff) { S.shopMsg = 'No ads available right now'; S.shopMsgT = 2; }   // never free cookies without an ad
  else if (ok) { save.coins += 30; writeSave(); sfx.buy(); S.shopMsg = '+30 cookies'; S.shopMsgT = 2; }
  else { S.shopMsg = 'No ad available right now'; S.shopMsgT = 2; }
}

function drawShop() {
  ctx.fillStyle = 'rgba(5,8,28,0.9)'; ctx.fillRect(0, 0, W, H);
  text('SLEIGHS', W / 2, 62, 52);
  cookie(W / 2 - 46, 118, 15);
  text(String(save.coins), W / 2 - 22, 120, 32, '#ffe9c0', 'left');

  const cols = W >= 720 ? 4 : 2;
  const gap = 14, cw = Math.min(170, (Math.min(W, 760) - 40 - gap * (cols - 1)) / cols), ch = 132;
  const gx = (W - (cw * cols + gap * (cols - 1))) / 2, gy = 160;
  SKINS.forEach((sk, i) => {
    const x = gx + (i % cols) * (cw + gap), y = gy + Math.floor(i / cols) * (ch + gap);
    const owned = save.skins.includes(sk.id), on = save.skin === sk.id, afford = save.coins >= sk.price;
    rr(x, y, cw, ch, 18);
    ctx.fillStyle = on ? 'rgba(70,140,255,0.35)' : 'rgba(255,255,255,0.07)'; ctx.fill();
    ctx.strokeStyle = on ? '#7cf' : 'rgba(255,255,255,0.15)'; ctx.lineWidth = on ? 3 : 1.5; ctx.stroke();
    ctx.globalAlpha = owned || afford ? 1 : 0.45;
    ctx.save(); rr(x, y, cw, ch, 18); ctx.clip();
    drawSleigh(x + cw / 2 - 30, y + 58, sk, Math.min(0.62, cw / 300));
    ctx.restore();
    text(sk.name, x + cw / 2, y + 92, 24, '#fff', 'center', '700');
    const tag = on ? 'Equipped' : owned ? 'Tap to use' : `🍪 ${sk.price}`;
    text(tag, x + cw / 2, y + 116, 22, on ? '#7cf' : owned ? '#9ab' : afford ? '#ffd54a' : '#a98', 'center', '700');
    ctx.globalAlpha = 1;
    buttons.push({ x, y, w: cw, h: ch, cb: () => pickSkin(sk) });
  });

  const rows = Math.ceil(SKINS.length / cols);
  let y = gy + rows * (ch + gap) + 10;
  const bw = Math.min(380, W - 60), bx = (W - bw) / 2;
  if (S.shopMsgT > 0) { ctx.globalAlpha = Math.min(1, S.shopMsgT * 2); text(S.shopMsg, W / 2, y + 8, 28, '#ffe9a8', 'center', '700'); ctx.globalAlpha = 1; }
  y += 34;
  if (!Portal.adsOff) { button(bx, y, bw, 66, '▶  +30 🍪 (watch ad)', '#22a35a', freeCoins, 28); y += 84; }
  button(bx, y, bw, 66, 'Back', '#3b5bdb', closeShop, 28);
}

// ---------- input ----------
function toLogical(e) {
  const r = canvas.getBoundingClientRect();
  return { x: (e.clientX - r.left) / r.width * W, y: (e.clientY - r.top) / r.height * H };
}
canvas.addEventListener('pointerdown', e => {
  e.preventDefault();
  Sound.unlock();
  // A tap can only reach the game when nothing covers it, so a platform pause still on now
  // was left behind (seen in Playgama's QA tool): clear it rather than stay frozen.
  if (Portal.platformPaused && !adActive) { Portal.platformPaused = false; Sound.apply(); }
  if (adActive || S.busy) return;
  const p = toLogical(e);
  for (const b of buttons) {
    if (p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h) { sfx.click(); b.cb(); return; }
  }
  if (S.mode === 'title' || S.mode === 'play') press();
});
window.addEventListener('keydown', e => {
  if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Enter'].includes(e.code)) e.preventDefault();
  if (e.repeat || adActive || S.busy || Portal.platformPaused) return;
  if (S.mode === 'shop') return;   // the shop closes with its Back button (no Esc: portals use it)
  if (e.code === 'Space' || e.code === 'Enter' || e.code === 'ArrowDown') { Sound.unlock(); press(); }
});
window.addEventListener('contextmenu', e => e.preventDefault());

// ---------- boot ----------
Portal.onAdStart = () => { adActive = true; Sound.apply(); };
Portal.onAdEnd = () => { adActive = false; Sound.apply(); };
Portal.onMuteChange = () => Sound.apply();
Portal.onPause = () => Sound.apply();
document.addEventListener('visibilitychange', () => Sound.apply());

newRun();
let last = performance.now();
function frame(now) {
  const dt = Math.min((now - last) / 1000, 1 / 20);
  last = now;
  if (!window.__manual) {   // tools/media.html drives update/render itself when recording
    if (!adActive && !document.hidden && !Portal.platformPaused) update(dt);
    render();
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

Portal.init([SAVE_KEY]).then(() => {
  if (Portal.kind === 'playgama') { Sound.useFiles = true; Sound.loadFiles(); }
  loadSave();
  Sound.apply();
  Portal.loadingFinished();
});

// test hook for automated checks
window.__gift = { Sound, synth, sfxFileNames, S, press, drop, save, update, render, doContinue, doRetry, openShop, pickSkin, SKINS, newRun, resize, nextHouse, wouldHit, landingX, sleighX };
})();
