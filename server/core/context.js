'use strict';

/**
 * Configuration du site (réglages lus dans l'environnement, secrets communs) et registre des espaces
 * des coureurs. Chargé une seule fois au démarrage : les autres modules le requièrent au lieu de
 * dépendre de server/index.js.
 */
const path = require('path');
const { loadSecrets } = require('./store');
const { SLUG } = require('./accounts');
const { migrateToAccounts } = require('./migrate-accounts');
const { Spaces } = require('./spaces');

/**
 * Origine canonique du site (PUBLIC_URL, ex. https://suivi.exemple.fr) : http(s) seulement, sans
 * chemin. Renvoie l'origine normalisée, '' si non définie, ou lève une erreur claire.
 */
function parsePublicUrl(raw) {
  const v = String(raw == null ? '' : raw).trim();
  if (!v) return '';
  let u;
  try {
    u = new URL(v);
  } catch {
    throw new Error(`PUBLIC_URL invalide (« ${v} ») : attendu une origine comme https://suivi.exemple.fr`);
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('PUBLIC_URL invalide : seuls http:// et https:// sont acceptés');
  if ((u.pathname !== '/' && u.pathname !== '') || u.search || u.hash || u.username || u.password) {
    throw new Error('PUBLIC_URL invalide : indique seulement l’origine (https://suivi.exemple.fr), sans chemin ni paramètres');
  }
  return u.origin;
}

/** Compte du propriétaire du site, créé au premier démarrage (sans effet ensuite). */
function ownerFromEnv(env = process.env) {
  const slug = (env.OWNER_SLUG || '').trim() || 'coureur';
  if (!SLUG.test(slug)) throw new Error(`OWNER_SLUG invalide (« ${slug} ») : 3 à 30 caractères, a-z, 0-9 et tiret (ni au début ni à la fin).`);
  return { slug, email: (env.OWNER_EMAIL || '').trim() || null };
}

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', '..', 'data');
const RETENTION_DAYS = Number(process.env.TRACK_RETENTION_DAYS || 90); // 0 = conserver indéfiniment
const PUSH_EXTRA_HOSTS = (process.env.PUSH_ALLOWED_HOSTS || '').split(',').map((h) => h.trim()).filter(Boolean);
const NTFY_SERVER = (process.env.NTFY_SERVER || 'https://ntfy.sh').replace(/\/+$/, '');
// Trace publique : points masqués autour du départ (et de l'arrivée une fois la course finie), en m
const MASK_RAW = process.env.PUBLIC_TRACK_MASK_M;
const TRACK_MASK_M = MASK_RAW == null || MASK_RAW === '' ? 300 : Math.max(0, Number(MASK_RAW) || 0);

let PUBLIC_URL;
let accounts;
let spaces;
let siteSecrets;
try {
  PUBLIC_URL = parsePublicUrl(process.env.PUBLIC_URL);
  const owner = ownerFromEnv();
  const site = loadSecrets(DATA_DIR);
  accounts = migrateToAccounts(DATA_DIR, owner);
  spaces = new Spaces(DATA_DIR, accounts, site, process.env.VAPID_SUBJECT || undefined);
  siteSecrets = { tokenSecret: site.tokenSecret, vapid: site.vapid, generatedPassword: spaces.generatedPassword };
} catch (err) {
  // configuration invalide (ADMIN_PASSWORD trop court, fichier abîmé…) : message clair, pas de pile
  if (require.main && require.main.filename === path.join(__dirname, '..', 'index.js')) {
    console.error(`Démarrage impossible : ${err.message}`);
    process.exit(1);
  }
  throw err;
}

module.exports = { parsePublicUrl, PUBLIC_URL, accounts, spaces, siteSecrets, RETENTION_DAYS, PUSH_EXTRA_HOSTS, NTFY_SERVER, TRACK_MASK_M };
