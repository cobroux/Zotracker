'use strict';

/** Page SOS du coureur : déclenchement et levée d'alerte. */
const express = require('express');
const sec = require('../../core/security');
const { asyncHandler } = require('../../core/http');
const { spaces } = require('../../core/context');
const { sessionSpace } = require('../../core/auth');
const { triggerSos } = require('../alerts/notify');

// Page SOS du coureur : protégée par sa propre clé (pas besoin de se connecter en pleine course).
// Ancien lien (clé du traceur) : déclencher reste possible, comme le bouton SOS de l'appli GPS,
// mais lever l'alerte exige la clé SOS ou la session admin.
const sosRouter = express.Router();
sosRouter.post('/api/sos', sec.rateLimit({ windowMs: 60_000, max: 10 }), asyncHandler(async (req, res) => {
  const b = req.body || {};
  const key = String(b.key || '');
  const bySos = spaces.bySosKey(key);
  const byTracker = bySos ? null : spaces.byTrackerKey(key);
  // une session ne lève que l'alerte de son propre compte, même avec la clé GPS d'un autre
  const own = b.cancel && sec.sameOrigin(req) ? sessionSpace(req) : null;
  const bySession = own && (!byTracker || byTracker === own) ? own : null;
  const space = bySos || byTracker || bySession;
  if (!space) return res.status(401).json({ error: 'Lien SOS invalide' });
  if (b.cancel && !bySos && !bySession) return res.status(403).json({ error: 'Lien SOS périmé : ouvre le nouveau lien SOS de l’admin pour lever l’alerte.' });
  const { alert, delivered } = triggerSos(space, { lat: b.lat, lon: b.lon, acc: b.acc, note: b.note, source: b.source, cancel: !!b.cancel });
  res.json({ ok: true, alert, delivered: await delivered, ...(byTracker ? { outdatedLink: true } : {}) });
}));

module.exports = { sosRouter };
