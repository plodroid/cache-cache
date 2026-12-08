// Tiny MQTT 3.1.1 (QoS 0) client over WebSocket + AES-GCM room encryption.
// ponytail: free public broker, no auth. Payloads are encrypted with a key derived
// from the room code, so the broker only sees noise. Swap BROKER for your own
// (e.g. HiveMQ Cloud free tier) if it ever gets flaky.
export const BROKER = 'wss://broker.emqx.io:8084/mqtt';

const te = new TextEncoder(), td = new TextDecoder();
const cat = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};
const str = s => { const b = te.encode(s); return cat(Uint8Array.of(b.length >> 8, b.length & 255), b); };
const pkt = (head, body) => {
  const len = []; let n = body.length;
  do { let d = n % 128; n = Math.floor(n / 128); if (n) d |= 128; len.push(d); } while (n);
  return cat(Uint8Array.of(head, ...len), body);
};
const sha = async s => new Uint8Array(await crypto.subtle.digest('SHA-256', te.encode(s)));
const hex = b => [...b].map(x => x.toString(16).padStart(2, '0')).join('');

export async function roomKeys(code) {
  code = code.toUpperCase();
  const key = await crypto.subtle.importKey('raw', await sha('cc-key:' + code), 'AES-GCM', false, ['encrypt', 'decrypt']);
  return { key, base: 'cc1/' + hex(await sha('cc-topic:' + code)).slice(0, 20) };
}

async function seal(key, obj) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  return cat(iv, new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, te.encode(JSON.stringify(obj)))));
}
async function open(key, b) {
  return JSON.parse(td.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b.subarray(0, 12) }, key, b.subarray(12))));
}

// onMsg(sub, obj, retained) ; onStatus(bool online)
export async function joinRoom(code, onMsg, onStatus = () => {}) {
  const { key, base } = await roomKeys(code);
  let ws, buf = new Uint8Array(0), alive = true, ping, retry = 1000;

  const connect = () => {
    ws = new WebSocket(BROKER, 'mqtt');
    ws.binaryType = 'arraybuffer';
    ws.onopen = () => {
      const id = 'cc' + Math.random().toString(36).slice(2, 12);
      ws.send(pkt(0x10, cat(str('MQTT'), Uint8Array.of(4, 2, 0, 60), str(id))));
      ws.send(pkt(0x82, cat(Uint8Array.of(0, 1), str(base + '/#'), Uint8Array.of(0))));
      ping = setInterval(() => ws.readyState === 1 && ws.send(Uint8Array.of(0xC0, 0)), 25000);
    };
    ws.onmessage = e => { buf = cat(buf, new Uint8Array(e.data)); drain(); };
    ws.onclose = () => {
      clearInterval(ping); onStatus(false);
      if (alive) setTimeout(connect, retry = Math.min(retry * 2, 8000));
    };
    ws.onerror = () => ws.close();
  };

  const drain = () => {
    for (;;) {
      let mul = 1, len = 0, i = 1, d;
      do { if (i >= buf.length) return; d = buf[i++]; len += (d & 127) * mul; mul *= 128; } while (d & 128);
      if (buf.length < i + len) return;
      const head = buf[0], body = buf.subarray(i, i + len);
      buf = buf.slice(i + len);
      if (head >> 4 === 2) { retry = 1000; onStatus(true); }            // CONNACK
      if (head >> 4 === 3) {                                              // PUBLISH
        const tl = (body[0] << 8) | body[1];
        const topic = td.decode(body.subarray(2, 2 + tl));
        const payload = body.subarray(2 + tl + (head & 6 ? 2 : 0));
        if (!payload.length) continue;
        open(key, payload).then(o => onMsg(topic.slice(base.length + 1), o, !!(head & 1)), () => {});
      }
    }
  };

  connect();
  return {
    async pub(sub, obj, retain = false) {
      if (ws.readyState !== 1) return false;
      const payload = obj == null ? new Uint8Array(0) : await seal(key, obj);
      ws.send(pkt(0x30 | (retain ? 1 : 0), cat(str(base + '/' + sub), payload)));
      return true;
    },
    close() { alive = false; clearInterval(ping); try { ws.send(Uint8Array.of(0xE0, 0)); ws.close(); } catch {} },
  };
}
