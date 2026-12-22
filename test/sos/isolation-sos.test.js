'use strict';

// GPS, alertes, SOS, simulation, encouragements et rétention : chaque compte reste chez lui.
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const { twoAccounts } = require('../helpers/two-accounts');
const { until } = require('../helpers/sse');
const { defaultSession, newRace } = require('../../server/core/store');
const { buildCourse } = require('../../server/core/geo');

const ntfyReceived = [];
const ntfy = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    ntfyReceived.push(JSON.parse(body));
    res.end('{}');
  });
});

let base;
let a;
let b;
let cookieOf;
let close;
let notify;
let runner;
test.before(async () => {
  await new Promise((r) => ntfy.listen(0, '127.0.0.1', r));
  process.env.NTFY_SERVER = `http://127.0.0.1:${ntfy.address().port}`;
  ({ base, a, b, cookieOf, close } = await twoAccounts());
  notify = require('../../server/features/alerts/notify');
  runner = require('../../server/features/simulation/sim-runner');
});
test.after(() => {
  for (const s of [a, b]) runner.stopSim(s);
  close();
  ntfy.close();
});
test.beforeEach(() => {
  ntfyReceived.length = 0;
  for (const s of [a, b]) {
    const race = s.activeRace();
    race.session = defaultSession();
    race.track = [];
    race.safety = { alerts: [], fired: {}, sos: null };
  }
});

let ip = 0;
const post = (url, body, headers = {}) => fetch(base + url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': `10.3.0.${++ip}`, ...headers }, body: JSON.stringify(body) });
const session = (space) => ({ cookie: cookieOf(space), Origin: base });
const sosOf = (space) => space.activeRace().safety.sos;
const topics = () => ntfyReceived.map((m) => m.topic);

test('le SOS de Bob n’atteint que ses contacts', async () => {
  const res = await post('/api/sos', { key: b.secrets.sosKey, lat: 45, lon: 6 });
  assert.strictEqual(res.status, 200);
  assert.deepStrictEqual(topics(), [b.state.safetySettings.ntfyTopic]);
  assert.match(ntfyReceived[0].title, /bob/);
  assert.strictEqual(sosOf(b).delivered, true);
  assert.strictEqual(sosOf(a), null);
});

test('alarm=sos avec la clé GPS de Bob : chez Bob seulement ; cette clé ne lève pas l’alerte', async () => {
  const res = await fetch(`${base}/api/ingest?id=${b.secrets.trackerKey}&lat=45&lon=6&alarm=sos`);
  assert.strictEqual(res.status, 200);
  await until(() => ntfyReceived.length === 1);
  assert.deepStrictEqual(topics(), [b.state.safetySettings.ntfyTopic]);
  assert.strictEqual(sosOf(a), null);
  assert.strictEqual((await post('/api/sos', { key: b.secrets.trackerKey, cancel: true })).status, 403);
  assert.ok(sosOf(b));
  assert.strictEqual((await post('/api/sos', { key: b.secrets.trackerKey, cancel: true }, session(b))).status, 200, 'Bob connecté');
  assert.strictEqual(sosOf(b), null);
});

test('A, connecté, ne lève jamais le SOS de Bob avec sa session', async () => {
  await post('/api/sos', { key: a.secrets.sosKey });
  await post('/api/sos', { key: b.secrets.sosKey });
  assert.strictEqual((await post('/api/sos', { key: b.secrets.trackerKey, cancel: true }, session(a))).status, 403);
  assert.ok(sosOf(a) && sosOf(b), 'aucun SOS levé, ni chez Bob ni chez A');
  assert.strictEqual((await post('/api/sos', { cancel: true }, session(a))).status, 200);
  assert.strictEqual(sosOf(a), null);
  assert.ok(sosOf(b));
  assert.strictEqual((await post('/api/admin/sos', { cancel: true }, session(b))).status, 200);
  assert.strictEqual(sosOf(b), null);
});

test('un compte en erreur n’empêche ni les alertes ni la relance du SOS des autres', async (t) => {
  const log = t.mock.method(console, 'error', () => {});
  t.mock.method(console, 'warn', () => {});
  const race = b.activeRace();
  race.safety.sos = { id: 'sos-bob', level: 'sos', title: 'SOS', body: 'x', delivered: false };
  const { races } = a.state;
  a.state.races = null; // toute lecture des courses de A lève une erreur
  try {
    await notify.retryUndeliveredSos();
    assert.deepStrictEqual(topics(), [b.state.safetySettings.ntfyTopic]);
    assert.strictEqual(sosOf(b).delivered, true);
    const evaluated = t.mock.method(b, 'alertSettings');
    await notify.checkAllAlerts();
    assert.strictEqual(evaluated.mock.callCount(), 1, 'alertes de Bob évaluées');
    assert.strictEqual((await post('/api/sos', { key: b.secrets.sosKey })).status, 200);
  } finally {
    a.state.races = races;
  }
  const lines = log.mock.calls.map((c) => c.arguments.join(' '));
  assert.strictEqual(lines.length, 2);
  assert.ok(lines.every((l) => l.includes(a.id)));
});

test('position avec la clé de Bob : ajoutée chez Bob seulement', async () => {
  for (const s of [a, b]) s.activeRace().session = { ...defaultSession(), status: 'running', startedAt: Date.now() - 60_000 };
  a.state.lastDeviceFixAt = null;
  const res = await (await fetch(`${base}/api/ingest?key=${b.secrets.trackerKey}&lat=45&lon=6`)).json();
  assert.strictEqual(res.added, 1);
  assert.strictEqual(b.activeRace().track.length, 1);
  assert.strictEqual(a.activeRace().track.length, 0);
  assert.ok(b.state.lastDeviceFixAt);
  assert.strictEqual(a.state.lastDeviceFixAt, null);
  const admin = await (await post('/api/admin/positions', { points: [{ lat: 45.01, lon: 6 }] }, session(a))).json();
  assert.strictEqual(admin.added, 1);
  assert.strictEqual(b.activeRace().track.length, 1);
  assert.strictEqual((await fetch(`${base}/api/ingest?key=inconnue&lat=45&lon=6`)).status, 401);
});

test('deux simulations en parallèle ; arrêter celle de A laisse tourner celle de Bob', () => {
  const course = () => buildCourse(Array.from({ length: 50 }, (_, i) => ({ lat: 45 + i * 0.001, lon: 6, ele: 100 })));
  for (const s of [a, b]) {
    s.activeRace().course = course();
    assert.strictEqual(runner.startSim(s, s.activeRace(), { pace: 330, speed: 10, startKm: 0, notify: false }).active, true);
  }
  runner.setSimModes(a, { detour: true });
  assert.strictEqual(b.sim.modes.detour, false);
  runner.stopSim(a);
  assert.strictEqual(runner.simStatus(a).active, false);
  assert.strictEqual(runner.simStatus(b).active, true);
  assert.strictEqual(runner.simStatus(b).raceId, b.activeRace().id);
  assert.strictEqual(b.activeRace().session.simulated, true);
  assert.strictEqual(runner.isSimRunning(a), false);
  runner.stopSim(b);
});

test('erreur pendant un pas de simulation : elle s’arrête sans toucher au serveur', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const log = t.mock.method(console, 'error', () => {});
  const race = b.activeRace();
  runner.startSim(b, race, { pace: 330, speed: 1, startKm: 0, notify: false });
  t.mock.method(b.store, 'save', () => { throw new Error('panne'); });
  t.mock.timers.tick(3000);
  assert.strictEqual(b.sim, null);
  assert.ok(log.mock.calls.some((c) => c.arguments.join(' ').includes(b.id)));
});

test('le même encouragement de la même adresse arrive chez A puis chez Bob', async () => {
  const headers = { Origin: base, 'X-Forwarded-For': '10.4.0.1' };
  for (const s of [a, b]) {
    const body = { text: 'Allez !', name: 'Léa', c: s.account.slug, k: s.state.privacy.viewKey };
    assert.strictEqual((await post('/api/cheers', body, headers)).status, 202);
  }
  assert.strictEqual(a.activeRace().cheers.length, 1);
  assert.strictEqual(b.activeRace().cheers.length, 1);
});

test('trop d’encouragements chez A : la boîte de Bob reste ouverte', async () => {
  const send = (s, i) => post('/api/cheers', { text: `Allez ${i}`, c: s.account.slug, k: s.state.privacy.viewKey }, { Origin: base, 'X-Forwarded-For': `10.5.0.${i}` });
  let status = 202;
  for (let i = 1; i <= 40 && status === 202; i++) ({ status } = await send(a, i));
  assert.strictEqual(status, 429);
  assert.strictEqual((await send(b, 99)).status, 202);
});

test('notification d’un message de Bob : envoyée à ses abonnés seulement', async (t) => {
  const sent = [a, b].map((s) => t.mock.method(s.push, 'send', async () => ({})));
  b.state.alertSettings = { ...b.alertSettings(), messages: true };
  assert.strictEqual((await post('/api/admin/messages', { text: 'Salut' }, session(b))).status, 200);
  assert.deepStrictEqual(sent.map((m) => m.mock.callCount()), [0, 1]);
});

test('écran SOS de Bob : ses encouragements seulement, et rien n’est marqué lu chez A', async () => {
  const { openStream } = require('../helpers/sse');
  a.activeRace().cheers = [{ id: 'ca', t: 1, name: '', text: 'Pour alice', status: 'new' }];
  b.activeRace().cheers = [{ id: 'cb', t: 1, name: '', text: 'Pour bob', status: 'new' }];
  const stream = await openStream(`${base}/api/sos/cheers?key=${b.secrets.sosKey}`);
  await until(() => stream.events.length);
  stream.close();
  assert.deepStrictEqual(stream.events[0].data.items.map((i) => i.text), ['Pour bob']);
  assert.strictEqual(a.activeRace().cheers[0].status, 'new');
  assert.strictEqual((await openStream(`${base}/api/sos/cheers?key=${b.secrets.trackerKey}`)).status, 401);
});

test('la rétention efface les anciennes traces des deux comptes, même si l’un est en erreur', async (t) => {
  const { purgeOldTracks } = require('../../server/core/retention');
  const t0 = 1_700_000_000_000;
  const old = [a, b].map((s) => {
    const race = newRace({ track: [{ lat: 45, lon: 6, t: t0, along: 0 }], session: { ...defaultSession(), status: 'finished', startedAt: t0, finishedAt: t0 } });
    s.state.races.push(race);
    return race;
  });
  purgeOldTracks(t0 + 91 * 86_400_000);
  for (const race of old) assert.deepStrictEqual(race.track, []);

  t.mock.method(console, 'error', () => {});
  old[1].track = [{ lat: 45, lon: 6, t: t0, along: 0 }];
  const { races } = a.state;
  a.state.races = null;
  purgeOldTracks(t0 + 91 * 86_400_000);
  a.state.races = races;
  assert.deepStrictEqual(old[1].track, []);
});

test('notifications : le clic ouvre la page du coureur, tag propre au compte', async (t) => {
  const sent = { a: [], b: [] };
  t.mock.method(a.push, 'send', async (p) => { sent.a.push(p); });
  t.mock.method(b.push, 'send', async (p) => { sent.b.push(p); });
  notify.sendPush(b, { title: 'Bob', tag: 'start' });
  notify.sendPush(a, { title: 'Alice', tag: 'start' });
  assert.strictEqual(sent.b.length, 1);
  assert.strictEqual(sent.a.length, 1);
  assert.strictEqual(sent.b[0].url, '/c/bob');
  assert.strictEqual(sent.a[0].url, '/c/alice');
  assert.strictEqual(sent.b[0].tag, 'bob-start');
  assert.strictEqual(sent.a[0].tag, 'alice-start');
  // sans tag : aucun tag inventé
  notify.sendPush(b, { title: 'Bob' });
  assert.strictEqual(sent.b[1].tag, undefined);
});

test('alerte de test de Bob : le clic ouvre /c/bob, tag préfixé', async (t) => {
  const sent = [];
  t.mock.method(b.push, 'send', async (p) => { sent.push(p); return { sent: 0, total: 0, expired: 0 }; });
  const res = await fetch(base + '/api/admin/alerts/test', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base, cookie: cookieOf(b) }, body: '{}' });
  assert.strictEqual(res.status, 200);
  assert.strictEqual(sent.length, 1);
  assert.strictEqual(sent[0].url, '/c/bob');
  assert.match(sent[0].tag, /^bob-/);
});
