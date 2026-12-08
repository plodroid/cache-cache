// Live check against the public broker: retained state, live messages, wrong code can't read.
import { joinRoom } from '../www/net.js';
import assert from 'node:assert';
const code = 'T' + Math.random().toString(36).slice(2, 7).toUpperCase();
const got = [], wrong = [];
const wait = ms => new Promise(r => setTimeout(r, ms));
const a = await joinRoom(code, () => {});
await wait(1500);
await a.pub('s', { phase: 'lobby', big: 'x'.repeat(20000) }, true);   // > 16 KB, multi-byte length
await wait(800);
const b = await joinRoom(code, (sub, o, ret) => got.push([sub, o, ret]));
const c = await joinRoom(code.slice(0, -1) + 'Z', (s, o) => wrong.push(o));
await wait(2000);
await a.pub('p', { t: 'loc', id: 'A' });
await wait(1500);
await a.pub('s', null, true);   // clear retained
a.close(); b.close(); c.close();
assert.deepEqual(got[0].slice(0, 1), ['s']); assert.equal(got[0][1].big.length, 20000); assert.equal(got[0][2], true);
assert.deepEqual(got[1], ['p', { t: 'loc', id: 'A' }, false]);
assert.equal(wrong.length, 0);
console.log('net ok', got.length, 'msgs');
process.exit(0);
