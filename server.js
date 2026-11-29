const express = require('express'), http = require('http'), path = require('path');
const fs = require('fs'), crypto = require('crypto');
const { WebSocketServer } = require('ws');

const app = express();
app.use(express.static(path.join(__dirname, 'public')));
app.get('/health', (_, r) => r.send('ok'));
const server = http.createServer(app);
const wss = new WebSocketServer({ server });

const TOKEN = process.env.BOT_TOKEN;
const URL = process.env.WEBAPP_URL || process.env.RENDER_EXTERNAL_URL;
const W = 3000, H = 3000, MAXL = 12, DB = 'data.json';

let db = {}; try { db = JSON.parse(fs.readFileSync(DB)); } catch (e) {}
let dirty = false;
setInterval(() => { if (dirty) { fs.writeFile(DB, JSON.stringify(db), () => {}); dirty = false; } }, 20000);

const SB = { nose: 60, lg: 150, rg: 150, la: 100, ra: 100, shield: 120, engine: 100, hull: 80 };
const cost = (k, l) => Math.round(SB[k] * Math.pow(l + 1, 1.5));
const GUN = { nose: [0, -30], lg: [-14, 2], rg: [14, 2] };
const WP = [
  { d: 5, r: .12, s: 700, c: '#ffe14d' }, { d: 12, r: .3, s: 900, c: '#ff4d4d' },
  { d: 26, r: .5, s: 600, c: '#c26bff' }, { d: 55, r: .9, s: 500, c: '#ff9100' }];
const wpn = l => { const w = WP[Math.min(3, ((l - 1) / 3) | 0)]; return { ...w, d: w.d * (1 + .15 * ((l - 1) % 3)) }; };
const stat = lv => ({ maxHp: 100 + lv.hull * 40, armor: Math.min(.6, (lv.la + lv.ra) * .05), maxSh: lv.shield * 30, spd: 220 + lv.engine * 20 });
const MT = { scout: { hp: 60, spd: 200, lv: { nose: 2 }, rw: 15, sc: 1 }, frig: { hp: 240, spd: 120, lv: { nose: 4, lg: 3, rg: 3 }, rw: 50, sc: 1.6 } };

const players = new Map(), byId = new Map(), mobs = new Map();
let bullets = [], nid = 1;
const rnd = (a, b) => a + Math.random() * (b - a), cl = (v, a, b) => Math.max(a, Math.min(b, v));

function addMob() {
  const k = Math.random() < .7 ? 'scout' : 'frig', t = MT[k], id = 'm' + nid++;
  mobs.set(id, { id, mob: 1, k, x: rnd(100, W - 100), y: rnd(100, H - 100), a: rnd(0, 6.28), vx: 0, vy: 0, hp: t.hp, cd: {}, in: { turn: 0, thr: 0, fire: 0 } });
}
function spawn(p) {
  const s = stat(p.pr.lv);
  Object.assign(p, { x: rnd(300, W - 300), y: rnd(300, H - 300), a: 0, vx: 0, vy: 0, hp: s.maxHp, sh: s.maxSh, dead: 0, shT: 0 });
}
function phys(e, dt, spd) {
  const i = e.in;
  e.a += i.turn * 2.2 * dt;
  e.vx += Math.sin(e.a) * spd * i.thr * dt * 1.5; e.vy -= Math.cos(e.a) * spd * i.thr * dt * 1.5;
  const dr = Math.pow(.6, dt); e.vx *= dr; e.vy *= dr;
  const v = Math.hypot(e.vx, e.vy); if (v > spd) { e.vx *= spd / v; e.vy *= spd / v; }
  e.x += e.vx * dt; e.y += e.vy * dt;
  if (e.x < 0 || e.x > W) { e.x = cl(e.x, 0, W); e.vx *= -.5; }
  if (e.y < 0 || e.y > H) { e.y = cl(e.y, 0, H); e.vy *= -.5; }
}
function shoot(e, lv) {
  for (const k of ['nose', 'lg', 'rg']) {
    if (!(lv[k] > 0) || (e.cd[k] || 0) > 0) continue;
    const w = wpn(lv[k]); e.cd[k] = w.r;
    const g = GUN[k], c = Math.cos(e.a), s = Math.sin(e.a);
    bullets.push({ x: e.x + g[0] * c - g[1] * s, y: e.y + g[0] * s + g[1] * c, vx: Math.sin(e.a) * w.s, vy: -Math.cos(e.a) * w.s, d: w.d, o: e.id, m: !!e.mob, l: 1.4, c: w.c });
  }
}
function hurt(t, d, oid) {
  if (t.mob) t.hp -= d;
  else { d *= 1 - stat(t.pr.lv).armor; t.shT = 0; const a = Math.min(t.sh, d); t.sh -= a; t.hp -= d - a; }
  if (t.hp > 0) return;
  t.hp = 0;
  const o = byId.get(oid);
  if (o) { o.pr.coins += t.mob ? MT[t.k].rw : 60; o.pr.kills++; dirty = true; }
  if (t.mob) mobs.delete(t.id); else t.dead = 3;
}

function tick() {
  const dt = 1 / 30;
  const alive = [];
  for (const p of players.values()) {
    if (p.docked) continue;
    if (p.dead > 0) { p.dead -= dt; if (p.dead <= 0) spawn(p); continue; }
    const s = stat(p.pr.lv);
    for (const k in p.cd) p.cd[k] -= dt;
    phys(p, dt, s.spd);
    p.shT += dt; if (p.shT > 3 && p.sh < s.maxSh) p.sh = Math.min(s.maxSh, p.sh + 20 * dt);
    if (p.in.fire) shoot(p, p.pr.lv);
    alive.push(p);
  }
  for (const m of mobs.values()) {
    const t = MT[m.k]; let n = null, nd = 1e9;
    for (const p of alive) { const d = Math.hypot(p.x - m.x, p.y - m.y); if (d < nd) { nd = d; n = p; } }
    for (const k in m.cd) m.cd[k] -= dt;
    if (n && nd < 700) {
      let df = Math.atan2(n.x - m.x, -(n.y - m.y)) - m.a; df = Math.atan2(Math.sin(df), Math.cos(df));
      m.in = { turn: cl(df * 2, -1, 1), thr: nd > 250 ? .7 : .15, fire: Math.abs(df) < .15 && nd < 500 };
    } else m.in = { turn: Math.sin(Date.now() / 3000 + m.x) * .3, thr: .3, fire: 0 };
    phys(m, dt, t.spd);
    if (m.in.fire) shoot(m, t.lv);
  }
  if (mobs.size < 14 && Math.random() < .05) addMob();

  const T = [...alive, ...mobs.values()];
  for (const b of bullets) {
    b.x += b.vx * dt; b.y += b.vy * dt; b.l -= dt;
    for (const t of T) {
      if (t.id === b.o || (b.m && t.mob) || t.hp <= 0) continue;
      if (Math.hypot(t.x - b.x, t.y - b.y) < (t.mob ? MT[t.k].sc * 18 : 18)) { hurt(t, b.d, b.o); b.l = 0; break; }
    }
  }
  bullets = bullets.filter(b => b.l > 0);
}

let tc = 0;
function broadcast() {
  const P = [...players.values()].filter(p => !p.docked);
  const base = {
    t: 's', on: players.size,
    p: P.map(p => [p.id, p.name, Math.round(p.x), Math.round(p.y), +p.a.toFixed(2), Math.round(p.hp), p.dead > 0 ? 1 : 0, p.pr.lv, +p.in.thr.toFixed(1)]),
    m: [...mobs.values()].map(m => [m.id, m.k, Math.round(m.x), Math.round(m.y), +m.a.toFixed(2), Math.round(m.hp)]),
    b: bullets.map(b => [Math.round(b.x), Math.round(b.y), b.c]),
    top: [...players.values()].sort((a, b) => b.pr.kills - a.pr.kills).slice(0, 5).map(p => [p.name, p.pr.kills])
  };
  for (const [ws, p] of players) {
    if (ws.readyState !== 1) continue;
    const s = stat(p.pr.lv);
    ws.send(JSON.stringify({ ...base, me: { id: p.id, coins: p.pr.coins, kills: p.pr.kills, lv: p.pr.lv, hp: Math.round(p.hp), maxHp: s.maxHp, sh: Math.round(p.sh), maxSh: s.maxSh, dead: p.dead > 0, docked: p.docked } }));
  }
}
setInterval(() => { tick(); if (++tc % 2 === 0) broadcast(); }, 1000 / 30);

function verify(init) {
  try {
    const p = new URLSearchParams(init), h = p.get('hash'); p.delete('hash');
    const s = [...p.entries()].map(([k, v]) => k + '=' + v).sort().join('\n');
    const key = crypto.createHmac('sha256', 'WebAppData').update(TOKEN).digest();
    return crypto.createHmac('sha256', key).update(s).digest('hex') === h;
  } catch (e) { return false; }
}

wss.on('connection', ws => {
  let p = null;
  ws.on('message', raw => {
    let m; try { m = JSON.parse(raw); } catch (e) { return; }
    if (m.t === 'join' && !p) {
      let uid, name;
      if (TOKEN) {
        if (!verify(m.init)) return ws.close();
        const u = JSON.parse(new URLSearchParams(m.init).get('user') || '{}'); uid = u.id; name = u.first_name;
      } else { uid = String(m.uid || 'guest').slice(0, 20); name = 'Гость'; }
      if (!uid) return ws.close();
      const id = 'p' + uid;
      const pr = db[id] || (db[id] = { coins: 100, kills: 0, lv: { nose: 1, lg: 0, rg: 0, la: 0, ra: 0, shield: 0, engine: 0, hull: 0 } });
      const old = byId.get(id); if (old) old.ws.close();
      p = { id, ws, name: String(name || 'Пилот').slice(0, 16), pr, docked: true, dead: 0, x: 0, y: 0, a: 0, vx: 0, vy: 0, hp: 1, sh: 0, shT: 0, cd: {}, in: { turn: 0, thr: 0, fire: 0 } };
      players.set(ws, p); byId.set(id, p); return;
    }
    if (!p) return;
    if (m.t === 'in') p.in = { turn: cl(+m.turn || 0, -1, 1), thr: cl(+m.thr || 0, 0, 1), fire: m.fire ? 1 : 0 };
    else if (m.t === 'launch' && p.docked) { p.docked = false; spawn(p); }
    else if (m.t === 'dock' && !p.docked) { p.docked = true; }
    else if (m.t === 'up' && p.docked && SB[m.s] !== undefined) {
      const l = p.pr.lv[m.s], c = cost(m.s, l);
      if (l < MAXL && p.pr.coins >= c) { p.pr.coins -= c; p.pr.lv[m.s]++; dirty = true; }
    }
  });
  ws.on('close', () => { if (p) { players.delete(ws); if (byId.get(p.id) === p) byId.delete(p.id); } });
});

server.listen(process.env.PORT || 3000, () => console.log('Server up'));

if (TOKEN && URL) {
  const TelegramBot = require('node-telegram-bot-api');
  const bot = new TelegramBot(TOKEN, { polling: true });
  bot.onText(/\/start/, msg => bot.sendMessage(msg.chat.id, '🚀 Командир, космос ждёт! Онлайн-битвы уже идут.', {
    reply_markup: { inline_keyboard: [[{ text: '🛸 Играть', web_app: { url: URL } }]] }
  }));
  setInterval(() => fetch(URL + '/health').catch(() => {}), 10 * 60 * 1000);
}