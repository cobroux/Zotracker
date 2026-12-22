'use strict';

/** Registre des espaces : un par compte, retrouvé par identifiant, nom d'adresse, clé GPS ou clé SOS. */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { writeJson, defaultState } = require('./store');
const { hashPassword, randomKey } = require('./security');
const { assertSlug } = require('./accounts');
const { Space } = require('./space');

// clés indexées par leur empreinte : la durée de la recherche ne révèle rien sur les clés existantes
const digest = (key) => crypto.createHash('sha256').update(key).digest('hex');

class Spaces {
  constructor(dir, accounts, site, vapidSubject = 'mailto:zotracker@example.com') {
    this.dir = dir;
    this.accounts = accounts;
    this.site = site;
    this.vapidSubject = vapidSubject;
    this.byIdMap = new Map();
    const owner = accounts.list().find((a) => a.role === 'owner');
    if (!owner) throw new Error(`${accounts.file} ne contient pas de compte propriétaire : restaure une sauvegarde.`);
    this.ownerSpace = this.open(owner.id); // illisible : le serveur ne démarre pas
    this.generatedPassword = this.ensureOwnerPassword();
    for (const { id } of accounts.list()) if (id !== owner.id) this.tryOpen(id);
    this.reindex();
  }

  open(id) {
    const space = new Space({
      id,
      dir: path.join(this.dir, 'users', id),
      accounts: this.accounts,
      site: this.site,
      vapidSubject: this.vapidSubject,
      onKeysChanged: () => this.reindex(),
    });
    this.byIdMap.set(id, space);
    return space;
  }

  /** Un compte abîmé n'empêche pas les autres de démarrer ; ses fichiers restent tels quels. */
  tryOpen(id) {
    try {
      this.open(id);
    } catch (err) {
      // pas err.message : une erreur d'analyse JSON cite le contenu du fichier
      console.error(`Compte ${id} non chargé : données illisibles ou absentes (${err.code || err.name}). Restaure son dossier depuis une sauvegarde.`);
    }
  }

  /** Mot de passe généré à annoncer au démarrage, ou null si le propriétaire en a déjà un. */
  ensureOwnerPassword() {
    if (this.site.passwordFromEnv) return null;
    const { id, passwordHash } = this.ownerSpace.account;
    // haché identique : généré à l'instant par loadSecrets, puis repris par la migration
    if (passwordHash) return passwordHash === this.site.passwordHash ? this.site.generatedPassword : null;
    const password = randomKey(12);
    this.accounts.update(id, { passwordHash: hashPassword(password) });
    return password;
  }

  reindex() {
    this.byTracker = new Map(this.all().map((s) => [digest(s.secrets.trackerKey), s]));
    this.bySos = new Map(this.all().map((s) => [digest(s.secrets.sosKey), s]));
  }

  owner() {
    return this.ownerSpace;
  }

  all() {
    return [...this.byIdMap.values()];
  }

  /** Exécute `fn` sur chaque espace ; une erreur est journalisée et n'arrête pas les autres comptes. */
  async each(label, fn) {
    await Promise.all(this.all().map(async (space) => {
      try {
        await fn(space);
      } catch (err) {
        console.error(`${new Date().toISOString()} ${label} (compte ${space.id}) : ${err.message}`);
      }
    }));
  }

  get(id) {
    return this.byIdMap.get(id) || null;
  }

  bySlug(slug) {
    const account = this.accounts.bySlug(slug);
    return account ? this.get(account.id) : null;
  }

  byTrackerKey(key) {
    return (typeof key === 'string' && key && this.byTracker.get(digest(key))) || null;
  }

  bySosKey(key) {
    return (typeof key === 'string' && key && this.bySos.get(digest(key))) || null;
  }

  /** Crée un compte de coureur actif et son espace. */
  create({ slug, email, passwordHash }) {
    assertSlug(slug);
    const id = crypto.randomUUID();
    const dir = path.join(this.dir, 'users', id);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    try {
      writeJson(path.join(dir, 'state.json'), defaultState());
      writeJson(path.join(dir, 'secrets.json'), { trackerKey: randomKey(18), sosKey: randomKey(18) });
      this.accounts.add({ id, slug, email, passwordHash, role: 'runner', status: 'active' });
    } catch (err) {
      fs.rmSync(dir, { recursive: true, force: true }); // nom pris ou disque plein : pas de dossier orphelin
      throw err;
    }
    const space = this.open(id);
    this.reindex();
    return space;
  }
}

module.exports = { Spaces };
