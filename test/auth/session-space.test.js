'use strict';

// Une session n'ouvre que l'espace de son compte ; une page publique est choisie par son nom.
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const { twoAccounts } = require('../helpers/two-accounts');
const totp = require('../../server/features/auth/totp');

let base;
let a;
let b;
let cookieOf;
let close;
let tokenSecret;
test.before(async () => {
  ({ base, a, b, cookieOf, close } = await twoAccounts());
  ({ tokenSecret } = require('../../server/core/context').siteSecrets);
});
test.after(() => close());

const get = (url, cookie) => fetch(base + url, { headers: cookie ? { cookie } : {} });
const post = (url, body, cookie) => fetch(base + url, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base, ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body) });
const configStatus = async (cookie) => (await get('/api/admin/config', cookie)).status;
/** Cookie signé avec le vrai secret, mais une charge utile quelconque. */
function forge(data) {
  const payload = Buffer.from(JSON.stringify({ exp: Date.now() + 60_000, ...data })).toString('base64url');
  return `zt_admin=${payload}.${crypto.createHmac('sha256', tokenSecret).update(`compte.${payload}`).digest('base64url')}`;
}

test('la session de Bob n’ouvre que l’espace de Bob', async () => {
  const cfg = await (await get('/api/admin/config', cookieOf(b))).json();
  assert.strictEqual(cfg.trackerKey, b.secrets.trackerKey);
  assert.deepStrictEqual(cfg.races.map((r) => r.name), ['Course de bob']);
  assert.deepStrictEqual(cfg.map, { provider: 'osm', maptilerKey: '', cartoKey: '', fromEnv: true });
  assert.strictEqual((await (await get('/api/admin/config', cookieOf(a))).json()).trackerKey, a.secrets.trackerKey);
});

test('config admin : account vaut { slug } du compte connecté, sans e-mail ni id', async () => {
  assert.deepStrictEqual((await (await get('/api/admin/config', cookieOf(b))).json()).account, { slug: 'bob' });
  assert.deepStrictEqual((await (await get('/api/admin/config', cookieOf(a))).json()).account, { slug: 'alice' });
});

test('nom absent, inconnu ou piégé', async () => {
  assert.strictEqual((await get('/api/state')).status, 200);
  for (const q of ['c=inconnu', 'c=bob&c=alice', 'c=__proto__', 'c=']) {
    for (const url of ['/api/state', '/api/access', '/api/stream', '/api/push/key']) {
      const res = await get(`${url}?${q}`);
      assert.strictEqual(res.status, 404, `${url}?${q}`);
      assert.deepStrictEqual(await res.json(), { error: 'Introuvable' });
    }
  }
  assert.deepStrictEqual(await (await get('/api/access?c=bob')).json(), { mode: 'link' });
  assert.deepStrictEqual(await (await get('/api/access?c=alice')).json(), { mode: 'public' });
  for (const c of [null, ['bob'], { a: 1 }, 'inconnu']) assert.strictEqual((await post('/api/push/unsubscribe', { c })).status, 404);
});

test('lien privé : la clé d’un coureur n’ouvre pas la page d’un autre', async () => {
  const [ka, kb] = [a, b].map((s) => s.state.privacy.viewKey);
  assert.strictEqual((await get('/api/push/key?c=bob')).status, 403);
  assert.strictEqual((await get(`/api/push/key?c=bob&k=${ka}`)).status, 403);
  assert.strictEqual((await get(`/api/push/key?c=bob&k=${kb}`)).status, 200);
  assert.strictEqual((await get('/api/push/key?c=bob', cookieOf(a))).status, 403, 'session d’un autre compte');
  assert.strictEqual((await get('/api/push/key?c=bob', cookieOf(b))).status, 200);
});

test('ancien cookie, signature modifiée, compte inconnu ou session expirée : 401', async () => {
  const version = a.secrets.sessionVersion;
  assert.strictEqual(await configStatus(forge({ uid: a.id, v: version })), 200, 'la charge utile de référence est valable');
  assert.strictEqual(await configStatus(forge({ v: version })), 401, 'cookie d’avant les comptes');
  for (const uid of ['inconnu', '__proto__', null, [a.id], 'alice']) assert.strictEqual(await configStatus(forge({ uid, v: version })), 401);
  assert.strictEqual(await configStatus(forge({ uid: a.id, v: version, exp: Date.now() - 1 })), 401);
  assert.strictEqual(await configStatus(`${cookieOf(a).slice(0, -2)}xx`), 401);
  assert.strictEqual(await configStatus(), 401);
});

test('un jeton de compte n’a pas la signature attendue par la version d’avant les comptes', () => {
  // après un retour arrière, l'ancienne version ignore `uid` : elle ouvrirait la session du propriétaire
  const [payload, sig] = cookieOf(b).split('=')[1].split('.');
  assert.notStrictEqual(sig, crypto.createHmac('sha256', tokenSecret).update(payload).digest('base64url'));
});

test('déconnecter les sessions de Bob ne déconnecte pas le propriétaire', async () => {
  const [ca, cb] = [cookieOf(a), cookieOf(b)];
  assert.strictEqual((await post('/api/admin/logout-all', {}, cb)).status, 200);
  assert.strictEqual(await configStatus(cb), 401);
  assert.strictEqual(await configStatus(ca), 200);
});

test('une activation 2FA commencée par A ne peut pas être confirmée par B', async () => {
  const { secret } = await (await post('/api/admin/2fa/setup', {}, cookieOf(a))).json();
  const code = totp.totp(secret.replace(/\s/g, ''));
  assert.strictEqual((await post('/api/admin/2fa/enable', { code }, cookieOf(b))).status, 409);
  assert.strictEqual(b.secrets.totp, null);
  const res = await post('/api/admin/2fa/enable', { code }, cookieOf(a));
  assert.strictEqual(res.status, 200);
  assert.strictEqual(await configStatus(res.headers.get('set-cookie').split(';')[0]), 200, 'cookie renouvelé pour A');
  assert.strictEqual(a.secrets.totp.enabled, true);
  assert.strictEqual(b.secrets.totp, null);
  a.secrets.update({ totp: null });
});

test('s’abonner à la page de Bob range l’abonnement chez Bob', async () => {
  const endpoint = 'https://fcm.googleapis.com/abonne-de-bob';
  const page = { c: 'bob', k: b.state.privacy.viewKey };
  const list = (s) => s.state.pushSubscriptions.map((x) => x.endpoint);
  assert.strictEqual((await post('/api/push/subscribe', { ...page, subscription: { endpoint, keys: { p256dh: 'p', auth: 'a' } } })).status, 200);
  assert.deepStrictEqual([list(a), list(b)], [[], [endpoint]]);
  assert.strictEqual((await post('/api/push/unsubscribe', { c: 'alice', endpoint })).status, 200);
  assert.deepStrictEqual(list(b), [endpoint], 'se désabonner d’Alice ne touche pas Bob');
  assert.strictEqual((await post('/api/push/unsubscribe', { ...page, endpoint })).status, 200);
  assert.deepStrictEqual(list(b), []);
});

test('changer le mot de passe de Bob ne touche que Bob', async () => {
  const [before, version] = [a.secrets.passwordHash, a.secrets.sessionVersion];
  const call = (body) => fetch(`${base}/api/admin/password`, { method: 'PUT', headers: { 'Content-Type': 'application/json', Origin: base, cookie: cookieOf(b) }, body: JSON.stringify(body) });
  assert.strictEqual((await call({ current: process.env.ADMIN_PASSWORD, next: 'nouveau-mot-de-passe' })).status, 403);
  assert.strictEqual((await call({ current: 'mot-de-passe-de-bob', next: 'nouveau-mot-de-passe' })).status, 200);
  assert.strictEqual(a.secrets.passwordHash, before);
  assert.strictEqual(a.secrets.sessionVersion, version);
});

test('compte non actif : la session ne vaut plus rien', async () => {
  const { accounts } = require('../../server/core/context');
  const cookie = cookieOf(b);
  for (const status of ['suspended', 'pending']) {
    accounts.update(b.id, { status });
    assert.strictEqual(await configStatus(cookie), 401, status);
  }
  accounts.update(b.id, { status: 'active' });
  assert.strictEqual(await configStatus(cookie), 200);
});

test('gros corps GPX : refusé sans session avant toute lecture, accepté pour tout compte connecté', async () => {
  const url = `/api/admin/races/${b.state.activeRaceId}/course`;
  const gpx = 'x'.repeat(200_000); // au-dessus de la limite des petits corps
  assert.strictEqual((await post(url, { gpx })).status, 401);
  assert.notStrictEqual((await post(url, { gpx }, cookieOf(b))).status, 401);
});
