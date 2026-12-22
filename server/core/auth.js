'use strict';

/** Session admin, double authentification et accès à la page publique en mode « lien privé ». */
const sec = require('./security');
const totp = require('../features/auth/totp');
const { siteSecrets, spaces } = require('./context');

/** Espace du compte connecté, ou null (jeton refusé, session révoquée, compte non actif). */
function sessionSpace(req) {
  const session = sec.readSession(sec.parseCookies(req.get('cookie'))[sec.SESSION_COOKIE], siteSecrets.tokenSecret);
  const space = session && spaces.get(session.uid);
  return space && space.account.status === 'active' && session.version === space.secrets.sessionVersion ? space : null;
}

/** Vrai si la session est celle du compte de cette page : être connecté ailleurs ne donne aucun droit. */
const isAdminOf = (req, space) => !!space && sessionSpace(req) === space;

function requireAdmin(req, res, next) {
  req.space = sessionSpace(req);
  if (!req.space) return res.status(401).json({ error: 'Non autorisé' });
  // anti-CSRF : toute modification doit venir de nos propres pages
  if (req.method !== 'GET' && !sec.sameOrigin(req)) return res.status(403).json({ error: 'Origine refusée' });
  next();
}

/** API publiques : l'espace est désigné par `c` (nom d'adresse), dans l'URL ou le corps. */
function publicSpace(req, res, next) {
  const c = req.query.c !== undefined ? req.query.c : req.body && req.body.c;
  // sans nom : le propriétaire, règle provisoire jusqu'aux adresses /c/<nom> (lot 2)
  req.space = c === undefined ? spaces.owner() : spaces.bySlug(c);
  if (!req.space) return res.status(404).json({ error: 'Introuvable' });
  next();
}

/** Page publique en mode « lien privé » : la clé du lien est exigée. À placer après publicSpace. */
function requireViewer(req, res, next) {
  const { privacy } = req.space.state;
  if (privacy.mode !== 'link' || isAdminOf(req, req.space)) return next();
  const k = req.query.k || (req.body && req.body.k);
  if (sec.safeEqual(String(k || ''), privacy.viewKey)) return next();
  res.status(403).json({ error: 'private', message: 'Ce suivi est privé : il faut le lien partagé par le coureur.' });
}

/** Vérifie un code TOTP (anti-rejeu) ou consomme un code de secours. */
function checkSecondFactor({ secrets }, code) {
  const t = secrets.totp;
  const step = totp.verifyTotp(t.secret, code, { lastStep: t.lastStep || -1 });
  if (step) {
    secrets.update({ totp: { ...t, lastStep: step } });
    return true;
  }
  const i = totp.matchRecovery(code, t.recovery);
  if (i >= 0) {
    secrets.update({ totp: { ...t, recovery: t.recovery.filter((_, j) => j !== i) } });
    console.warn(`${new Date().toISOString()} connexion avec un code de secours (${t.recovery.length - 1} restants)`);
    return true;
  }
  return false;
}

/** Cookie de session de ce compte : à la connexion, ou après un changement de version de session. */
function renewSession(req, res, space) {
  const token = sec.signSession(siteSecrets.tokenSecret, { uid: space.id, version: space.secrets.sessionVersion });
  res.set('Set-Cookie', sec.sessionCookie(req, token, sec.SESSION_TTL));
}

module.exports = { sessionSpace, isAdminOf, requireAdmin, publicSpace, requireViewer, checkSecondFactor, renewSession };
