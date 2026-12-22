'use strict';

// Flux ouverts : un lecteur bloqué ou une session révoquée n'atteint ni le serveur ni les données.
const test = require('node:test');
const assert = require('node:assert');
const net = require('net');
const { twoAccounts } = require('../helpers/two-accounts');
const { openStream, until, wait } = require('../helpers/sse');

let base;
let a;
let b;
let cookieOf;
let close;
let hub;
test.before(async () => {
  ({ base, a, b, cookieOf, close } = await twoAccounts());
  hub = require('../../server/core/hub');
});
test.after(() => close());

const call = (method, url, body, space) => fetch(base + url, { method, headers: { 'Content-Type': 'application/json', Origin: base, cookie: cookieOf(space) }, body: JSON.stringify(body) });

/** Supporter qui ouvre le flux puis ne lit plus rien : les données s'accumulent côté serveur. */
async function stalledClient(space) {
  const socket = net.connect(new URL(base).port, '127.0.0.1');
  socket.on('error', () => {});
  socket.pause();
  socket.write(`GET /api/stream?c=${space.account.slug}&k=${space.state.privacy.viewKey} HTTP/1.1\r\nHost: x\r\n\r\n`);
  await until(() => space.clients.size === 1);
  const [res] = space.clients;
  for (let i = 0; i < 20 && !res.writableLength; i++) {
    hub.broadcast(space, 'full', 'x'.repeat(4_000_000));
    await wait(5);
  }
  assert.ok(res.writableLength, 'le flux est bien bloqué');
  return socket;
}

test('lecteur bloqué : nouveau lien ou passage en privé, puis diffusion, sans faire tomber le serveur', async () => {
  for (const change of [() => call('POST', '/api/admin/privacy/new-link', {}, a), () => call('PUT', '/api/admin/privacy', { mode: 'link' }, a)]) {
    const socket = await stalledClient(a);
    try {
      assert.strictEqual((await change()).status, 200);
      assert.strictEqual(a.clients.size, 0, 'retiré aussitôt de la diffusion');
      hub.broadcastFull(a);
      await wait(20);
      assert.strictEqual((await fetch(`${base}/healthz`)).status, 200);
    } finally {
      socket.destroy();
    }
  }
});

test('session révoquée : son flux admin est coupé, pas celui des autres comptes', async () => {
  const admA = await openStream(`${base}/api/admin/stream`, { cookie: cookieOf(a) });
  const admB = await openStream(`${base}/api/admin/stream`, { cookie: cookieOf(b) });
  try {
    await until(() => a.adminClients.size === 1 && b.adminClients.size === 1);
    assert.strictEqual((await call('POST', '/api/admin/logout-all', {}, a)).status, 200);
    assert.strictEqual(a.adminClients.size, 0);
    assert.strictEqual(b.adminClients.size, 1);
    hub.broadcastAdmin(a, 'safety', { id: 'sos' });
    await wait(50);
    assert.deepStrictEqual(admA.events, []);
  } finally {
    admA.close();
    admB.close();
  }
});

test('clés renouvelées : l’écran SOS ouvert avec l’ancienne clé est coupé', async () => {
  const stream = await openStream(`${base}/api/sos/cheers?key=${b.secrets.sosKey}`);
  try {
    await until(() => b.sosClients.size === 1);
    assert.strictEqual((await call('POST', '/api/admin/tracker-key/rotate', {}, b)).status, 200);
    assert.strictEqual(b.sosClients.size, 0);
  } finally {
    stream.close();
  }
});
