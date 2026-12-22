'use strict';

/** Admin : profil du coureur, alertes, sécurité, confidentialité, fond de carte et clés. */
const crypto = require('crypto');
const express = require('express');
const alerts = require('../alerts/alerts');
const safety = require('../sos/safety');
const sec = require('../../core/security');
const { asyncHandler, str } = require('../../core/http');
const { firstName } = require('../../core/text');
const { sanitizeMarker } = require('../races/marker');
const { MAPTILER_KEY, CARTO_KEY } = require('../tracking/tiles');
const { broadcast } = require('../../core/hub');
const { pushPayload } = require('../alerts/notify');
const { closeStreams } = require('../../core/streams');
const { raceInfo } = require('../tracking/public-state');
const { dispatchSafety, triggerSos } = require('../alerts/notify');
const { adminConfig } = require('./admin-config');

const router = express.Router();

router.get('/config', (req, res) => res.json(adminConfig(req.space)));

// ---------------------------------------------------------------- coureur

router.put('/runner', (req, res) => {
  const b = req.body || {};
  const photo = typeof b.photo === 'string' && /^data:image\/(png|jpe?g|webp);base64,/.test(b.photo) && b.photo.length < 800_000
    ? b.photo
    : b.photo === '' ? '' : req.space.state.runner.photo;
  req.space.state.runner = {
    name: str(b.name, 80),
    bib: str(b.bib, 20),
    club: str(b.club, 80),
    goal: str(b.goal, 120),
    bio: str(b.bio, 2000),
    photo,
    marker: sanitizeMarker(b.marker, req.space.state.runner.marker),
    facts: (Array.isArray(b.facts) ? b.facts : [])
      .map((f) => ({ label: str(f && f.label, 60), value: str(f && f.value, 200) }))
      .filter((f) => f.label || f.value)
      .slice(0, 30),
  };
  req.space.save();
  const race = req.space.activeRace();
  broadcast(req.space, 'profile', { runner: req.space.state.runner, race: race ? raceInfo(req.space, race) : null });
  res.json(req.space.state.runner);
});

// ---------------------------------------------------------------- sécurité (privé : admin + contacts de confiance)

router.post('/sos', asyncHandler(async (req, res) => {
  const b = req.body || {};
  const { alert, delivered } = triggerSos(req.space, { lat: b.lat, lon: b.lon, acc: b.acc, note: b.note, source: 'admin', cancel: !!b.cancel });
  res.json({ ok: true, alert, delivered: await delivered });
}));

router.put('/safety', (req, res) => {
  req.space.state.safetySettings = safety.normalizeSafety(req.body || {}, req.space.state.safetySettings);
  req.space.save();
  res.json(adminConfig(req.space));
});

router.post('/safety/new-channel', (req, res) => {
  req.space.state.safetySettings = safety.normalizeSafety({ ntfyTopic: safety.newTopic() }, req.space.state.safetySettings);
  req.space.save();
  res.json(adminConfig(req.space));
});

router.post('/safety/test', asyncHandler(async (req, res) => {
  const a = safety.makeAlert(null, 'test', '🔔 Test des alertes de sécurité', `Tu recevras ici les alertes privées concernant ${firstName(req.space.state.runner)} pendant ses courses.`, null);
  res.json({ delivered: await dispatchSafety(req.space, a) });
}));

// ---------------------------------------------------------------- alertes des supporters

router.put('/alerts', (req, res) => {
  req.space.state.alertSettings = alerts.normalizeSettings(req.body || {});
  req.space.save();
  res.json(adminConfig(req.space));
});

router.post('/alerts/test', asyncHandler(async (req, res) => {
  const a = { id: crypto.randomUUID(), type: 'test', title: '🔔 Alerte de test', body: 'Les notifications fonctionnent !', t: Date.now() };
  broadcast(req.space, 'alert', a);
  res.json(await req.space.push.send(pushPayload(req.space, { title: a.title, body: a.body, tag: a.id })));
}));

// ---------------------------------------------------------------- clés, carte et confidentialité

router.post('/tracker-key/rotate', (req, res) => {
  if (req.space.secrets.trackerKeyFromEnv) return res.status(409).json({ error: 'La clé est définie par la variable TRACKER_KEY du serveur.' });
  // les deux clés : celle des applis GPS et celle du lien SOS
  req.space.secrets.update({ trackerKey: sec.randomKey(18), sosKey: sec.randomKey(18) });
  res.json(adminConfig(req.space));
});

router.put('/map', (req, res) => {
  // commun à tout le site (il détermine aussi la CSP)
  if (!req.space.isOwner) return res.status(403).json({ error: 'Le fond de carte est réglé par le propriétaire du site.' });
  const b = req.body || {};
  const provider = ['maptiler', 'carto'].includes(b.provider) ? b.provider : 'osm';
  const key = String(b.maptilerKey || '').trim();
  const cartoKey = String(b.cartoKey || '').trim();
  if (provider === 'maptiler' && !MAPTILER_KEY.test(key)) return res.status(400).json({ error: 'Clé MapTiler invalide (8 à 256 caractères, sans espace).' });
  if (provider === 'carto' && !CARTO_KEY.test(cartoKey)) return res.status(400).json({ error: 'Clé CARTO invalide (8 à 256 caractères, sans espace).' });
  req.space.state.map = {
    provider,
    maptilerKey: provider === 'maptiler' ? key : req.space.state.map.maptilerKey,
    cartoKey: provider === 'carto' ? cartoKey : req.space.state.map.cartoKey,
  };
  req.space.save();
  res.json(adminConfig(req.space));
});

router.put('/privacy', (req, res) => {
  const mode = req.body && req.body.mode === 'link' ? 'link' : 'public';
  // passage en privé : les abonnés aux notifications qui n'avaient pas le lien sont retirés
  if (mode === 'link' && req.space.state.privacy.mode !== 'link') req.space.state.pushSubscriptions = [];
  req.space.state.privacy.mode = mode;
  req.space.save();
  if (mode === 'link') closeStreams(req.space.clients);
  // les pages ouvertes sans le lien sont déconnectées au prochain rechargement
  res.json(adminConfig(req.space));
});

router.post('/privacy/new-link', (req, res) => {
  req.space.state.privacy.viewKey = sec.randomKey(12);
  req.space.state.pushSubscriptions = []; // révoque aussi les notifications de l'ancien lien
  req.space.save();
  closeStreams(req.space.clients); // coupe les flux ouverts avec l'ancien lien
  res.json(adminConfig(req.space));
});

module.exports = router;
