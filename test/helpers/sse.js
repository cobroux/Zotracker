'use strict';

/** Ouvre un flux SSE et lit ses événements en arrière-plan : { status, events, close() }. */
async function openStream(url, headers = {}) {
  const ctrl = new AbortController();
  const res = await fetch(url, { headers, signal: ctrl.signal });
  const events = [];
  const stream = { status: res.status, events, close: () => ctrl.abort() };
  if (res.status !== 200) {
    await res.body.cancel();
    return stream;
  }
  (async () => {
    const dec = new TextDecoder();
    let buf = '';
    try {
      for await (const chunk of res.body) {
        buf += dec.decode(chunk, { stream: true });
        const parts = buf.split('\n\n');
        buf = parts.pop();
        for (const part of parts) {
          const event = /^event: (.*)$/m.exec(part);
          const data = /^data: (.*)$/m.exec(part);
          if (event && data) events.push({ event: event[1], data: JSON.parse(data[1]) });
        }
      }
    } catch { /* flux fermé */ }
  })();
  return stream;
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** Attend que la condition soit vraie, au plus `ms`. */
async function until(cond, ms = 2000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('condition attendue non remplie');
    await wait(10);
  }
}

module.exports = { openStream, wait, until };
