'use strict';

// Toutes les routes /api/admin : la session d'un compte ne lit ni ne modifie rien chez un autre.
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const { twoAccounts } = require('../helpers/two-accounts');
const { openStream } = require('../helpers/sse');
const { defaultSession } = require('../../server/core/store');

const ntfyTopics = [];
const ntfy = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => { ntfyTopics.push(JSON.parse(body).topic); res.end('{}'); });
});

let srv;
let base;
let a;
let b;
let cookieOf;
let close;
test.before(async () => {
  await new Promise((r) => ntfy.listen(0, '127.0.0.1', r));
  process.env.NTFY_SERVER = `http://127.0.0.1:${ntfy.address().port}`;
  ({ srv, base, a, b, cookieOf, close } = await twoAccounts());
  for (const [space, mark] of [[a, 'ALICE'], [b, 'BOB']]) fill(space, mark);
});
test.after(() => { close(); ntfy.close(); });

/** Une course complète, dont chaque texte porte la marque du compte. */
function fill(space, mark) {
  const t = Date.now() - 60_000;
  space.state.runner = { ...space.state.runner, name: `Coureur-${mark}`, bio: `bio-${mark}` };
  space.state.pushSubscriptions.push({ endpoint: `https://fcm.googleapis.com/${mark}`, keys: { p256dh: 'p', auth: 'a' } });
  Object.assign(space.activeRace(), {
    name: `Course-${mark}`,
    session: { ...defaultSession(), status: 'finished', startedAt: t - 3600_000, finishedAt: t },
    track: [{ lat: 45.1, lon: 6.1, t, along: 0 }],
    messages: [{ id: `message-${mark}`, text: `texte-${mark}`, t }],
    cheers: [{ id: `cheer-${mark}`, t, name: `Léa-${mark}`, text: 'Allez', status: 'new' }],
    cheersCfg: { enabled: true, publish: true },
    safety: { alerts: [], fired: {}, sos: { id: `sos-${mark}`, level: 'sos', title: `SOS-${mark}`, body: 'x', delivered: true } },
  });
}

const NEW_PASSWORD = 'nouveau-mot-de-passe';
/** Route -> requête et réponse attendue pour Bob ; `:id` reçoit l'identifiant d'Alice (`id`). */
const ROUTES = {
  'GET /config': { status: 200 },
  'GET /stream': { status: 200, stream: true },
  'PUT /runner': { body: { name: 'Bob' }, status: 200 },
  'POST /sos': { body: { lat: 1, lon: 2 }, status: 200 },
  'PUT /safety': { body: {}, status: 200 },
  'POST /safety/new-channel': { status: 200 },
  'POST /safety/test': { status: 200 },
  'PUT /alerts': { body: {}, status: 200 },
  'POST /alerts/test': { status: 200, prepare: (s) => { s.state.pushSubscriptions = []; } },
  'POST /tracker-key/rotate': { status: 200 },
  'PUT /map': { body: { provider: 'osm' }, status: 403 },
  'PUT /privacy': { body: { mode: 'link' }, status: 200 },
  'POST /privacy/new-link': { status: 200 },
  'POST /races': { body: { name: 'Autre' }, status: 200 },
  'PUT /races/:id': { id: 'race', body: { name: 'volée' }, status: 404 },
  'DELETE /races/:id': { id: 'race', status: 404 },
  'POST /races/:id/activate': { id: 'race', status: 404 },
  'POST /races/:id/course': { id: 'race', body: { gpx: '<gpx/>' }, status: 404 },
  'DELETE /races/:id/course': { id: 'race', status: 404 },
  'GET /cheers': { status: 200 },
  'PUT /cheers/config': { body: { enabled: true, publish: true }, status: 200 },
  'POST /cheers/:id/publish': { id: 'cheer', status: 404 },
  'POST /cheers/:id/unpublish': { id: 'cheer', status: 404 },
  'DELETE /cheers/:id': { id: 'cheer', status: 404 },
  'POST /recap/:id/mode': { id: 'race', body: { mode: 'public' }, status: 404 },
  'POST /session/resume': { status: 200 },
  'POST /session/finish': { status: 200 },
  'POST /session/reset': { status: 200 },
  'POST /session/start': { body: {}, status: 200 },
  'POST /positions': { body: { points: [{ lat: 45, lon: 6 }] }, status: 200 },
  'POST /messages': { body: { text: 'Salut' }, status: 200, prepare: (s) => { s.state.pushSubscriptions = []; } },
  'DELETE /messages/:id': { id: 'message', status: 200 }, // filtre sur la course en ligne du compte : sans effet
  'POST /sim/start': { body: {}, status: 409 },
  'POST /sim/mode': { body: { detour: true }, status: 409 },
  'POST /sim/stop': { status: 200 },
  'PUT /password': { body: { current: 'mot-de-passe-de-bob', next: NEW_PASSWORD }, status: 200 },
  'POST /2fa/setup': { status: 200 },
  'POST /2fa/enable': { body: { code: '000000' }, status: 400 },
  'POST /2fa/disable': { body: { password: NEW_PASSWORD, code: '000000' }, status: 200 },
  'POST /2fa/recovery': { body: { code: '000000' }, status: 409 },
  'POST /logout-all': { status: 200 },
};

/** Routes réellement montées sous /api/admin, lues dans les routeurs Express. */
function declaredRoutes() {
  const { requireAdmin } = require('../../server/core/auth');
  const out = [];
  const collect = (stack) => {
    for (const layer of stack) {
      if (layer.route) {
        const paths = [layer.route.path].flat();
        for (const m of Object.keys(layer.route.methods)) for (const p of paths) out.push(`${m.toUpperCase()} ${p}`);
      } else if (layer.handle.stack) collect(layer.handle.stack);
    }
  };
  const top = srv.app.router.stack;
  collect(top.filter((l) => l.handle.stack && l.handle.stack.some((x) => x.handle === requireAdmin)));
  const direct = top.filter((l) => l.route && String(l.route.path).startsWith('/api/admin/'));
  for (const l of direct) for (const m of Object.keys(l.route.methods)) out.push(`${m.toUpperCase()} ${l.route.path.replace('/api/admin', '')}`);
  return out.sort();
}

async function call(name, spec, me, other) {
  const [method, path] = name.split(' ');
  const race = other.state.races[0];
  const id = { race: race.id, cheer: race.cheers[0].id, message: race.messages[0].id }[spec.id];
  const url = `${base}/api/admin${path.replace(':id', id)}`;
  const headers = me ? { cookie: cookieOf(me), Origin: base } : { Origin: base };
  if (spec.stream) {
    const s = await openStream(url, headers);
    const text = JSON.stringify(s.events);
    s.close();
    return { status: s.status, text };
  }
  const res = await fetch(url, { method, headers: { ...headers, 'Content-Type': 'application/json' }, body: method === 'GET' ? undefined : JSON.stringify(spec.body || {}) });
  return { status: res.status, text: await res.text() };
}

/** Tout ce qui ne doit ni sortir ni changer chez un compte. */
const snapshot = (s) => structuredClone({ state: s.state, account: s.account, keys: [s.secrets.trackerKey, s.secrets.sosKey], sim: s.sim, pendingTotp: s.pendingTotp });
const privateValues = (s, mark) => [mark, s.id, s.account.slug, s.secrets.trackerKey, s.secrets.sosKey, s.state.safetySettings.ntfyTopic, s.state.privacy.viewKey, ...s.state.races.map((r) => r.id)];

test('aucun état global exporté', () => {
  const ctx = require('../../server/core/context');
  for (const k of ['store', 'state', 'secrets', 'push', 'activeRace', 'alertSettings']) assert.ok(!(k in ctx), k);
});

test('la table couvre toutes les routes /api/admin déclarées', () => {
  assert.deepStrictEqual(declaredRoutes(), Object.keys(ROUTES).sort());
});

test('sans session : 401 sur toute la table', async () => {
  for (const [name, spec] of Object.entries(ROUTES)) assert.strictEqual((await call(name, spec, null, a)).status, 401, name);
});

test('session de Bob, identifiants d’Alice : rien ne sort de chez Alice et rien n’y change', async () => {
  const before = snapshot(a);
  const secret = privateValues(a, 'ALICE');
  for (const [name, spec] of Object.entries(ROUTES)) {
    if (spec.prepare) spec.prepare(b);
    const { status, text } = await call(name, spec, b, a);
    assert.strictEqual(status, spec.status, `${name} : ${text}`);
    for (const v of secret) assert.ok(!text.includes(v), `${name} renvoie « ${v} »`);
    assert.deepStrictEqual(snapshot(a), before, `${name} a modifié le compte d’Alice`);
  }
  assert.ok(ntfyTopics.length > 0);
  assert.ok(!ntfyTopics.includes(a.state.safetySettings.ntfyTopic));
});

test('session du propriétaire, identifiants de Bob : même cloisonnement', async () => {
  fill(b, 'BOB');
  const before = snapshot(b);
  const secret = privateValues(b, 'BOB').filter((v) => v !== 'bob');
  for (const [name, spec] of Object.entries(ROUTES)) {
    if (spec.prepare) spec.prepare(a);
    const { status, text } = await call(name, spec, a, b);
    assert.ok(status < 500 && status !== 401, `${name} : ${status}`);
    if (spec.status === 404) assert.strictEqual(status, 404, name);
    for (const v of secret) assert.ok(!text.includes(v), `${name} renvoie « ${v} »`);
    assert.deepStrictEqual(snapshot(b), before, `${name} a modifié le compte de Bob`);
  }
});

test('fond de carte : réservé au propriétaire, ses clés ne sortent pas', async () => {
  const put = (space, body) => fetch(`${base}/api/admin/map`, { method: 'PUT', headers: { 'Content-Type': 'application/json', cookie: cookieOf(space), Origin: base }, body: JSON.stringify(body) });
  const body = { provider: 'maptiler', maptilerKey: 'cle-maptiler-alice' };
  assert.strictEqual((await put(b, body)).status, 403);
  assert.strictEqual((await put(a, body)).status, 200);
  const cfg = await fetch(`${base}/api/admin/config`, { headers: { cookie: cookieOf(b) } });
  const text = await cfg.text();
  assert.ok(!text.includes('cle-maptiler-alice'));
  assert.strictEqual(JSON.parse(text).map.provider, 'maptiler', 'fond de carte du site');
  assert.match(await (await fetch(`${base}/tiles.js`)).text(), /maptiler/);
});
