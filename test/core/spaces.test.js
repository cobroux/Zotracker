'use strict';

// Espaces des coureurs : cloisonnement, recherche par clé, démarrage avec un compte abîmé.
const test = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

for (const k of ['ADMIN_PASSWORD', 'TRACKER_KEY', 'TOKEN_SECRET', 'OWNER_SLUG']) delete process.env[k];
const { loadSecrets, readJson } = require('../../server/core/store');
const { migrateToAccounts } = require('../../server/core/migrate-accounts');
const { verifyPasswordAsync, hashPassword } = require('../../server/core/security');
const { Spaces } = require('../../server/core/spaces');

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'zt-spaces-'));
/** Charge le registre comme au démarrage du serveur, avec des variables d'environnement données. */
function boot(dir, env = {}) {
  Object.assign(process.env, env);
  try {
    const site = loadSecrets(dir);
    const accounts = migrateToAccounts(dir, { slug: 'enzo', email: null });
    return { accounts, spaces: new Spaces(dir, accounts, site) };
  } finally {
    for (const k of Object.keys(env)) delete process.env[k];
  }
}
const flushAll = (spaces) => { for (const s of spaces.all()) s.store.flush(); };

const { spaces } = boot(tmpDir());

test('deux espaces ne partagent rien', () => {
  const a = spaces.owner();
  const b = spaces.create({ slug: 'bob', email: null, passwordHash: null });
  assert.notStrictEqual(a.state, b.state);
  assert.notStrictEqual(a.clients, b.clients);
  assert.notStrictEqual(a.adminClients, b.adminClients);
  assert.notStrictEqual(a.sosClients, b.sosClients);
  assert.notStrictEqual(a.secrets.trackerKey, b.secrets.trackerKey);
  assert.notStrictEqual(a.secrets.sosKey, b.secrets.sosKey);
  assert.notStrictEqual(a.state.safetySettings.ntfyTopic, b.state.safetySettings.ntfyTopic);
  assert.notStrictEqual(a.state.privacy.viewKey, b.state.privacy.viewKey);
  assert.strictEqual(a.push.publicKey, b.push.publicKey);
  assert.strictEqual(a.state.privacy.mode, 'public');
  assert.strictEqual(b.state.privacy.mode, 'link');
  assert.strictEqual(a.isOwner, true);
  assert.strictEqual(b.isOwner, false);
  assert.strictEqual(b.sim, null);
  assert.strictEqual(b.pendingTotp, null);
  assert.strictEqual(b.activeRace(), null);
  assert.deepStrictEqual(spaces.all(), [a, b]);
  assert.strictEqual(spaces.get(b.id), b);
  assert.strictEqual(spaces.bySosKey(b.secrets.sosKey), b);
  assert.throws(() => spaces.create({ slug: 'bob' }), /déjà pris/);
  assert.strictEqual(spaces.all().length, 2);
});

test('clé renouvelée : effet immédiat', () => {
  const b = spaces.bySlug('bob');
  const old = b.secrets.trackerKey;
  b.secrets.update({ trackerKey: 'n'.repeat(24) });
  assert.strictEqual(spaces.byTrackerKey(old), null);
  assert.strictEqual(spaces.byTrackerKey('n'.repeat(24)), b);
  assert.strictEqual(spaces.bySosKey('n'.repeat(24)), null);
});

test('clé vide, undefined ou tableau ; nom ou identifiant inconnu : null', () => {
  const key = spaces.owner().secrets.trackerKey;
  for (const k of ['', undefined, null, [key], {}, 0]) {
    assert.strictEqual(spaces.byTrackerKey(k), null);
    assert.strictEqual(spaces.bySosKey(k), null);
  }
  for (const v of ['inconnu', '__proto__', undefined, ['bob']]) {
    assert.strictEqual(spaces.bySlug(v), null);
    assert.strictEqual(spaces.get(v), null);
  }
});

test('secrets d’un coureur : clés dans son dossier, accès dans accounts.json', () => {
  const dir = tmpDir();
  const { spaces: reg } = boot(dir);
  const bob = reg.create({ slug: 'bob', email: 'bob@example.com', passwordHash: 'h' });
  bob.secrets.update({ sosKey: 'z'.repeat(24), passwordHash: 'h2', sessionVersion: 5, totp: { enabled: true } });
  flushAll(reg);
  assert.deepStrictEqual(readJson(path.join(dir, 'users', bob.id, 'secrets.json')), { trackerKey: bob.secrets.trackerKey, sosKey: 'z'.repeat(24) });
  const again = boot(dir).spaces.bySlug('bob');
  assert.strictEqual(again.account.email, 'bob@example.com');
  assert.strictEqual(again.secrets.passwordHash, 'h2');
  assert.strictEqual(again.secrets.sessionVersion, 5);
  assert.deepStrictEqual(again.secrets.totp, { enabled: true });
  assert.strictEqual(again.secrets.sosKey, 'z'.repeat(24));
});

/** Installation à deux comptes déjà écrite sur disque. */
function twoAccountsDir() {
  const dir = tmpDir();
  const { spaces: reg } = boot(dir);
  const bob = reg.create({ slug: 'bob', email: null, passwordHash: null });
  bob.state.runner.name = 'Prénom-secret';
  flushAll(reg);
  return { dir, ownerDir: path.join(dir, 'users', reg.owner().id), bobId: bob.id, bobDir: path.join(dir, 'users', bob.id) };
}

test('état illisible d’un coureur : les autres démarrent, son fichier n’est pas écrasé', (t) => {
  const { dir, bobId, bobDir } = twoAccountsDir();
  const file = path.join(bobDir, 'state.json');
  const broken = 'Prénom-secret {';
  fs.writeFileSync(file, broken);
  const log = t.mock.method(console, 'error', () => {});
  const { spaces: reg } = boot(dir);
  assert.ok(reg.owner());
  assert.strictEqual(reg.get(bobId), null);
  assert.strictEqual(reg.bySlug('bob'), null);
  assert.strictEqual(reg.all().length, 1);
  const out = log.mock.calls.map((c) => c.arguments.join(' ')).join('\n');
  assert.match(out, new RegExp(bobId));
  assert.doesNotMatch(out, /Prénom|secret|bob/);
  assert.strictEqual(fs.readFileSync(file, 'utf8'), broken);
});

test('clés d’un coureur absentes : compte non chargé, jamais de nouvelles clés à la place', (t) => {
  const { dir, bobId, bobDir } = twoAccountsDir();
  fs.rmSync(path.join(bobDir, 'secrets.json'));
  t.mock.method(console, 'error', () => {});
  assert.strictEqual(boot(dir).spaces.get(bobId), null);
  assert.ok(!fs.existsSync(path.join(bobDir, 'secrets.json')));
});

test('state.json absent : compte non chargé, jamais remplacé par un état vide (canal SOS perdu)', (t) => {
  const { dir, bobId, bobDir, ownerDir } = twoAccountsDir();
  fs.rmSync(path.join(bobDir, 'state.json'));
  t.mock.method(console, 'error', () => {});
  assert.strictEqual(boot(dir).spaces.get(bobId), null);
  assert.ok(!fs.existsSync(path.join(bobDir, 'state.json')));
  fs.rmSync(path.join(ownerDir, 'state.json'));
  assert.throws(() => boot(dir), /state\.json est absent/);
});

test('création refusée ou en échec : aucun dossier orphelin', (t) => {
  const dir = tmpDir();
  const { spaces: reg, accounts } = boot(dir);
  t.mock.method(accounts, 'add', () => { throw new Error('disque plein'); });
  assert.throws(() => reg.create({ slug: 'bob' }), /disque plein/);
  assert.strictEqual(fs.readdirSync(path.join(dir, 'users')).length, 1);
  assert.strictEqual(reg.all().length, 1);
});

test('fichier abîmé : le message d’erreur ne cite pas son contenu', () => {
  const file = path.join(tmpDir(), 'accounts.json');
  fs.writeFileSync(file, 'lea@example.com {');
  assert.throws(() => readJson(file), (e) => /illisible/.test(e.message) && !e.message.includes('lea@'));
});

const node = (args, env) => spawnSync(process.execPath, args, { cwd: path.join(__dirname, '..', '..'), encoding: 'utf8', timeout: 15_000, env: { PATH: process.env.PATH, ...env } });

test('dossier de données absent : créé au premier démarrage', () => {
  const dir = path.join(tmpDir(), 'pas', 'encore');
  const r = node(['-e', 'require("./server/core/context"); process.exit(0)'], { DATA_DIR: dir });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.strictEqual(fs.statSync(dir).mode & 0o777, 0o700);
});

test('arrêt du serveur : les dernières modifications de tous les comptes sont écrites', () => {
  const dir = tmpDir();
  const r = node(['-e', `const { spaces, start } = require('./server/index');
    spaces.create({ slug: 'bob', email: null, passwordHash: null });
    start(0).on('listening', () => {
      for (const s of spaces.all()) s.state.runner.name = 'dernière minute';
      process.kill(process.pid, 'SIGTERM');
    });`], { DATA_DIR: dir });
  assert.strictEqual(r.status, 0, r.stderr);
  const ids = fs.readdirSync(path.join(dir, 'users'));
  assert.strictEqual(ids.length, 2);
  for (const id of ids) assert.strictEqual(readJson(path.join(dir, 'users', id, 'state.json')).runner.name, 'dernière minute');
});

test('--disable-2fa : propriétaire seulement, sessions révoquées, arrêt de l’appli rappelé', () => {
  const { dir } = twoAccountsDir();
  const { accounts } = boot(dir);
  for (const { id } of accounts.list()) accounts.update(id, { totp: { enabled: true, recovery: [] }, sessionVersion: 4 });
  const r = node(['server/index.js', '--disable-2fa'], { DATA_DIR: dir });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.match(r.stdout, /arrêtée/);
  const after = boot(dir).accounts;
  assert.deepStrictEqual([after.bySlug('enzo').totp, after.bySlug('enzo').sessionVersion], [null, 5]);
  assert.deepStrictEqual([after.bySlug('bob').totp.enabled, after.bySlug('bob').sessionVersion], [true, 4]);
});

test('état illisible du propriétaire : refus de démarrer', () => {
  const { dir, ownerDir } = twoAccountsDir();
  fs.writeFileSync(path.join(ownerDir, 'state.json'), '{ abîmé');
  assert.throws(() => boot(dir), /illisible/);
});

test('accounts.json sans propriétaire : refus de démarrer', () => {
  const { dir } = twoAccountsDir();
  const file = path.join(dir, 'accounts.json');
  fs.writeFileSync(file, JSON.stringify(readJson(file).filter((a) => a.role !== 'owner')));
  assert.throws(() => boot(dir), /propriétaire/);
});

test('ADMIN_PASSWORD et TRACKER_KEY : appliqués au propriétaire seulement', async () => {
  const { dir } = twoAccountsDir();
  const { spaces: reg } = boot(dir, { ADMIN_PASSWORD: 'mot-de-passe-env', TRACKER_KEY: 'e'.repeat(24) });
  const [a, b] = [reg.owner(), reg.bySlug('bob')];
  assert.strictEqual(a.secrets.trackerKey, 'e'.repeat(24));
  assert.strictEqual(reg.byTrackerKey('e'.repeat(24)), a);
  assert.strictEqual(a.secrets.trackerKeyFromEnv, true);
  assert.strictEqual(a.secrets.passwordFromEnv, true);
  assert.ok(await verifyPasswordAsync('mot-de-passe-env', a.secrets.passwordHash));
  assert.notStrictEqual(b.secrets.trackerKey, 'e'.repeat(24));
  assert.strictEqual(b.secrets.trackerKeyFromEnv, false);
  assert.strictEqual(b.secrets.passwordFromEnv, false);
  assert.strictEqual(b.secrets.passwordHash, null);
});

test('installation neuve : le mot de passe généré annoncé est le bon', async () => {
  const { spaces: reg } = boot(tmpDir());
  assert.ok(await verifyPasswordAsync(reg.generatedPassword, reg.owner().secrets.passwordHash));
});

test('ADMIN_PASSWORD retiré ensuite : mot de passe généré, enregistré haché dans le compte', async () => {
  const dir = tmpDir();
  const first = boot(dir, { ADMIN_PASSWORD: 'mot-de-passe-env' }).spaces;
  assert.strictEqual(first.generatedPassword, null);
  const { spaces: reg, accounts } = boot(dir);
  const { passwordHash } = accounts.bySlug('enzo');
  assert.ok(await verifyPasswordAsync(reg.generatedPassword, passwordHash));
  assert.ok(!fs.readFileSync(path.join(dir, 'accounts.json'), 'utf8').includes(reg.generatedPassword));
  assert.strictEqual(boot(dir).spaces.generatedPassword, null, 'annoncé une seule fois');
});

test('mot de passe choisi dans l’admin : aucun mot de passe généré n’est annoncé', () => {
  const dir = tmpDir();
  boot(dir, { ADMIN_PASSWORD: 'mot-de-passe-env' }).spaces.owner().account; // aucun hachage dans secrets.json
  const { accounts } = boot(dir, { ADMIN_PASSWORD: 'mot-de-passe-env' });
  accounts.update(accounts.bySlug('enzo').id, { passwordHash: hashPassword('choisi-par-le-coureur') });
  assert.strictEqual(boot(dir).spaces.generatedPassword, null);
});

test('OWNER_SLUG invalide : erreur claire au démarrage ; « coureur » par défaut', () => {
  const run = (slug) => spawnSync(process.execPath, ['-e', 'console.log(require("./server/core/context").spaces.owner().account.slug); process.exit(0)'], {
    cwd: path.join(__dirname, '..', '..'), encoding: 'utf8', env: { PATH: process.env.PATH, DATA_DIR: tmpDir(), ...(slug === undefined ? {} : { OWNER_SLUG: slug }) },
  });
  const bad = run('En zo');
  assert.notStrictEqual(bad.status, 0);
  assert.match(bad.stderr, /OWNER_SLUG/);
  assert.strictEqual(run().stdout.trim(), 'coureur');
  assert.strictEqual(run('').stdout.trim(), 'coureur');
  assert.strictEqual(run('enzo').stdout.trim(), 'enzo');
});
