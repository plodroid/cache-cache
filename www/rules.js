// Game rules. Pure functions on the shared state S; the host runs apply/check and
// broadcasts S, everyone derives timers from S + host clock so all phones agree.
export const DEF = {
  seekers: 1, minutes: 20, head: 10, ping: 120, radius: 500,
  shrink: true, shrinkEvery: 5, shrinkPct: 25, infect: true, hs: true, center: null,
};
export const COUNT = 3000;      // 3-2-1 before the reveal
export const MIN_R = 50;

export const newState = (host, name) => ({
  host, phase: 'lobby', set: { ...DEF }, players: { [host]: { n: name } }, kick: [], t0: 0, win: null,
});

export function times(S) {
  const seek = S.t0 + S.set.head * 1000;
  return { reveal: S.t0, seek, end: seek + S.set.minutes * 60000 };
}

export function zoneAt(S, now) {
  const { seek } = times(S), s = S.set, every = s.shrinkEvery * 60000;
  const R = k => Math.max(MIN_R, Math.round(s.radius * (1 - s.shrinkPct / 100) ** k));
  if (!s.shrink) return { r: s.radius, nextAt: null, nextR: null };
  const k = now < seek ? 0 : Math.floor((now - seek) / every);
  return { r: R(k), nextAt: seek + (k + 1) * every, nextR: R(k + 1) };
}

// Host-time of the latest ping (first ping fires the moment seeking starts).
export function lastPing(S, now) {
  const { seek } = times(S), p = S.set.ping * 1000;
  return now < seek ? null : seek + Math.floor((now - seek) / p) * p;
}

export function start(S, now, rand = Math.random) {
  const ids = Object.keys(S.players);
  for (let i = ids.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [ids[i], ids[j]] = [ids[j], ids[i]]; }
  const k = Math.min(Math.max(S.set.seekers, 1), ids.length - 1);
  ids.forEach((id, i) => { const r = i < k ? 's' : 'h'; Object.assign(S.players[id], { r, o: r, st: 'in', by: null, at: 0 }); });
  S.phase = 'play'; S.t0 = now + COUNT + 1500; S.win = null;
}

export function toLobby(S) {
  S.phase = 'lobby'; S.win = null; S.t0 = 0;
  for (const p of Object.values(S.players)) { delete p.r; delete p.o; delete p.st; delete p.by; delete p.at; }
}

// Returns true when S changed.
export function apply(S, ev, now) {
  const p = S.players[ev.id];
  if (ev.t === 'loc' && S.phase === 'lobby' && !p && !S.kick.includes(ev.id) && ev.n) {
    S.players[ev.id] = { n: String(ev.n).slice(0, 20) }; return true;
  }
  if (ev.t === 'bye' && S.phase === 'lobby' && p && ev.id !== S.host) { delete S.players[ev.id]; return true; }
  if (S.phase !== 'play' || !p || p.r !== 'h' || p.st !== 'in') return false;
  if (ev.t === 'caught' && now >= times(S).seek) {
    p.by = ev.by || null; p.at = now;
    if (S.set.infect) p.r = 's'; else p.st = 'caught';
    return true;
  }
  if (ev.t === 'out') { p.st = 'out'; p.at = now; return true; }
  return false;
}

// Sets S.win and returns true when the game just ended.
export function check(S, now) {
  if (S.phase !== 'play' || now < S.t0) return false;
  const hiding = Object.values(S.players).some(p => p.r === 'h' && p.st === 'in');
  if (!hiding) S.win = 's'; else if (now >= times(S).end) S.win = 'h'; else return false;
  S.phase = 'end'; return true;
}

// Metres between two [lat, lng].
export function dist(a, b) {
  const R = 6371000, toR = Math.PI / 180;
  const dLat = (b[0] - a[0]) * toR, dLng = (b[1] - a[1]) * toR;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * toR) * Math.cos(b[0] * toR) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
