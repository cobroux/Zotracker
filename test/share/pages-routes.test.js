'use strict';

// Pages servies par coureur (/c/<nom>), accueil et redirections des anciens liens (comptes, lot 2).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { twoAccounts } = require('../helpers/two-accounts');

const PUBLIC = path.join(__dirname, '..', '..', 'public');
const NOT_FOUND = fs.readFileSync(path.join(PUBLIC, 'introuvable.html'), 'utf8');

let t;
test.before(async () => {
  t = await twoAccounts();
});
test.after(() => t.close());

const get = (url) => fetch(t.base + url, { redirect: 'manual' });

test('/c/alice : page de suivi, aperçu et manifeste d’Alice, pas de cache', async () => {
  t.a.state.privacy.mode = 'public';
  const res = await get('/c/alice');
  const html = await res.text();
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/html/);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.match(html, /id="runnerName"/);
  assert.match(html, /og:url" content="[^"]*\/c\/alice"/);
  assert.match(html, /<link rel="manifest" href="\/c\/alice\/manifest\.webmanifest">/);
  assert.match(html, /Suis alice en direct/);
});

test('/c/bob : l’aperçu reprend le nom de Bob, pas celui d’Alice', async () => {
  t.b.state.privacy.mode = 'public';
  const html = await (await get('/c/bob')).text();
  assert.match(html, /Suis bob en direct/);
  assert.doesNotMatch(html, /alice/);
});

test('/c/Alice : 301 vers /c/alice, paramètres conservés', async () => {
  const res = await get('/c/Alice?k=abc&x=1');
  assert.equal(res.status, 301);
  assert.equal(res.headers.get('location'), '/c/alice?k=abc&x=1');
});

test('préfixe /C/ ou nom encodé : 301 vers l’adresse canonique, jamais la page servie ailleurs', async () => {
  for (const [url, loc] of [['/C/bob', '/c/bob'], ['/C/bob/recap?r=1', '/c/bob/recap?r=1'], ['/c/%62ob', '/c/bob'], ['/C/bob/manifest.webmanifest', '/c/bob/manifest.webmanifest'], ['/c/bob/RECAP?r=1', '/c/bob/recap?r=1']]) {
    const res = await get(url);
    assert.equal(res.status, 301, url);
    assert.equal(res.headers.get('location'), loc, url);
  }
});

test('nom inconnu ou invalide : 404, page « introuvable », jamais 500 ni la page du propriétaire', async () => {
  for (const url of ['/c/inconnu', '/c/__proto__', '/c/ab', '/c/a%2Fb', '/c/' + 'a'.repeat(31), '/c/inconnu/recap', '/c/inconnu/manifest.webmanifest', '/c/constructor']) {
    const res = await get(url);
    assert.equal(res.status, 404, url);
    assert.match(res.headers.get('content-type'), /text\/html/, url);
    assert.equal(await res.text(), NOT_FOUND, url);
  }
});

test('/c/alice/recap : aperçu du récap d’Alice', async () => {
  const race = t.a.activeRace();
  race.session = { status: 'finished', startedAt: 1, finishedAt: 3_725_001, endedBy: 'finish' };
  t.a.state.privacy.mode = 'public';
  try {
    const res = await get(`/c/alice/recap?r=${race.id}`);
    const html = await res.text();
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.match(html, /og:url" content="[^"]*\/c\/alice\/recap"/);
    assert.match(html, /Récap de alice/);
  } finally {
    race.session = { status: 'idle' };
  }
});

test('/c/bob/recap avec l’id d’une course d’Alice : aperçu générique', async () => {
  const race = t.a.activeRace();
  race.session = { status: 'finished', startedAt: 1, finishedAt: 3_725_001, endedBy: 'finish' };
  try {
    const html = await (await get(`/c/bob/recap?r=${race.id}`)).text();
    assert.match(html, /og:title" content="Récap de course"/);
    assert.doesNotMatch(html, /alice/);
  } finally {
    race.session = { status: 'idle' };
  }
});

test('/c/alice/manifest.webmanifest : start_url du coureur, icônes et couleurs du manifeste commun', async () => {
  const res = await get('/c/alice/manifest.webmanifest');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /application\/manifest\+json/);
  const m = await res.json();
  const base = JSON.parse(fs.readFileSync(path.join(PUBLIC, 'manifest.webmanifest'), 'utf8'));
  assert.equal(m.start_url, '/c/alice');
  assert.equal(m.id, '/c/alice');
  assert.deepEqual(m.icons, base.icons);
  assert.equal(m.theme_color, base.theme_color);
  assert.equal(m.background_color, base.background_color);
});

test('ancien lien /?k= : 302 vers la page du propriétaire, tous les paramètres conservés', async () => {
  for (const [url, loc] of [['/?k=abc&x=1', '/c/alice?k=abc&x=1'], ['/index.html?k=abc', '/c/alice?k=abc']]) {
    const res = await get(url);
    assert.equal(res.status, 302, url);
    assert.equal(res.headers.get('location'), loc, url);
  }
});

test('ancien lien /recap : 302 vers le récap du propriétaire, paramètres conservés', async () => {
  for (const [url, loc] of [['/recap?r=r1&k=abc', '/c/alice/recap?r=r1&k=abc'], ['/recap', '/c/alice/recap'], ['/recap.html?r=r1', '/c/alice/recap?r=r1']]) {
    const res = await get(url);
    assert.equal(res.status, 302, url);
    assert.equal(res.headers.get('location'), loc, url);
  }
});

test('accueil : / et /?utm=x, lien vers le propriétaire et vers /admin, sans inscription', async () => {
  t.a.state.privacy.mode = 'public';
  for (const url of ['/', '/?utm=x', '/home.html']) {
    const res = await get(url);
    const html = await res.text();
    assert.equal(res.status, 200, url);
    assert.match(res.headers.get('content-type'), /text\/html/);
    assert.match(html, /<a id="ownerLink"[^>]* href="\/c\/alice"/, url);
    assert.match(html, /href="\/admin"[^>]*>[^<]*Se connecter/);
    assert.doesNotMatch(html, /Créer un compte|zt:owner/i);
  }
});

test('accueil et aperçu : nom du propriétaire échappé', async () => {
  const name = t.a.state.runner.name;
  t.a.state.runner.name = 'Zo "<b>"';
  t.a.state.privacy.mode = 'public';
  try {
    for (const url of ['/', '/c/alice']) {
      const html = await (await get(url)).text();
      assert.ok(!html.includes('<b>'), url);
      assert.match(html, /Zo &quot;&lt;b&gt;&quot;/, url);
    }
  } finally {
    t.a.state.runner.name = name;
  }
});

test('accueil en mode lien privé : aucun nom du coureur', async () => {
  t.a.state.runner.name = 'Nom Secret';
  t.a.state.privacy.mode = 'link';
  try {
    const html = await (await get('/')).text();
    assert.match(html, /id="ownerLink"/);
    assert.doesNotMatch(html, /Nom Secret/);
  } finally {
    t.a.state.runner.name = 'alice';
    t.a.state.privacy.mode = 'public';
  }
});
