'use strict';

/** Page publique : état, flux temps réel (SSE), notifications push. */
const express = require('express');
const sec = require('../../core/security');
const { spaces, PUSH_EXTRA_HOSTS } = require('../../core/context');
const { isAdminOf, publicSpace, requireViewer } = require('../../core/auth');
const { send } = require('../../core/hub');
const { addStream } = require('../../core/streams');
const { publicState } = require('./public-state');

const router = express.Router();

// limite les connexions temps réel simultanées par IP (évite l'épuisement des ressources) ;
// clé : ipKey (IPv6 réduite au préfixe /64, comme les autres limiteurs).
const MAX_STREAMS_PER_IP = 20;
const MAX_STREAMS = 5000;
const streamsByIp = new Map();
const openStreams = () => spaces.all().reduce((n, s) => n + s.clients.size, 0); // plafond du site, tous comptes confondus
function limitStreams(req, res, next) {
  // l'admin connecté n'est jamais compté : saturer les places publiques ne doit pas l'aveugler
  if (isAdminOf(req, req.space)) return next();
  const key = sec.ipKey(req.ip);
  const n = streamsByIp.get(key) || 0;
  if (n >= MAX_STREAMS_PER_IP || openStreams() >= MAX_STREAMS) return res.status(429).end();
  streamsByIp.set(key, n + 1);
  res.on('close', () => {
    const left = (streamsByIp.get(key) || 1) - 1;
    if (left <= 0) streamsByIp.delete(key);
    else streamsByIp.set(key, left);
  });
  next();
}

router.get('/api/stream', publicSpace, limitStreams, requireViewer, (req, res) => {
  res.set({
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders();
  res.write('retry: 3000\n\n');
  res.ztAdmin = isAdminOf(req, req.space); // l'admin voit la trace complète
  send(res, 'full', publicState(req.space, { raw: res.ztAdmin }));
  addStream(req.space.clients, res);
});

router.get('/api/state', publicSpace, requireViewer, (req, res) => res.json(publicState(req.space, { raw: isAdminOf(req, req.space) })));
router.get('/api/access', publicSpace, (req, res) => res.json({ mode: req.space.state.privacy.mode }));

// ---------------------------------------------------------------- notifications push

const pushRouter = express.Router();

pushRouter.get('/api/push/key', publicSpace, requireViewer, (req, res) => res.json({ publicKey: req.space.push.publicKey }));

const pushLimiter = sec.rateLimit({ windowMs: 60 * 60_000, max: 20 });
pushRouter.post('/api/push/subscribe', pushLimiter, publicSpace, requireViewer, (req, res) => {
  try {
    const sub = req.body && req.body.subscription;
    // anti-SSRF : on n'enverra des notifications qu'aux services push des navigateurs
    if (!sub || !sec.isAllowedPushEndpoint(sub.endpoint, PUSH_EXTRA_HOSTS)) throw new Error('Service de notification non reconnu');
    req.space.push.subscribe(sub);
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

pushRouter.post('/api/push/unsubscribe', pushLimiter, publicSpace, requireViewer, (req, res) => {
  req.space.push.unsubscribe(String((req.body && req.body.endpoint) || ''));
  res.json({ ok: true });
});

module.exports = { router, pushRouter };
