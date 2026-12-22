'use strict';

/**
 * Pages servies par coureur : /c/<nom> (suivi), /c/<nom>/recap, /c/<nom>/manifest.webmanifest,
 * avec l'aperçu du lien partagé (Open Graph) inséré côté serveur. `/` est l'accueil ; les anciens
 * liens (/?k=, /recap) redirigent vers la page du propriétaire, paramètres conservés.
 */
const fs = require('fs');
const path = require('path');
const express = require('express');
const { spaces: allSpaces, PUBLIC_URL } = require('../../core/context');
const { SLUG } = require('../../core/accounts');
const { shareMetaTags, recapMetaTags, injectShareMeta, escapeHtml } = require('./share-meta');
const { recapMode } = require('../recap/recap.routes');
const { ensureRecap } = require('../recap/recap');

const PUBLIC_DIR = path.join(__dirname, '..', '..', '..', 'public');
const DEFAULT_FILE = path.join(PUBLIC_DIR, 'index.html');
const HOME_FILE = path.join(PUBLIC_DIR, 'home.html');
const NOT_FOUND_FILE = path.join(PUBLIC_DIR, 'introuvable.html');
const MANIFEST_FILE = path.join(PUBLIC_DIR, 'manifest.webmanifest');
const OWNER_MARKER = '<!-- zt:owner -->';
const MANIFEST_LINK = '<link rel="manifest" href="/manifest.webmanifest">';

/** Contenu du fichier, relu seulement s'il a changé (modification en développement). */
function cachedReader(file) {
  let mtime = 0;
  let html = '';
  return () => {
    const m = fs.statSync(file).mtimeMs;
    if (m !== mtime) {
      html = fs.readFileSync(file, 'utf8');
      mtime = m;
    }
    return html;
  };
}

/**
 * Origine des liens og:url / og:image : PUBLIC_URL si défini (un Host forgé est ignoré), sinon
 * celle de la requête (trust proxy donne le bon protocole derrière Caddy), limitée à http/https.
 */
function pageOrigin(req, publicUrl = '') {
  if (publicUrl) return publicUrl;
  const proto = req.protocol === 'https' ? 'https' : 'http';
  return `${proto}://${req.get('host')}`;
}

/** Espace du coureur `slug`, ou null si le nom est invalide ou inconnu (aucune recherche hors motif). */
function spaceFromSlug(sp, slug) {
  return typeof slug === 'string' && SLUG.test(slug) ? sp.bySlug(slug) : null;
}

/** Partie `?…` de l'URL demandée, telle quelle (vide sans paramètres). */
const searchOf = (req) => {
  const i = req.originalUrl.indexOf('?');
  return i < 0 ? '' : req.originalUrl.slice(i);
};

const readNotFound = cachedReader(NOT_FOUND_FILE);

/** 404 « Coureur introuvable » ; même réponse pour un nom invalide ou inconnu. */
function notFound(res) {
  res.status(404).set('Cache-Control', 'no-store').type('html').send(readNotFound());
}

/**
 * Middleware commun de /c/:slug… : `/c/Alice`, `/C/alice` → 301 vers `/c/alice`, nom inconnu → 404,
 * sinon `req.runnerSpace`.
 */
function runnerParam(sp) {
  return (req, res, next) => {
    const slug = req.params.slug;
    const lower = slug.toLowerCase();
    // adresse canonique : /C/bob ou /c/%62ob servirait la page de Bob alors que le navigateur, qui lit le
    // nom dans le chemin brut, parlerait à l'API du propriétaire
    const tail = req.path.split('/').slice(3).map((p) => '/' + p).join('').toLowerCase();
    if (SLUG.test(lower) && req.path !== `/c/${lower}${tail}`) return res.redirect(301, `/c/${lower}${tail}${searchOf(req)}`);
    const space = spaceFromSlug(sp, slug);
    if (!space) return notFound(res);
    req.runnerSpace = space;
    next();
  };
}

/** Lien de l'accueil vers le propriétaire ; son nom seulement si sa page est publique. */
function ownerLink(space) {
  const name = (space.state.runner.name || '').trim();
  const text = space.state.privacy.mode !== 'link' && name ? `Suivre ${name} en direct` : 'Ouvrir la page de suivi';
  return `<a id="ownerLink" class="home-cta" href="/c/${escapeHtml(space.account.slug)}">${escapeHtml(text)}</a>`;
}

/**
 * Accueil, page de suivi et manifeste par coureur. `file` et `publicUrl` ne sont changés que par les tests.
 * Avant le static : sinon /c/… serait un 404 et /index.html la page brute.
 */
function pageRouter(file = DEFAULT_FILE, publicUrl = PUBLIC_URL, sp = allSpaces) {
  const read = cachedReader(file);
  const readHome = cachedReader(HOME_FILE);
  const manifest = JSON.parse(fs.readFileSync(MANIFEST_FILE, 'utf8'));
  const router = express.Router();

  router.get(['/', '/index.html', '/home.html'], (req, res) => {
    const owner = sp.owner();
    if (req.query.k !== undefined) return res.redirect(302, `/c/${owner.account.slug}${searchOf(req)}`);
    const html = readHome().replace(OWNER_MARKER, () => ownerLink(owner));
    res.set('Cache-Control', 'no-store').type('html').send(html);
  });

  router.get('/c/:slug', runnerParam(sp), (req, res) => {
    const space = req.runnerSpace;
    const slug = space.account.slug;
    const tags = shareMetaTags({ origin: pageOrigin(req, publicUrl), slug, privacy: space.state.privacy, runner: space.state.runner, race: space.activeRace() });
    const html = injectShareMeta(read(), tags).replace(MANIFEST_LINK, () => `<link rel="manifest" href="/c/${slug}/manifest.webmanifest">`);
    res.set('Cache-Control', 'no-store').type('html').send(html);
  });

  router.get('/c/:slug/manifest.webmanifest', runnerParam(sp), (req, res) => {
    const start = `/c/${req.runnerSpace.account.slug}`;
    res.type('application/manifest+json').send(JSON.stringify({ ...manifest, id: start, start_url: start }));
  });
  return router;
}

const RECAP_FILE = path.join(PUBLIC_DIR, 'recap.html');

/** Récap par coureur ; /recap et /recap.html (anciens liens) redirigent vers celui du propriétaire. */
function recapPageRouter(file = RECAP_FILE, publicUrl = PUBLIC_URL, sp = allSpaces) {
  const read = cachedReader(file);
  const router = express.Router();
  router.get(['/recap', '/recap.html'], (req, res) => res.redirect(302, `/c/${sp.owner().account.slug}/recap${searchOf(req)}`));
  router.get('/c/:slug/recap', runnerParam(sp), (req, res) => {
    const space = req.runnerSpace;
    const id = typeof req.query.r === 'string' ? req.query.r : '';
    const race = space.state.races.find((r) => r.id === id && r.session && r.session.status === 'finished') || null;
    const mode = race ? recapMode(space, race) : 'off';
    const recap = race && mode === 'public' ? ensureRecap(race) : null;
    const tags = recapMetaTags({ origin: pageOrigin(req, publicUrl), slug: space.account.slug, mode, runner: space.state.runner, race, recap });
    res.set('Cache-Control', 'no-store').type('html').send(injectShareMeta(read(), tags));
  });
  return router;
}

module.exports = { pageRouter, recapPageRouter, pageOrigin };
