import assert from 'node:assert';
import * as R from '../www/rules.js';
const S = R.newState('HOST', 'Me');
assert(R.apply(S, { t: 'loc', id: 'A', n: 'Ali' }, 0));
assert(R.apply(S, { t: 'loc', id: 'B', n: 'Bilal' }, 0));
S.kick.push('K'); assert(!R.apply(S, { t: 'loc', id: 'K', n: 'x' }, 0));
S.set.seekers = 5;                      // more seekers than allowed -> clamped to n-1
R.start(S, 1000, () => 0.5);
const roles = Object.values(S.players).map(p => p.r).sort().join('');
assert.equal(roles, 'hss');
const { seek, end } = R.times(S);
assert.equal(seek, 1000 + R.COUNT + 1500 + 10000);
// zone: 500 -> 375 after 5 min, never under 50
assert.equal(R.zoneAt(S, seek - 1).r, 500);
assert.equal(R.zoneAt(S, seek + 5 * 60000).r, 375);
assert.equal(R.zoneAt(S, seek + 500 * 60000).r, 50);
// pings every 2 min from seek start
assert.equal(R.lastPing(S, seek - 1), null);
assert.equal(R.lastPing(S, seek + 130000), seek + 120000);
const hider = Object.keys(S.players).find(id => S.players[id].r === 'h');
assert(!R.apply(S, { t: 'caught', id: hider }, seek - 1), 'no catches during head start');
assert(!R.check(S, seek));
assert(R.apply(S, { t: 'caught', id: hider, by: 'X' }, seek + 1));
assert.equal(S.players[hider].r, 's');  // infect mode
assert(R.check(S, seek + 2)); assert.equal(S.win, 's');
// hiders win on time
R.toLobby(S); S.set.infect = false; R.start(S, 0, () => 0.1);
assert(R.check(S, R.times(S).end)); assert.equal(S.win, 'h');
assert(Math.abs(R.dist([36.9, 7.76], [36.9, 7.77]) - 890) < 10);
console.log('rules ok');
