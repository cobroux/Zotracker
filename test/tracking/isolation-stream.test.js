'use strict';

// Temps réel, état public et récap : rien ne passe d'un compte à l'autre.
const test = require('node:test');
const assert = require('node:assert');
const { twoAccounts } = require('../helpers/two-accounts');
const { openStream, wait, until } = require('../helpers/sse');
const { defaultSession, newRace } = require('../../server/core/store');

let base;
let a;
let b;
let cookieOf;
let close;
let hub;
const streams = [];
const open = async (path, headers) => {
  const s = await openStream(base + path, headers);
  streams.push(s);
  return s;
};
test.before(async () => {
  delete process.env.PUBLIC_TRACK_MASK_M; // défaut : 300 m
  ({ base, a, b, cookieOf, close } = await twoAccounts());
  hub = require('../../server/core/hub');
});
test.after(() => {
  for (const s of streams) s.close();
  close();
});

const T0 = Date.now() - 600_000;
const track = (n) => Array.from({ length: n }, (_, i) => ({ lat: 45 + i * 0.001, lon: 6, t: T0 + i * 60_000, along: i * 111 }));
const runningRace = (space, points = []) => {
  const race = space.activeRace();
  race.session = { ...defaultSession(), status: 'running', startedAt: T0 };
  race.track = points;
  return race;
};
const keyOf = (space) => space.state.privacy.viewKey;
const get = (path, cookie) => fetch(base + path, { headers: cookie ? { cookie } : {} });

test('une position de A n’atteint que les flux de A (public et admin)', async () => {
  runningRace(a);
  runningRace(b);
  const pubA = await open('/api/stream?c=alice');
  const pubB = await open(`/api/stream?c=bob&k=${keyOf(b)}`);
  const admA = await open('/api/admin/stream', { cookie: cookieOf(a) });
  const admB = await open('/api/admin/stream', { cookie: cookieOf(b) });
  await until(() => pubA.events.length && pubB.events.length);
  assert.strictEqual(pubA.events[0].data.race.name, 'Course de alice');
  assert.strictEqual(pubB.events[0].data.race.name, 'Course de bob');
  assert.strictEqual(pubB.events[0].data.runner.name, 'bob');
  pubA.events.length = 0;
  pubB.events.length = 0;

  assert.strictEqual((await get(`/api/ingest?key=${a.secrets.trackerKey}&lat=45&lon=6`)).status, 200);
  await until(() => pubA.events.some((e) => e.event === 'positions'));
  hub.broadcastAdmin(a, 'safety', { id: 'x' });
  await until(() => admA.events.length);
  await wait(300);
  assert.deepStrictEqual(pubB.events, []);
  assert.deepStrictEqual(admB.events, []);
  assert.strictEqual(b.activeRace().track.length, 0);
});

test('notifyIfActive ne diffuse que la course en ligne de cet espace', async () => {
  const pubA = await open('/api/stream?c=alice');
  const pubB = await open(`/api/stream?c=bob&k=${keyOf(b)}`);
  await until(() => pubA.events.length && pubB.events.length);
  hub.notifyIfActive(b, b.activeRace());
  hub.notifyIfActive(b, a.activeRace());
  await until(() => pubB.events.length === 2);
  await wait(100);
  assert.strictEqual(pubB.events.length, 2);
  assert.strictEqual(pubB.events[1].data.race.name, 'Course de bob');
  assert.strictEqual(pubA.events.length, 1);
});

test('connecté en A, la page de Bob reste celle d’un anonyme : trace masquée', async () => {
  runningRace(b, track(10));
  const url = `/api/state?c=bob&k=${keyOf(b)}`;
  const strip = async (res) => ({ ...(await res.json()), serverTime: 0 });
  const anonymous = await strip(await get(url));
  assert.deepStrictEqual(await strip(await get(url, cookieOf(a))), anonymous);
  assert.ok(anonymous.track.length > 0 && anonymous.track.length < 10);
  assert.strictEqual((await (await get('/api/state?c=bob', cookieOf(b))).json()).track.length, 10, 'Bob voit tout');

  const stream = await open(`/api/stream?c=bob&k=${keyOf(b)}`, { cookie: cookieOf(a) });
  await until(() => stream.events.length);
  assert.strictEqual(stream.events[0].data.track.length, anonymous.track.length);
  hub.broadcastFull(b);
  await until(() => stream.events.length === 2);
  assert.strictEqual(stream.events[1].data.track.length, anonymous.track.length);
});

test('connecté en A sans la clé de Bob : 403 partout ; récap de Bob cloisonné', async () => {
  const done = (space, name) => {
    const race = newRace({ name, track: track(10), session: { ...defaultSession(), status: 'finished', startedAt: T0, finishedAt: T0 + 600_000 } });
    space.state.races.push(race);
    return race;
  };
  const raceA = done(a, 'Finie alice');
  const raceB = done(b, 'Finie bob');
  const cookie = cookieOf(a);
  assert.strictEqual((await get('/api/state?c=bob', cookie)).status, 403);
  assert.strictEqual((await open('/api/stream?c=bob', { cookie })).status, 403);
  assert.strictEqual((await get(`/api/recap/${raceB.id}?c=bob`, cookie)).status, 403);
  assert.strictEqual((await get(`/api/recap/${raceB.id}?c=bob&k=${keyOf(a)}`, cookie)).status, 403);
  assert.strictEqual((await get(`/api/recap/${raceB.id}?c=bob&k=${keyOf(b)}`)).status, 200);

  assert.strictEqual((await get(`/api/recap/${raceA.id}?c=alice`)).status, 200);
  assert.strictEqual((await get(`/api/recap/${raceA.id}?c=bob&k=${keyOf(b)}`)).status, 404);
  assert.strictEqual((await get(`/api/recap/${raceB.id}`, cookie)).status, 404, 'cherchée chez le propriétaire');

  const names = async (path, c) => (await (await get(path, c)).json()).races.map((r) => r.name);
  assert.deepStrictEqual(await names(`/api/recap?c=bob&k=${keyOf(b)}`), ['Finie bob']);
  assert.deepStrictEqual(await names('/api/recap?c=bob', cookie), []);
  assert.deepStrictEqual(await names('/api/recap?c=alice'), ['Finie alice']);
});

test('le hub n’expose plus de liste de flux commune', () => {
  for (const k of ['clients', 'adminClients', 'sosClients']) assert.ok(!(k in hub), k);
});
