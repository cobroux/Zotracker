'use strict';

// Liste des comptes : ajout, lecture, noms refusés, écriture atomique et privée.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Accounts } = require('../../server/core/accounts');

let dir;
test.beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zt-accounts-')); });
test.afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

test('ajoute, relit et refuse un nom pris ou invalide', () => {
  const a = new Accounts(dir).add({ slug: 'alice', role: 'runner', status: 'active' });
  assert.match(a.id, /^[0-9a-f-]{36}$/);
  assert.strictEqual(new Accounts(dir).bySlug('alice').id, a.id);
  assert.throws(() => new Accounts(dir).add({ slug: 'alice' }), /déjà pris/);
  for (const slug of ['ab', 'Alice', '-ab', 'a/b', '../x', 'a'.repeat(31), undefined, ['alice']]) {
    assert.throws(() => new Accounts(dir).add({ slug }), /invalide/);
  }
  assert.strictEqual(fs.statSync(path.join(dir, 'accounts.json')).mode & 0o777, 0o600);
});

test('sans précision, un compte est un coureur non confirmé, sans e-mail', () => {
  const { id, createdAt, ...rest } = new Accounts(dir).add({ slug: 'alice' });
  assert.ok(id && createdAt);
  assert.deepStrictEqual(rest, { email: null, slug: 'alice', role: 'runner', status: 'pending', passwordHash: null, sessionVersion: 1, totp: null });
});

test('modifie un compte, sans toucher aux autres ni à son identifiant', () => {
  const accounts = new Accounts(dir);
  const a = accounts.add({ slug: 'alice' });
  const b = accounts.add({ slug: 'bob' });
  accounts.update(a.id, { sessionVersion: 4, id: 'autre' });
  const read = new Accounts(dir);
  assert.strictEqual(read.byId(a.id).sessionVersion, 4);
  assert.deepStrictEqual(read.byId(b.id), b);
  assert.throws(() => accounts.update(a.id, { slug: 'bob' }), /déjà pris/);
  assert.throws(() => accounts.update('inconnu', {}), /inconnu/);
  assert.strictEqual(accounts.byId('inconnu'), null);
  assert.strictEqual(accounts.bySlug('__proto__'), null);
});

test('écriture impossible : erreur levée et liste en mémoire inchangée', (t) => {
  const accounts = new Accounts(dir);
  accounts.add({ slug: 'alice' });
  t.mock.method(fs, 'renameSync', () => { throw new Error('disque plein'); });
  assert.throws(() => accounts.add({ slug: 'bob' }), /disque plein/);
  assert.strictEqual(accounts.bySlug('bob'), null);
});
