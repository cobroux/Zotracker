'use strict';

// Scripts de restauration, avec de faux docker, age et rclone en tête du PATH.
const test = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const DEPLOY = path.join(__dirname, '..', '..', 'deploy');
const TWO_ACCOUNTS = {
  'accounts.json': '[{"id":"u1"},{"id":"u2"}]',
  'secrets.json': '{"tokenSecret":"x"}',
  'users/u1/state.json': '{"races":[1]}',
  'users/u1/secrets.json': '{"trackerKey":"1"}',
  'users/u2/state.json': '{"races":[2]}',
  'users/u2/secrets.json': '{"trackerKey":"2"}',
};
const OLD_FORMAT = { 'state.json': '{"races":[]}', 'secrets.json': '{"tokenSecret":"x"}' };

let root; // dossier du test : scripts copiés, faux programmes, données
let data;
const at = (...p) => path.join(root, ...p);

function writeTree(dir, files) {
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
}

/** { chemin relatif: contenu } de tous les fichiers, points compris. */
function readTree(dir) {
  const files = fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name));
  return Object.fromEntries(files.map((f) => [path.relative(dir, f), fs.readFileSync(f, 'utf8')]).sort());
}

function script(name, body) {
  fs.writeFileSync(at(name), `#!/usr/bin/env bash\nset -eu\n${body}\n`, { mode: 0o755 });
}

test.beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'zt-restore-'));
  data = at('data');
  for (const d of ['bin', 'data', 'remote']) fs.mkdirSync(at(d));
  for (const f of ['restore.sh', 'restore-test.sh']) fs.copyFileSync(path.join(DEPLOY, f), at(f));
  script('backup.sh', 'echo sauvegarde');
  fs.writeFileSync(at('cle'), 'cle');
  // « docker compose run … -c <commande> » : exécute la commande sur le dossier de données du test
  script('bin/docker', `echo "docker $*" >> "$ROOT/docker.log"\n[ "$2" = run ] || exit 0\nsh -c "\${@: -1}"`);
  script('bin/age', 'cp "$6" "$5"'); // age -d -i <clé> -o <sortie> <entrée>
  script('bin/rclone', 'case "$1" in lsf) ls "$ROOT/remote" ;; copyto) cp "$ROOT/remote/$(basename "$2")" "$3" ;; esac');
});
test.afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

/** Archive au format de backup.sh (tar de « . »), déposée dans le faux dépôt distant. */
function archive(files) {
  const src = fs.mkdtempSync(at('src-'));
  writeTree(src, files);
  const file = at('remote', 'zotracker-20261221T000000Z.tar.gz.age');
  const r = spawnSync('tar', ['czf', file, '-C', src, '.'], { env: { ...process.env, COPYFILE_DISABLE: '1' }, encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr);
  return file;
}

function run(name, args, input = '') {
  // le script vise /app/data dans le conteneur : remplacé par le dossier du test
  const file = at(name);
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replaceAll('/app/data', data), { mode: 0o755 });
  return spawnSync('bash', [file, ...args], { input, encoding: 'utf8', env: { ...process.env, ROOT: root, PATH: `${at('bin')}:${process.env.PATH}`, BACKUP_RCLONE_REMOTE: 'faux:zotracker' } });
}

function assertPrivate(dir) {
  assert.strictEqual(fs.statSync(dir).mode & 0o777, 0o700, dir);
  for (const e of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
    const p = path.join(e.parentPath, e.name);
    assert.strictEqual(fs.statSync(p).mode & 0o777, e.isDirectory() ? 0o700 : 0o600, p);
  }
}

test('archive à deux comptes restaurée par-dessus des données existantes', () => {
  writeTree(data, { ...OLD_FORMAT, 'accounts.json': '[]', 'users/ancien/state.json': '{}' });
  const r = run('restore.sh', [archive(TWO_ACCOUNTS), at('cle')], 'oui\n');
  assert.strictEqual(r.status, 0, r.stderr);
  assert.deepStrictEqual(readTree(data), TWO_ACCOUNTS);
  assert.ok(!fs.existsSync(path.join(data, 'users', 'ancien')));
  assertPrivate(data);
  const log = fs.readFileSync(at('docker.log'), 'utf8');
  assert.ok(log.indexOf('compose stop app') < log.indexOf('compose run') && log.indexOf('compose run') < log.indexOf('compose up'));
});

test('archive d’avant migration : aucun compte ne reste', () => {
  writeTree(data, TWO_ACCOUNTS);
  const r = run('restore.sh', [archive(OLD_FORMAT), at('cle')], 'oui\n');
  assert.strictEqual(r.status, 0, r.stderr);
  assert.deepStrictEqual(readTree(data), { 'secrets.json': OLD_FORMAT['secrets.json'], 'state.json': OLD_FORMAT['state.json'] });
  assert.ok(!fs.existsSync(path.join(data, 'users')));
  assertPrivate(data);
});

test('réponse autre que « oui » : données intactes', () => {
  writeTree(data, OLD_FORMAT);
  assert.strictEqual(run('restore.sh', [archive(TWO_ACCOUNTS), at('cle')], 'non\n').status, 0);
  assert.deepStrictEqual(readTree(data), { 'secrets.json': OLD_FORMAT['secrets.json'], 'state.json': OLD_FORMAT['state.json'] });
});

test('restauration à blanc : accepte les deux formats', () => {
  for (const files of [TWO_ACCOUNTS, OLD_FORMAT]) {
    archive(files);
    const r = run('restore-test.sh', [at('cle')]);
    assert.strictEqual(r.status, 0, r.stderr);
    assert.match(r.stdout, /réussie/);
  }
});

test('restauration à blanc : refuse une sauvegarde incomplète', () => {
  const { 'users/u2/state.json': _s, ...withoutState } = TWO_ACCOUNTS;
  const cases = {
    'état d’un compte vide': { ...TWO_ACCOUNTS, 'users/u2/state.json': '' },
    'état d’un compte absent': withoutState,
    'ni accounts.json ni state.json': { 'secrets.json': '{}' },
    'dossier d’un compte absent': Object.fromEntries(Object.entries(TWO_ACCOUNTS).filter(([f]) => !f.startsWith('users/u2/'))),
    'comptes sans dossier': { 'accounts.json': '[{"id":"u1"}]', 'secrets.json': '{}' },
    'ancien état vide': { ...OLD_FORMAT, 'state.json': '' },
  };
  for (const [name, files] of Object.entries(cases)) {
    archive(files);
    const r = run('restore-test.sh', [at('cle')]);
    assert.notStrictEqual(r.status, 0, name);
    assert.doesNotMatch(r.stdout, /réussie/, name);
  }
});
