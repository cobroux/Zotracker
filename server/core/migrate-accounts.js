'use strict';

/**
 * Passage d'une installation à un seul coureur (state.json et secrets.json à la racine) au dossier du
 * propriétaire. Les anciens fichiers restent en place : le retour à la version précédente en dépend.
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { readJson, writeJson, loadSecrets, defaultState } = require('./store');
const { Accounts, assertSlug } = require('./accounts');

const MARKER = '.migrating'; // présent tant que la copie n'est pas validée par accounts.json

function userDirs(dir) {
  const users = path.join(dir, 'users');
  if (!fs.existsSync(users)) return [];
  return fs.readdirSync(users, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => path.join(users, e.name));
}

/** Efface les restes d'une migration interrompue ; refuse de continuer s'il existe de vrais comptes. */
function cleanInterrupted(dir) {
  const isLeftover = (d) => fs.existsSync(path.join(d, MARKER)) || !fs.readdirSync(d).length;
  const dirs = userDirs(dir);
  if (!dirs.every(isLeftover)) {
    throw new Error(`${path.join(dir, 'accounts.json')} est absent alors que des comptes existent : restaure une sauvegarde avant de redémarrer.`);
  }
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
}

/** Crée le compte du propriétaire à partir des anciens fichiers. Sans effet si accounts.json existe. */
function migrateToAccounts(dir, { slug, email }) {
  const accounts = new Accounts(dir);
  if (fs.existsSync(accounts.file)) {
    for (const d of userDirs(dir)) fs.rmSync(path.join(d, MARKER), { force: true });
    return accounts;
  }
  assertSlug(slug);
  cleanInterrupted(dir);
  const state = readJson(path.join(dir, 'state.json')); // illisible : erreur avant toute écriture
  loadSecrets(dir); // complète secrets.json (installation neuve ou ancienne)
  const saved = readJson(path.join(dir, 'secrets.json')); // relu : les valeurs de l'environnement ne sont pas recopiées

  const id = crypto.randomUUID();
  const userDir = path.join(dir, 'users', id);
  const marker = path.join(userDir, MARKER);
  fs.mkdirSync(userDir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(marker, '', { mode: 0o600 });
  writeJson(path.join(userDir, 'state.json'), state || defaultState());
  writeJson(path.join(userDir, 'secrets.json'), { trackerKey: saved.trackerKey, sosKey: saved.sosKey });
  // en dernier : tant que cette ligne n'existe pas, une coupure fait simplement recommencer
  accounts.add({ id, slug, email, role: 'owner', status: 'active', passwordHash: saved.adminPasswordHash, sessionVersion: saved.sessionVersion, totp: saved.totp });
  fs.rmSync(marker);
  return accounts;
}

module.exports = { migrateToAccounts };
