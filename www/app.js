import { joinRoom } from './net.js';
import * as R from './rules.js';

const UPDATE_BASE = 'https://plodroid.github.io/cache-cache/';
const ANNABA = [36.9006, 7.7563];
const GRACE = 20;                     // seconds a hider may stay outside the zone
const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const $ = s => document.querySelector(s);
const qs = new URLSearchParams(location.search);
const Cap = window.Capacitor, native = !!Cap?.isNativePlatform?.();
const buzz = p => { try { navigator.vibrate?.(p); } catch {} };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const ini = n => (n || '?').trim().split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase();
const mmss = ms => { const s = Math.max(0, Math.ceil(ms / 1000)); return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`; };
const fmtM = m => m >= 1000 ? `${+(m / 1000).toFixed(1)} km` : `${Math.round(m)} m`;
const dur = s => s < 60 ? `${s}s` : s % 60 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${s / 60} min`;
const setHTML = (el, h) => { if (el._h !== h) { el._h = h; el.innerHTML = h; } };

const me = {
  id: qs.get('id') || localStorage.cc_id || (localStorage.cc_id = Array.from(crypto.getRandomValues(new Uint8Array(6)), b => ALPHA[b & 31]).join('')),
  name: localStorage.cc_name || '', pos: null, acc: 0,
};
let room = null, S = null, last = null, off = 0, offOk = false, hostTimer = 0, beat = 0, VERSION = '0.0.0';
const locs = {}, seen = {};
let g = {};                           // per-game scratch: pings, last ping, out-of-zone timers

// ---------- toasts, modals ----------
function toast(t, cls = '') {
  const el = document.createElement('div'); el.className = 'toast ' + cls; el.textContent = t;
  $('#toasts').append(el); setTimeout(() => el.remove(), 3300);
}
const openM = id => $(id).classList.add('on');
const closeM = id => $(id).classList.remove('on');
document.querySelectorAll('.modal').forEach(m => m.addEventListener('click', e => {
  if (e.target === m || e.target.closest('[data-close]')) m.classList.remove('on');
}));
function ask(title, text, ok, fn) {
  $('#ask-t').textContent = title; $('#ask-p').textContent = text; $('#ask-ok').textContent = ok;
  $('#ask-ok').onclick = () => { closeM('#m-ask'); fn(); };
  openM('#m-ask');
}
// Android back button: close a sheet, or ask before leaving a game.
history.pushState(0, '');
addEventListener('popstate', () => {
  history.pushState(0, '');
  const open = document.querySelector('.modal.on');
  if (open) return open.classList.remove('on');
  if (room) ask('Leave the game?', room.host ? 'You are the host. Leaving closes the lobby for everyone.' : 'You can rejoin with the same code.', 'Leave', leave);
});

// ---------- map ----------
const map = L.map('map', { zoomControl: false, attributionControl: true }).setView(ANNABA, 14);
const ESRI = 'https://server.arcgisonline.com/ArcGIS/rest/services/';
const tile = (path, o = {}) => L.tileLayer(`${ESRI}${path}/MapServer/tile/{z}/{y}/{x}`, { maxNativeZoom: 19, maxZoom: 20, ...o });
const layers = [
  L.layerGroup([tile('World_Imagery', { attribution: 'Imagery © Esri, Maxar, Earthstar' }), tile('Reference/World_Transportation'), tile('Reference/World_Boundaries_and_Places')]),
  tile('World_Street_Map', { attribution: '© Esri, HERE, OpenStreetMap' }),
];
let layerI = 0; layers[0].addTo(map);
$('#btn-layer').onclick = () => { layers[layerI].remove(); layerI ^= 1; layers[layerI].addTo(map); };
$('#btn-me').onclick = () => me.pos && map.setView(me.pos, Math.max(map.getZoom(), 17));

const zone = L.circle(ANNABA, { radius: 1, color: '#f3f1e9', weight: 2.5, fill: false, interactive: false });
const nextZone = L.circle(ANNABA, { radius: 1, color: '#f3f1e9', weight: 1.5, dashArray: '6 8', opacity: .75, fill: false, interactive: false });
const mask = L.polygon([], { stroke: false, fillColor: '#0e0e0c', fillOpacity: .5, interactive: false });
function drawZone(c, r, nr) {
  const k = `${c}|${r}|${nr}`; if (drawZone.k === k) return; drawZone.k = k;
  if (!c) return [zone, mask, nextZone].forEach(l => l.remove());
  zone.setLatLng(c).setRadius(r).addTo(map);
  const ring = [], kx = 111320 * Math.cos(c[0] * Math.PI / 180);
  for (let i = 0; i < 72; i++) { const a = i / 72 * 2 * Math.PI; ring.push([c[0] + r / 111320 * Math.cos(a), c[1] + r / kx * Math.sin(a)]); }
  mask.setLatLngs([[[c[0] - 3, c[1] - 4], [c[0] - 3, c[1] + 4], [c[0] + 3, c[1] + 4], [c[0] + 3, c[1] - 4]], ring]).addTo(map);
  if (nr && nr < r) nextZone.setLatLng(c).setRadius(nr).addTo(map); else nextZone.remove();
}
const fitZone = () => {
  const c = S?.set.center || me.pos; if (!c) return;
  map.invalidateSize();
  map.fitBounds(L.latLng(c).toBounds((S.phase === 'lobby' ? S.set.radius : R.zoneAt(S, hostNow()).r) * 2.2));
};

const marks = {};
function pin(id, ll, cls, label, key = cls) {
  let m = marks[id];
  if (!ll) { if (m) { m.remove(); delete marks[id]; } return; }
  if (!m) m = marks[id] = L.marker(ll, { interactive: false, keyboard: false }).addTo(map); else m.setLatLng(ll);
  if (m._k !== key) {
    m._k = key; m._l = null;
    const inner = id === '_me' ? '<i></i>' : `<span>${esc(ini(label.split(' · ')[0]))}</span><em></em>`;
    m.setIcon(L.divIcon({ className: '', iconSize: [0, 0], html: `<div class="pin ${cls}">${inner}</div>` }));
  }
  if (m._l !== label) { m._l = label; const em = m.getElement()?.querySelector('em'); if (em) em.textContent = label; }
}

// Who I can see, and how: 'live', 'ping' or nothing.
function visible(id) {
  const mine = S.players[me.id], p = S.players[id];
  if (!mine?.r || !p?.r) return 'live';
  if (mine.st !== 'in') return 'live';                          // spectators see everything
  if (mine.r === 's') return p.r === 's' ? 'live' : p.st === 'in' ? 'ping' : null;
  if (p.r === 'h') return p.st === 'in' ? 'live' : null;
  return S.set.hs ? 'live' : null;
}
const ago = at => { const s = (Date.now() - at) / 1000; return s < 45 ? 'just now' : `${Math.round(s / 60)} min ago`; };

function drawMap() {
  const now = hostNow(), play = S.phase !== 'lobby', c = S.set.center;
  const z = play ? R.zoneAt(S, now) : { r: S.set.radius };
  drawZone(c, z.r, play && now >= R.times(S).seek ? z.nextR : null);
  const mine = S.players[me.id];
  pin('_me', me.pos, `me ${mine?.st === 'in' ? mine.r || '' : ''}`, '');
  for (const id in marks) if (id !== '_me' && !S.players[id]) pin(id, null);
  for (const id in S.players) {
    if (id === me.id) continue;
    const p = S.players[id], v = visible(id), l = locs[id], pg = g.pings?.[id];
    if (v === 'live') pin(id, l?.p, `${p.st === 'in' ? p.r || '' : ''}${l && Date.now() - l.at > 30000 ? ' stale' : ''}`, p.n);
    else if (v === 'ping' && pg) pin(id, pg.p, 'ping', `${p.n} · ${ago(pg.at)}`, 'ping' + pg.k);
    else pin(id, null);
  }
}

// ---------- GPS ----------
let gpsStop = null;
async function startGPS() {
  if (gpsStop) return;
  gpsStop = () => {};
  const fix = (la, ln, ac) => {
    const first = !me.pos; me.pos = [+la.toFixed(6), +ln.toFixed(6)]; me.acc = ac || 0;
    if (first) { sendLoc(); onFirstFix(); }
  };
  if (qs.has('sim')) {                               // dev: fake walk around Annaba
    let [la, ln] = qs.get('sim').split(',').map(Number);
    if (!la) { la = ANNABA[0] + (Math.random() - .5) * .004; ln = ANNABA[1] + (Math.random() - .5) * .004; }
    const t = setInterval(() => fix(la += (Math.random() - .5) * 6e-5, ln += (Math.random() - .5) * 6e-5, 6), 1500);
    fix(la, ln, 6); gpsStop = () => clearInterval(t); return;
  }
  if (native) {
    const BG = Cap.registerPlugin('BackgroundGeolocation');
    const id = await BG.addWatcher({
      backgroundTitle: 'Cache-Cache is live', backgroundMessage: 'Sharing your location with your game.',
      requestPermissions: true, stale: false, distanceFilter: 2,
    }, (l, err) => {
      if (err) {
        if (err.code === 'NOT_AUTHORIZED') ask('Location is off', 'Cache-Cache needs your location to play.', 'Open settings', () => BG.openSettings());
        return;
      }
      fix(l.latitude, l.longitude, l.accuracy);
    });
    gpsStop = () => BG.removeWatcher({ id });
  } else {
    const id = navigator.geolocation.watchPosition(p => fix(p.coords.latitude, p.coords.longitude, p.coords.accuracy),
      e => toast('Location: ' + e.message), { enableHighAccuracy: true, maximumAge: 2000 });
    gpsStop = () => navigator.geolocation.clearWatch(id);
  }
}
const send = o => room?.net?.pub('p', o);
const sendLoc = () => send({ t: 'loc', id: me.id, n: me.name, la: me.pos?.[0] ?? null, ln: me.pos?.[1] ?? null, ac: Math.round(me.acc) });
setInterval(() => room && sendLoc(), 4000);
function onFirstFix() {
  if (room?.host && S && !S.set.center) { S.set.center = me.pos; pushState(); }
  if (S?.phase === 'lobby') fitZone();
}

// ---------- room lifecycle ----------
const hostNow = () => Date.now() - off;
function show(name) {
  document.body.dataset.screen = name;
  setTimeout(() => map.invalidateSize(), 60);
}

async function enter(code, isHost) {
  localStorage.cc_room = JSON.stringify({ code, host: isHost, at: Date.now() });
  room = { code, host: isHost }; S = last = null; off = 0; offOk = false; g = {};
  $('#code').textContent = code;
  setHTML($('#plist'), '<li><div class="nm"><b>Connecting…</b><small>Finding the lobby</small></div></li>');
  setHTML($('#rules'), ''); $('#btn-start').hidden = true;
  show('lobby'); startGPS();
  const r = room;
  const online = new Promise(res => { r.online = res; });
  r.net = await joinRoom(code, onMsg, on => {
    $('#net').classList.toggle('on', on);
    if (on) r.online(); else if (room) toast('Connection lost — reconnecting…');
  });
  if (isHost) {
    await Promise.race([online, sleep(10000)]);
    await sleep(1200);                                  // the broker hands back a saved game right after connecting
    if (room !== r) return;
    const old = r.old, resume = old?.host === me.id && (old.phase === 'play' || old.phase === 'lobby');
    S = resume ? old : R.newState(me.id, me.name);
    if (!resume && old?.set) S.set = { ...R.DEF, ...old.set, center: null };   // remember the host's rules
    S.players[me.id] = { ...S.players[me.id], n: me.name };
    if (!S.set.center && me.pos) S.set.center = me.pos;
    for (const id in S.players) seen[id] = Date.now();
    pushState();
    hostTimer = setInterval(hostTick, 1000);
  } else {
    setTimeout(() => { if (room === r && !S) { leave(); toast(`No game found for ${code}`); } }, 9000);
  }
}

function leave() {
  if (!room) return;
  if (room.host && S) { S.phase = 'closed'; S.hn = Date.now(); room.net.pub('s', S, true); }
  else send({ t: 'bye', id: me.id });
  const r = room; room = null; setTimeout(() => r.net?.close(), 500);
  clearInterval(hostTimer); gpsStop?.(); gpsStop = null; me.pos = null;
  S = last = null; g = {}; delete localStorage.cc_room;
  for (const id in marks) pin(id, null);
  drawZone.k = null; [zone, mask, nextZone].forEach(l => l.remove());
  overlay(null); $('#end').classList.remove('on'); $('#outbar').classList.remove('on');
  document.querySelectorAll('.modal').forEach(m => m.classList.remove('on'));
  lock?.release?.(); lock = null;
  show('home');
}

function onMsg(sub, o, retained) {
  if (!room) return;
  if (sub === 's') {
    if (!o) return;
    if (room.host) { if (!S) room.old = o; return; }   // the host is the authority; ignore echoes
    if (!retained && o.hn) { const d = Date.now() - o.hn; if (!offOk || d < off) { off = d; offOk = true; } }
    onState(o);
  } else if (sub === 'p') {
    if (o.t === 'loc' && o.id !== me.id && typeof o.la === 'number') locs[o.id] = { p: [o.la, o.ln], at: Date.now() };
    if (room.host && S) { seen[o.id] = Date.now(); if (R.apply(S, o, hostNow())) pushState(); }
  } else if (sub === 'v') onVoice(o);
}

function pushState() { S.hn = Date.now(); room.net.pub('s', S, true); onState(S); }
function hostTick() {
  if (!S) return;
  let ch = false;
  if (S.phase === 'lobby') for (const id in S.players) {
    if (id !== me.id && Date.now() - (seen[id] ??= Date.now()) > 45000) { delete S.players[id]; ch = true; }
  }
  if (R.check(S, hostNow())) ch = true;
  if (ch || ++beat % 5 === 0) pushState();
}

function onState(o) {
  const prev = last; last = structuredClone(o); S = o;
  if (o.phase === 'closed') { leave(); toast('The host closed the lobby'); return; }
  if (o.kick?.includes(me.id)) { leave(); toast('You were removed from the lobby'); return; }
  if (prev?.phase === 'play' && o.phase !== 'lobby') announce(prev, o);
  if (o.phase === 'lobby') {
    if (document.body.dataset.screen !== 'lobby') { show('lobby'); overlay(null); $('#end').classList.remove('on'); }
    renderLobby();
    if (!prev || prev.set.center + '' !== o.set.center + '' || prev.set.radius !== o.set.radius) setTimeout(fitZone, 80);
  } else {
    if (document.body.dataset.screen !== 'game') enterGame();
    if (o.phase === 'end') showEnd();
    if ($('#m-players').classList.contains('on')) renderPlayers();
  }
  drawMap();
}

function announce(a, b) {
  for (const id in b.players) {
    const x = a.players[id], y = b.players[id];
    if (!x || x.r !== 'h' || x.st !== 'in') continue;
    const by = b.players[y.by]?.n;
    if (y.r === 's' || y.st === 'caught') {
      if (id === me.id) { toast(b.set.infect ? 'You were caught — you seek now' : 'You were caught', 's'); buzz([200, 80, 200]); }
      else { toast(`${y.n} was caught${by ? ' by ' + by : ''}`, 's'); buzz(90); }
    } else if (y.st === 'out') {
      toast(id === me.id ? 'You left the zone — you are out' : `${y.n} left the zone — out`, 's'); buzz(id === me.id ? [300, 100, 300] : 90);
    }
  }
}

// ---------- lobby ----------
const OPTS = [
  ['seekers', 'Seekers', [1, 2, 3, 4, 5, 6, 8, 10], v => v],
  ['minutes', 'Game length', [5, 10, 15, 20, 30, 45, 60, 90, 120], v => `${v} min`],
  ['head', 'Head start', [10, 20, 30, 60, 120, 180, 300, 600], dur],
  ['ping', 'Ping every', [30, 60, 90, 120, 180, 300, 600], dur],
  ['radius', 'Zone radius', [100, 150, 200, 300, 400, 500, 750, 1000, 1500, 2000, 3000, 5000], fmtM],
  ['shrink', 'Shrinking zone'],
  ['shrinkEvery', 'Shrink every', [3, 5, 7, 10, 15], v => `${v} min`, 'shrink'],
  ['shrinkPct', 'Shrink by', [10, 20, 25, 33, 50], v => `${v}%`, 'shrink'],
  ['infect', 'Caught hiders become seekers'],
  ['hs', 'Hiders see seekers live'],
];
const seenRows = new Set();
function renderLobby() {
  const host = room.host, ids = Object.keys(S.players), n = ids.length, c = S.set.center;
  const k = Math.min(S.set.seekers, Math.max(n - 1, 1));
  $('#pcount').textContent = n;
  $('#rules-note').textContent = n > 1 ? `${k} seeker${k > 1 ? 's' : ''} · ${n - k} hider${n - k > 1 ? 's' : ''}` : '';
  setHTML($('#plist'), ids.map(id => {
    const p = S.players[id], pos = id === me.id ? me.pos : locs[id]?.p;
    const d = c && pos ? R.dist(c, pos) : null;
    const where = d == null ? '<small>Waiting for GPS…</small>'
      : d <= S.set.radius ? '<small class="ok">In the zone</small>' : `<small class="bad">${fmtM(Math.ceil((d - S.set.radius) / 10) * 10)} outside the zone</small>`;
    const fresh = !seenRows.has(id); seenRows.add(id);
    return `<li class="${fresh ? 'new' : ''}"><div class="av">${esc(ini(p.n))}</div><div class="nm"><b>${esc(p.n)}${id === me.id ? ' (you)' : ''}${id === S.host ? ' · host' : ''}</b>${where}</div>${host && id !== me.id ? `<button class="kick" data-kick="${esc(id)}" aria-label="Remove">✕</button>` : ''}</li>`;
  }).join(''));
  setHTML($('#rules'), OPTS.map(([key, label, vals, fmt, dep]) => {
    const v = S.set[key], dim = dep && !S.set[dep] ? ' dim' : '';
    if (!vals) return `<div class="rule"><span>${label}</span>${host ? `<button class="sw${v ? ' on' : ''}" data-t="${key}" aria-label="${label}"></button>` : `<b>${v ? 'On' : 'Off'}</b>`}</div>`;
    return `<div class="rule${dim}"><span>${label}</span>${host ? `<div class="step"><button data-k="${key}" data-d="-1">−</button><span class="v">${fmt(v)}</span><button data-k="${key}" data-d="1">+</button></div>` : `<span class="v">${fmt(v)}</span>`}</div>`;
  }).join(''));
  $('#map-hint').hidden = !host;
  const st = $('#btn-start'); st.hidden = false;
  st.disabled = !host || n < 2 || !c;
  st.textContent = !host ? 'Waiting for the host…' : n < 2 ? 'Need 2+ players' : !c ? 'Waiting for GPS…' : 'Start game';
}
setInterval(() => { if (document.body.dataset.screen === 'lobby' && S) { renderLobby(); drawMap(); } }, 1000);

$('#rules').onclick = e => {
  const b = e.target.closest('button'); if (!b || !room?.host || !S) return;
  if (b.dataset.t) S.set[b.dataset.t] = !S.set[b.dataset.t];
  else {
    const [, , vals] = OPTS.find(o => o[0] === b.dataset.k);
    const i = vals.indexOf(S.set[b.dataset.k]) + +b.dataset.d;
    if (i < 0 || i >= vals.length) return buzz(20);
    S.set[b.dataset.k] = vals[i];
  }
  buzz(8); pushState();
};
$('#plist').onclick = e => {
  const id = e.target.closest('[data-kick]')?.dataset.kick; if (!id) return;
  ask(`Remove ${S.players[id]?.n}?`, 'They won’t be able to rejoin this lobby.', 'Remove', () => {
    S.kick.push(id); delete S.players[id]; pushState();
  });
};
map.on('click', e => {
  if (!room?.host || S?.phase !== 'lobby') return;
  S.set.center = [+e.latlng.lat.toFixed(6), +e.latlng.lng.toFixed(6)]; buzz(15); pushState();
});
$('#btn-leave').onclick = () => leave();
$('#btn-share').onclick = async () => {
  const text = `Join my Cache-Cache game! Code: ${room.code}`;
  try { if (navigator.share) await navigator.share({ text }); else { await navigator.clipboard.writeText(room.code); toast('Code copied'); } } catch {}
};
$('#btn-start').onclick = () => {
  if (!room?.host || !S) return;
  R.start(S, hostNow()); g = {}; pushState();
};

// ---------- game ----------
let ov = null, lock = null;
function overlay(id) {
  if (ov === id) return; ov = id;
  for (const o of ['count', 'reveal', 'eyes']) $('#' + o).classList.toggle('on', o === id);
}
const keepAwake = async () => { try { lock = await navigator.wakeLock?.request('screen'); } catch {} };
document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && S?.phase === 'play' && keepAwake());

function enterGame() {
  show('game'); seenRows.clear(); g = { pings: {} };
  setTimeout(fitZone, 120); keepAwake();
}

function playTick(now) {
  const mine = S.players[me.id]; if (!mine?.r) return;
  const { reveal, seek } = R.times(S);
  if (g.t0 !== S.t0) g = { t0: S.t0, pings: {} };
  // 3-2-1, reveal, eyes-closed: all keyed to the host clock so every phone flips together.
  const left = reveal - now;
  if (left > 0) {
    overlay('count');
    const n = Math.ceil(left / 1000);
    if (g.n !== n) {
      g.n = n; const el = $('#count-n');
      el.textContent = n <= 3 ? n : ''; $('#count-k').textContent = n <= 3 ? 'Roles in' : 'Get ready';
      if (n <= 3) { el.classList.remove('hit'); void el.offsetWidth; el.classList.add('hit'); buzz(70); }
    }
  } else if (left > -2800) {
    if (ov !== 'reveal') {
      const h = mine.o === 'h';
      $('#reveal').className = 'overlay reveal ' + (h ? 'h' : 's');
      $('#reveal-role').textContent = h ? 'Hider' : 'Seeker';
      $('#reveal-sub').textContent = h ? `Run. You have ${dur(S.set.head)}.` : `Close your eyes for ${dur(S.set.head)}.`;
      overlay('reveal'); buzz([0, 250, 90, 450]);
    }
  } else if (mine.o === 's' && mine.r === 's' && now < seek) {
    overlay('eyes'); $('#eyes-n').textContent = Math.ceil((seek - now) / 1000);
  } else {
    if (ov === 'eyes') { buzz([120, 60, 120]); toast('Go! Find them.', 's'); fitZone(); }
    overlay(null);
  }

  // Pings: everyone computes the same ping moments; seekers snapshot hiders' positions.
  const lp = R.lastPing(S, now);
  if (lp !== null && lp !== g.lp) {
    const fresh = now - lp < 4000; g.lp = lp;
    for (const id in S.players) {
      const p = S.players[id];
      if (p.r === 'h' && p.st === 'in' && locs[id]) g.pings[id] = { p: locs[id].p, at: Date.now(), k: lp };
    }
    if (fresh && mine.st === 'in') {
      buzz([60, 60, 60]);
      toast(mine.r === 's' ? 'Ping! Hiders’ spots updated' : 'Ping! Seekers just saw your spot', mine.r);
    }
  }

  // Zone check.
  const c = S.set.center;
  if (now >= reveal && me.pos && c && mine.st === 'in' && S.phase === 'play') {
    const r = R.zoneAt(S, now).r, d = R.dist(me.pos, c);
    if (d - Math.min(me.acc || 0, 25) > r) {
      g.outAt ??= Date.now();
      const sec = Math.ceil(GRACE - (Date.now() - g.outAt) / 1000);
      $('#out-t').textContent = mine.r === 'h' ? `Outside the zone · back in ${Math.max(sec, 0)}s` : 'Outside the zone · head back';
      $('#outbar').classList.add('on');
      if (sec !== g.outBuzz && sec % 3 === 0) { g.outBuzz = sec; buzz(250); }
      if (sec <= 0 && mine.r === 'h' && !g.outSent) { g.outSent = true; send({ t: 'out', id: me.id }); }
    } else { g.outAt = null; $('#outbar').classList.remove('on'); }
  } else $('#outbar').classList.remove('on');

  // Zone shrink heads-up.
  const z = R.zoneAt(S, now);
  if (z.nextAt && now >= seek && z.nextAt - now < 30000 && g.warned !== z.nextAt) { g.warned = z.nextAt; toast(`Zone shrinks to ${fmtM(z.nextR)} in 30s`); buzz(120); }
}

function hud(now) {
  const mine = S.players[me.id]; if (!mine?.r) return;
  const { seek, end } = R.times(S), out = mine.st !== 'in';
  const role = $('#role');
  role.className = 'role ' + (out ? 'x' : mine.r);
  role.textContent = out ? (mine.st === 'caught' ? 'Caught' : 'Out') : mine.r === 'h' ? 'Hider' : 'Seeker';
  const hiding = now < seek;
  setHTML($('#clock'), S.phase === 'end' ? '00:00' : hiding ? `<small>Hide</small>${mmss(seek - now)}` : mmss(end - now));
  const lp = R.lastPing(S, now), nextPing = lp === null ? null : lp + S.set.ping * 1000 - now;
  const pc = $('#c-ping');
  pc.textContent = hiding ? (mine.r === 'h' ? 'Run & hide!' : 'Seekers wait') : `Ping in ${mmss(nextPing)}`;
  pc.classList.toggle('hot', !hiding && nextPing < 10000);
  const z = R.zoneAt(S, now);
  $('#c-zone').textContent = `Zone ${fmtM(z.r)}${z.nextAt && !hiding ? ` · shrinks ${mmss(z.nextAt - now)}` : ''}`;
  const ps = Object.values(S.players), total = ps.filter(p => p.o === 'h').length;
  $('#c-left').textContent = `${ps.filter(p => p.r === 'h' && p.st === 'in').length}/${total}`;
  const ptt = $('#ptt'); ptt.disabled = out || S.phase !== 'play';
  ptt.classList.toggle('s', mine.r === 's');
}

function renderPlayers() {
  const mine = S.players[me.id], now = hostNow(), canTag = S.phase === 'play' && now >= R.times(S).seek && mine?.st === 'in';
  const ids = Object.keys(S.players).sort((a, b) => (S.players[a].r > S.players[b].r) - (S.players[a].r < S.players[b].r));
  setHTML($('#glist'), ids.map(id => {
    const p = S.players[id], by = S.players[p.by]?.n;
    const status = p.r === 's' ? (p.o === 'h' ? `Seeking · caught${by ? ' by ' + esc(by) : ''}` : 'Seeking')
      : p.st === 'in' ? 'Hiding' : p.st === 'caught' ? `Caught${by ? ' by ' + esc(by) : ''}` : 'Out of the zone';
    let btn = '';
    if (canTag && p.r === 'h' && p.st === 'in') {
      if (mine.r === 's' && id !== me.id) btn = `<button class="act s" data-tag="${esc(id)}">Caught</button>`;
      if (id === me.id) btn = `<button class="act" data-tag="${esc(id)}">I got caught</button>`;
    }
    return `<li><div class="av ${p.st === 'in' ? p.r : 'x'}">${esc(ini(p.n))}</div><div class="nm"><b>${esc(p.n)}${id === me.id ? ' (you)' : ''}</b><small>${status}</small></div>${btn}</li>`;
  }).join(''));
}
$('#btn-players').onclick = () => { renderPlayers(); openM('#m-players'); };
$('#glist').onclick = e => {
  const id = e.target.closest('[data-tag]')?.dataset.tag; if (!id) return;
  const self = id === me.id, name = S.players[id]?.n;
  ask(self ? 'Got caught?' : `Caught ${name}?`, self ? 'Be honest — the seekers will know.' : 'Only tap this if you really tagged them.', 'Yes, caught', () => {
    send({ t: 'caught', id, by: self ? null : me.id }); closeM('#m-players');
  });
};
$('#btn-quit').onclick = () => ask('Leave the game?', room?.host ? 'You are the host. Leaving ends the game for everyone.' : 'You can rejoin with the same code.', 'Leave', leave);

function showEnd() {
  if ($('#end').classList.contains('on')) return;
  overlay(null); $('#outbar').classList.remove('on'); closeM('#m-players');
  const sw = S.win === 's', ps = Object.values(S.players), { seek } = R.times(S);
  const t = $('#end-t'); t.textContent = sw ? 'Seekers win' : 'Hiders win'; t.className = sw ? 's' : 'h';
  const lastCatch = Math.max(0, ...ps.map(p => p.at || 0));
  const alive = ps.filter(p => p.r === 'h' && p.st === 'in').length;
  $('#end-p').textContent = sw ? `Every hider found in ${mmss(lastCatch - seek)}.` : `${alive} hider${alive > 1 ? 's' : ''} survived ${S.set.minutes} minutes.`;
  setHTML($('#end-list'), ps.map(p => {
    const by = S.players[p.by]?.n;
    const fate = p.o === 's' ? 'Seeker' : p.st === 'out' ? 'Left the zone' : p.r === 's' || p.st === 'caught' ? `Caught${by ? ' by ' + esc(by) : ''} at ${mmss(p.at - seek)}` : 'Never found';
    return `<li><div class="av ${p.o}">${esc(ini(p.n))}</div><div class="nm"><b>${esc(p.n)}</b><small>${fate}</small></div></li>`;
  }).join(''));
  $('#btn-again').textContent = room.host ? 'Play again' : 'Waiting…';
  $('#btn-again').disabled = !room.host;
  $('#end').classList.add('on');
  buzz(sw === (S.players[me.id]?.o === 's') ? [100, 50, 100, 50, 300] : 400);
  lock?.release?.(); lock = null;
}
$('#btn-again').onclick = () => { if (!room?.host) return; R.toLobby(S); pushState(); };
$('#btn-end-leave').onclick = () => leave();

setInterval(() => {
  if (!S || !room || S.phase === 'lobby') return;
  const now = hostNow();
  if (S.phase === 'play') playTick(now);
  hud(now); drawMap();
}, 250);

// ---------- walkie-talkie ----------
const ptt = $('#ptt');
let rec = null, holding = false;
const b64 = blob => new Promise(r => { const f = new FileReader(); f.onload = () => r(f.result.split(',')[1]); f.readAsDataURL(blob); });
ptt.onpointerdown = async e => {
  const mine = S?.players[me.id]; if (!mine || mine.st !== 'in' || holding) return;
  holding = true; ptt.setPointerCapture(e.pointerId); ptt.classList.add('rec'); buzz(25);
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    if (!holding) return stream.getTracks().forEach(t => t.stop());
    const mime = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4'].find(m => window.MediaRecorder?.isTypeSupported(m));
    const r = new MediaRecorder(stream, { ...(mime && { mimeType: mime }), audioBitsPerSecond: 24000 });
    const chunks = [], t0 = Date.now(), team = mine.r;
    r.ondataavailable = ev => chunks.push(ev.data);
    r.onstop = async () => {
      stream.getTracks().forEach(t => t.stop());
      if (Date.now() - t0 < 400) return;
      const blob = new Blob(chunks, { type: r.mimeType || mime || 'audio/webm' });
      room?.net.pub('v', { id: me.id, team, m: blob.type, a: await b64(blob) });
    };
    r.start(); rec = r;
    setTimeout(() => rec === r && stopRec(), 20000);
  } catch { stopRec(); toast('Allow the microphone to use the walkie-talkie'); }
};
function stopRec() {
  holding = false; ptt.classList.remove('rec');
  if (rec?.state === 'recording') rec.stop();
  rec = null;
}
ptt.onpointerup = ptt.onpointercancel = stopRec;
ptt.oncontextmenu = e => e.preventDefault();

const vq = []; let playing = false;
function onVoice(o) {
  const mine = S?.players[me.id];
  if (!mine || o.id === me.id || mine.st !== 'in' || o.team !== mine.r) return;   // teams never hear each other
  if (!/^audio\/[\w.+-]+(;\s*codecs=[\w.]+)?$/.test(o.m || '') || typeof o.a !== 'string') return;
  vq.push(o); if (!playing) playNext();
}
function playNext() {
  const o = vq.shift(), t = $('#talking');
  if (!o) { playing = false; t.classList.remove('on'); return; }
  playing = true;
  t.innerHTML = `<i></i><i></i><i></i>${esc(S?.players[o.id]?.n || 'Teammate')}`; t.classList.add('on'); buzz(30);
  const a = new Audio(`data:${o.m};base64,${o.a}`);
  a.onended = a.onerror = playNext; a.play().catch(playNext);
}

// ---------- home ----------
$('#mycode').textContent = me.id;
$('#name').value = me.name;
$('#name').oninput = e => { me.name = e.target.value.trim().slice(0, 20); localStorage.cc_name = me.name; };
function needName() {
  if (me.name) return false;
  const f = $('#name-field'); f.classList.remove('shake'); void f.offsetWidth; f.classList.add('shake');
  $('#name').focus(); buzz(40); return true;
}
$('#btn-host').onclick = () => !needName() && enter(me.id, true);
$('#btn-join').onclick = () => { if (needName()) return; $('#join-code').value = ''; openM('#m-join'); setTimeout(() => $('#join-code').focus(), 250); };
$('#join-code').oninput = e => { e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''); };
$('#join-code').onkeydown = e => e.key === 'Enter' && $('#btn-join-go').click();
$('#btn-join-go').onclick = () => {
  const code = $('#join-code').value;
  if (code.length !== 6) return toast('Codes are 6 characters');
  if (code === me.id) return toast('That’s your own code — tap Host instead');
  closeM('#m-join'); enter(code, false);
};

// ---------- updates ----------
const newer = (a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); return false; };
async function checkUpdate() {
  if (!native) return;
  const U = Cap.registerPlugin('CapacitorUpdater');
  try {
    const r = await (await fetch(UPDATE_BASE + 'version.json', { cache: 'no-store' })).json();
    if (!newer(r.version, VERSION)) return;
    const b = await U.download({ version: r.version, url: UPDATE_BASE + r.zip });
    $('#update-t').textContent = `Update ${r.version} is ready`;
    $('#update').classList.add('on');
    $('#btn-update').onclick = () => U.set({ id: b.id });
  } catch {}
}
if (native) Cap.registerPlugin('CapacitorUpdater').notifyAppReady().catch(() => {});
fetch('v.json').then(r => r.json()).then(v => { VERSION = v.version; $('#ver').textContent = 'v' + VERSION; checkUpdate(); }).catch(() => {});

// Rejoin after a crash / app kill mid-game.
const saved = JSON.parse(localStorage.cc_room || 'null');
if (saved && me.name && Date.now() - saved.at < 4 * 3600e3 && !qs.has('id')) enter(saved.code, saved.host);
