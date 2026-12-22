'use strict';

// Nom du coureur tiré de l'adresse, URL d'API et noms de stockage (module pur partagé avec le navigateur).
const test = require('node:test');
const assert = require('node:assert/strict');
const { slugFromPath, apiUrl, withKey, viewKeyName, pushFlagName } = require('../../public/tracking/js/runner-ref');
const { SLUG } = require('../../server/core/accounts');

test('slugFromPath : /c/<nom> et /c/<nom>/recap', () => {
  assert.equal(slugFromPath('/c/alice'), 'alice');
  assert.equal(slugFromPath('/c/alice/'), 'alice');
  assert.equal(slugFromPath('/c/alice/recap'), 'alice');
  assert.equal(slugFromPath('/c/jean-luc-2'), 'jean-luc-2');
});

test('slugFromPath : hors motif ou nom invalide => vide', () => {
  for (const p of ['/', '/c/', '/c/A', '/c/../x', '/c/ab', '/c/__proto__', '/c/alice/autre', '/x/c/alice', '/c/' + 'a'.repeat(31), '/c/-ab', '/c/a%2Fb', '']) {
    assert.equal(slugFromPath(p), '', p);
  }
});

test('slugFromPath : même motif de nom que le serveur', () => {
  for (const s of ['abc', 'a-b', 'a'.repeat(30), 'a'.repeat(31), 'ab-', 'Abc', 'a_b']) {
    assert.equal(slugFromPath('/c/' + s) === s, SLUG.test(s), s);
  }
});

test('apiUrl : c puis k, encodés, vides omis', () => {
  assert.equal(apiUrl('/api/state', { slug: 'bob', key: 'k 1' }), '/api/state?c=bob&k=k%201');
  assert.equal(apiUrl('/api/recap?x=1', { slug: 'bob', key: '' }), '/api/recap?x=1&c=bob');
  assert.equal(apiUrl('/api/state', { slug: '', key: '' }), '/api/state');
  assert.equal(apiUrl('/api/state', { slug: '', key: 'a&b' }), '/api/state?k=a%26b');
});

test('withKey : seulement k, pour les liens de page', () => {
  assert.equal(withKey('/c/bob/recap?r=1', 'x'), '/c/bob/recap?r=1&k=x');
  assert.equal(withKey('/c/bob', ''), '/c/bob');
  assert.equal(withKey('/c/bob', 'a b'), '/c/bob?k=a%20b');
});

test('noms de stockage par coureur', () => {
  assert.equal(viewKeyName('bob'), 'zt-view-key:bob');
  assert.equal(pushFlagName('bob'), 'zt-push:bob');
});

const { resolveViewKey } = require('../../public/tracking/js/runner-ref');
// réponse simulée de /api/state selon la clé envoyée
const probeOf = (statusByKey, calls = []) => async (key) => { calls.push(key); return statusByKey[key]; };

test('resolveViewKey : coureur public, l’ancienne clé commune n’est ni utilisée ni adoptée', async () => {
  const calls = [];
  const r = await resolveViewKey({ urlKey: '', storedKey: '', legacyKey: 'cle-alice', probe: probeOf({ '': 200, 'cle-alice': 200 }, calls) });
  assert.deepEqual(r, { key: '', status: 200, legacy: false });
  assert.deepEqual(calls, ['']);
});

test('resolveViewKey : coureur privé, l’ancienne clé n’est adoptée que si elle ouvre la page', async () => {
  assert.deepEqual(await resolveViewKey({ urlKey: '', storedKey: '', legacyKey: 'cle-alice', probe: probeOf({ '': 403, 'cle-alice': 200 }) }), { key: 'cle-alice', status: 200, legacy: true });
  assert.deepEqual(await resolveViewKey({ urlKey: '', storedKey: '', legacyKey: 'cle-alice', probe: probeOf({ '': 403, 'cle-alice': 403 }) }), { key: '', status: 403, legacy: false });
});

test('resolveViewKey : clé de l’adresse, puis clé mémorisée ; hors ligne => statut null', async () => {
  assert.deepEqual(await resolveViewKey({ urlKey: 'u', storedKey: 's', legacyKey: 'l', probe: probeOf({ u: 200 }) }), { key: 'u', status: 200, legacy: false });
  assert.deepEqual(await resolveViewKey({ urlKey: '', storedKey: 's', legacyKey: 'l', probe: probeOf({ s: 403 }) }), { key: 's', status: 403, legacy: false });
  assert.deepEqual(await resolveViewKey({ urlKey: '', storedKey: '', legacyKey: 'l', probe: async () => null }), { key: '', status: null, legacy: false });
});

test('resolveViewKey : 2e essai hors ligne, 429 ou 5xx => ancienne clé gardée, non adoptée', async () => {
  for (const second of [null, 429, 500]) {
    assert.deepEqual(await resolveViewKey({ urlKey: '', storedKey: '', legacyKey: 'l', probe: probeOf({ '': 403, l: second }) }), { key: '', status: 403, legacy: false }, String(second));
  }
});
