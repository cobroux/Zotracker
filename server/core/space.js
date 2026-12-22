'use strict';

/**
 * Espace d'un coureur : ses courses, ses clés, ses abonnés et ses flux ouverts. Il est passé
 * explicitement aux fonctions, pour qu'aucune donnée ne circule d'un compte à l'autre.
 */
const fs = require('fs');
const path = require('path');
const { Store, readJson, writeJson } = require('./store');
const { randomKey } = require('./security');
const { closeStreams } = require('./streams');
const alerts = require('../features/alerts/alerts');
const safety = require('../features/sos/safety');
const { Push } = require('../features/alerts/push');

const KEYS = ['trackerKey', 'sosKey']; // rangées dans le dossier du coureur ; le reste est dans accounts.json

class SpaceSecrets {
  /** `site` : secrets du site ; les variables d'environnement ne valent que pour le propriétaire. */
  constructor(space, file, site) {
    this.space = space;
    this.file = file;
    this.keys = readJson(file);
    // ne jamais générer d'autres clés à la place : le téléphone et le lien SOS du coureur cesseraient de marcher
    if (!this.keys || !this.keys.trackerKey || !this.keys.sosKey) throw new Error(`${file} est absent ou incomplet : restaure une sauvegarde.`);
    this.passwordFromEnv = space.isOwner && site.passwordFromEnv;
    this.trackerKeyFromEnv = space.isOwner && site.trackerKeyFromEnv;
    this.envPasswordHash = this.passwordFromEnv ? site.passwordHash : null;
    this.envTrackerKey = this.trackerKeyFromEnv ? site.trackerKey : null;
  }

  get trackerKey() { return this.envTrackerKey || this.keys.trackerKey; }
  get sosKey() { return this.keys.sosKey; }
  get passwordHash() { return this.envPasswordHash || this.space.account.passwordHash; }
  get sessionVersion() { return this.space.account.sessionVersion; }
  /** Double authentification : { secret, enabled, lastStep, recovery: [hachages] } ou null. */
  get totp() { return this.space.account.totp; }

  /** Enregistre aussitôt : trackerKey, sosKey, passwordHash, sessionVersion ou totp. */
  update(changes) {
    const entries = Object.entries(changes);
    const keys = entries.filter(([k]) => KEYS.includes(k));
    const access = entries.filter(([k]) => !KEYS.includes(k));
    if (keys.length) {
      const next = { ...this.keys, ...Object.fromEntries(keys) };
      writeJson(this.file, next);
      this.keys = next;
      this.space.onKeysChanged();
    }
    if (access.length) this.space.accounts.update(this.space.id, Object.fromEntries(access));
    // les flux ouverts avec l'ancienne clé ou une session révoquée ne doivent plus rien recevoir
    if ('sosKey' in changes) closeStreams(this.space.sosClients);
    if ('sessionVersion' in changes) closeStreams(this.space.adminClients);
  }
}

class Space {
  constructor({ id, dir, accounts, site, vapidSubject, onKeysChanged }) {
    this.id = id;
    this.accounts = accounts;
    this.onKeysChanged = onKeysChanged;
    this.isOwner = this.account.role === 'owner';
    this.secrets = new SpaceSecrets(this, path.join(dir, 'secrets.json'), site);
    // un état vide à la place donnerait un nouveau canal SOS, que les contacts n'écoutent pas
    if (!fs.existsSync(path.join(dir, 'state.json'))) throw new Error(`${path.join(dir, 'state.json')} est absent : restaure une sauvegarde.`);
    this.store = new Store(dir);
    this.state = this.store.state;
    this.clients = new Set(); // pages publiques (et admin) abonnées à /api/stream
    this.adminClients = new Set(); // flux privé de l'admin (/api/admin/stream)
    this.sosClients = new Set(); // flux privé de l'écran SOS du coureur (/api/sos/cheers)
    this.sim = null; // simulation en cours
    this.pendingTotp = null; // secret 2FA en cours d'activation (non encore confirmé)
    this.initState();
    this.push = new Push(this.state, site.vapid, vapidSubject, () => this.save());
  }

  /** Toujours relu dans la liste : un changement de statut ou de session prend effet aussitôt. */
  get account() {
    return this.accounts.byId(this.id);
  }

  activeRace() {
    return this.state.races.find((r) => r.id === this.state.activeRaceId) || null;
  }

  alertSettings() {
    return alerts.normalizeSettings(this.state.alertSettings);
  }

  save() {
    this.store.save();
  }

  initState() {
    const { state } = this;
    // génère et mémorise le canal privé des contacts au premier lancement
    state.safetySettings = safety.normalizeSafety({}, state.safetySettings || {});
    // page publique ouverte à tous ou réservée au lien privé (par défaut pour un nouveau compte)
    const { mode, viewKey } = state.privacy || {};
    const known = mode === 'link' || mode === 'public';
    state.privacy = { mode: known ? mode : this.isOwner ? 'public' : 'link', viewKey: viewKey || randomKey(12) };
    // fond de carte choisi dans l'admin (voir features/tracking/tiles.js)
    const map = state.map || {};
    state.map = {
      provider: ['maptiler', 'carto'].includes(map.provider) ? map.provider : 'osm',
      maptilerKey: map.maptilerKey || '',
      cartoKey: map.cartoKey || '',
    };
    this.save();
  }
}

module.exports = { Space };
