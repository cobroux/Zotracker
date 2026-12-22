'use strict';

// Passage d'une installation à un seul coureur vers le dossier du propriétaire.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

for (const k of ['ADMIN_PASSWORD', 'TRACKER_KEY', 'TOKEN_SECRET']) delete process.env[k];
const { Store, newRace, readJson } = require('../../server/core/store');
const { hashPassword } = require('../../server/core/security');
const { Accounts } = require('../../server/core/accounts');
const { migrateToAccounts } = require('../../server/core/migrate-accounts');

const OWNER = { slug: 'enzo', email: null };
const old = {
  adminPasswordHash: hashPassword('ancien-mot-de-passe'),
  trackerKey: 't'.repeat(24),
  sosKey: 's'.repeat(24),
  tokenSecret: 'x'.repeat(64),
  sessionVersion: 3,
  vapid: { publicKey: 'pub', privateKey: 'priv' },
  totp: { secret: 'ABCDEF', enabled: true, lastStep: 12, recovery: ['h1', 'h2'] },
};
const state = {
  runner: { name: 'Enzo', bib: '12', facts: [] },
  races: [
    newRace({ name: 'Trail', track: [{ lat: 45, lon: 6, t: 1 }], messages: [{ id: 'm', text: 'Salut', t: 1 }], cheers: [{ id: 'c', t: 1, name: 'Léa', text: 'Allez', status: 'new' }], recap: { totals: { finalMs: 5 } } }),
    newRace({ name: 'Marathon' }),
  ],
  activeRaceId: null,
  pushSubscriptions: [{ endpoint: 'https://fcm.googleapis.com/x', keys: { p256dh: 'p', auth: 'a' } }],
  privacy: { mode: 'link', viewKey: 'cle-de-lien' },
};

let dir;
const usersOf = () => fs.readdirSync(path.join(dir, 'users'));
test.beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zt-migr-')); });
test.afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

function writeOldInstall() {
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify(state, null, 1));
  fs.writeFileSync(path.join(dir, 'secrets.json'), JSON.stringify(old));
}

function assertMigrated(accounts) {
  const owner = accounts.bySlug('enzo');
  const userDir = path.join(dir, 'users', owner.id);
  assert.deepStrictEqual(readJson(path.join(userDir, 'state.json')), JSON.parse(JSON.stringify(state)));
  assert.deepStrictEqual(readJson(path.join(userDir, 'secrets.json')), { trackerKey: old.trackerKey, sosKey: old.sosKey });
  assert.strictEqual(owner.role, 'owner');
  assert.strictEqual(owner.status, 'active');
  assert.strictEqual(owner.passwordHash, old.adminPasswordHash);
  assert.strictEqual(owner.sessionVersion, old.sessionVersion);
  assert.deepStrictEqual(owner.totp, old.totp);
  assert.strictEqual(fs.statSync(userDir).mode & 0o777, 0o700);
  assert.strictEqual(fs.statSync(path.join(dir, 'users')).mode & 0o777, 0o700);
  for (const f of ['state.json', 'secrets.json']) assert.strictEqual(fs.statSync(path.join(userDir, f)).mode & 0o777, 0o600);
  assert.deepStrictEqual(usersOf(), [owner.id]);
  assert.ok(!fs.existsSync(path.join(userDir, '.migrating')));
}

test('conserve toutes les données et laisse state.json intact', () => {
  writeOldInstall();
  const before = fs.readFileSync(path.join(dir, 'state.json'));
  assertMigrated(migrateToAccounts(dir, OWNER));
  assert.deepStrictEqual(fs.readFileSync(path.join(dir, 'state.json')), before);
  assert.deepStrictEqual(readJson(path.join(dir, 'secrets.json')), old, 'retour arrière possible');
});

test('une seconde exécution ne change rien', () => {
  writeOldInstall();
  migrateToAccounts(dir, OWNER);
  const before = fs.readFileSync(path.join(dir, 'accounts.json'), 'utf8');
  migrateToAccounts(dir, { slug: 'autre-nom', email: null });
  assert.strictEqual(fs.readFileSync(path.join(dir, 'accounts.json'), 'utf8'), before);
  assert.strictEqual(usersOf().length, 1);
});

test('reprend après une coupure avant accounts.json', () => {
  writeOldInstall();
  const half = path.join(dir, 'users', 'moitie');
  fs.mkdirSync(half, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(half, '.migrating'), '');
  fs.writeFileSync(path.join(half, 'state.json'), '{"races"');
  fs.mkdirSync(path.join(dir, 'users', 'vide')); // coupure juste après la création du dossier
  assertMigrated(migrateToAccounts(dir, OWNER));
});

test('coupure après accounts.json : le marqueur est effacé, les données restent', () => {
  writeOldInstall();
  const owner = migrateToAccounts(dir, OWNER).bySlug('enzo');
  fs.writeFileSync(path.join(dir, 'users', owner.id, '.migrating'), '');
  assertMigrated(migrateToAccounts(dir, OWNER));
});

test('refuse de démarrer si accounts.json manque alors que des comptes existent', () => {
  writeOldInstall();
  const userDir = path.join(dir, 'users', 'compte');
  fs.mkdirSync(userDir, { recursive: true });
  fs.writeFileSync(path.join(userDir, 'state.json'), '{"races":[]}');
  assert.throws(() => migrateToAccounts(dir, OWNER), /accounts\.json.*sauvegarde/);
  assert.strictEqual(fs.readFileSync(path.join(userDir, 'state.json'), 'utf8'), '{"races":[]}');
  assert.deepStrictEqual(usersOf(), ['compte']);
  assert.ok(!fs.existsSync(path.join(dir, 'accounts.json')));
});

test('installation neuve', () => {
  const owner = migrateToAccounts(dir, OWNER).bySlug('enzo');
  const keys = readJson(path.join(dir, 'users', owner.id, 'secrets.json'));
  assert.strictEqual(owner.role, 'owner');
  assert.strictEqual(keys.trackerKey.length, 24);
  assert.strictEqual(keys.sosKey.length, 24);
  assert.notStrictEqual(keys.trackerKey, keys.sosKey);
  assert.ok(fs.existsSync(path.join(dir, 'users', owner.id, 'state.json')));
});

test('ancien format à une seule course', () => {
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ race: { name: 'Vieux trail' }, course: null, track: [{ lat: 45, lon: 6, t: 1 }] }));
  const owner = migrateToAccounts(dir, OWNER).bySlug('enzo');
  const loaded = new Store(path.join(dir, 'users', owner.id)).state;
  assert.strictEqual(loaded.races.length, 1);
  assert.strictEqual(loaded.races[0].name, 'Vieux trail');
  assert.strictEqual(loaded.races[0].track.length, 1);
});

test('panne à chaque écriture : accounts.json n’existe jamais sans les données, et la reprise est complète', (t) => {
  writeOldInstall();
  const rename = fs.renameSync;
  let failAt = 0;
  let count = 0;
  const mock = t.mock.method(fs, 'renameSync', (...args) => {
    if (++count === failAt) throw new Error('coupure');
    return rename.apply(fs, args);
  });
  for (failAt = 1; failAt <= 3; failAt++) { // state.json, secrets.json, accounts.json
    count = 0;
    assert.throws(() => migrateToAccounts(dir, OWNER), /coupure/);
    assert.ok(!fs.existsSync(path.join(dir, 'accounts.json')), `écriture ${failAt}`);
  }
  mock.mock.restore();
  assertMigrated(migrateToAccounts(dir, OWNER));
});

test('nom invalide ou state.json abîmé : erreur, rien n’est créé', () => {
  writeOldInstall();
  assert.throws(() => migrateToAccounts(dir, { slug: 'A B', email: null }), /invalide/);
  fs.writeFileSync(path.join(dir, 'state.json'), '{ abîmé');
  assert.throws(() => migrateToAccounts(dir, OWNER), /illisible/);
  assert.ok(!fs.existsSync(path.join(dir, 'users')));
  assert.deepStrictEqual(new Accounts(dir).list(), []);
});
