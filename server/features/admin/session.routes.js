'use strict';

/** Admin : course en direct (départ, arrivée, reprise, positions, messages, simulation). */
const crypto = require('crypto');
const express = require('express');
const { defaultSession } = require('../../core/store');
const { parsePace } = require('../tracking/stats');
const alerts = require('../alerts/alerts');
const { str } = require('../../core/http');
const { firstName } = require('../../core/text');
const { TRACK_MASK_M } = require('../../core/context');
const { sessionSpace } = require('../../core/auth');
const { broadcast, broadcastFull } = require('../../core/hub');
const { addStream } = require('../../core/streams');
const { publicSession } = require('../tracking/public-state');
const { sendPush, checkAlerts } = require('../alerts/notify');
const { simStatus, isSimRunning, startSim, stopSim, setSimModes } = require('../simulation/sim-runner');
const { ingest } = require('../tracking/ingest.routes');
const { removeSimCheers } = require('../cheers/cheers');
const { notifyCheers } = require('../cheers/cheers.routes');
const { snapshotRecap } = require('../recap/recap');

/** Flux privé de l'admin (alertes de sécurité), authentifié par le cookie de session. */
function adminStream(req, res) {
  const space = sessionSpace(req);
  if (!space) return res.status(401).end();
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.flushHeaders();
  res.write('retry: 3000\n\n');
  addStream(space.adminClients, res);
}

const router = express.Router();

/** Les encouragements envoyés pendant une simulation partent avec elle (boîte admin et fil public). */
function clearSimCheers(space, race) {
  if (!race.cheers.some((c) => c.sim)) return;
  if (removeSimCheers(race)) broadcast(space, 'messages', race.messages);
  space.save();
  notifyCheers(space, race);
}

function requireActive(req, res, next) {
  req.race = req.space.activeRace();
  if (!req.race) return res.status(409).json({ error: "Aucune course n'est en ligne." });
  next();
}

router.post('/session/start', requireActive, (req, res) => {
  const race = req.race;
  if (race.session.simulated) { stopSim(req.space); race.session.status = 'idle'; clearSimCheers(req.space, race); }
  const at = req.body.at ? Date.parse(req.body.at) : NaN;
  const startedAt = Number.isFinite(at) ? at : Date.now();
  if (race.session.status !== 'running') {
    race.session = { ...defaultSession(), status: 'running', startedAt, armedAt: Date.now() };
    race.track = [];
    alerts.resetAlerts(race);
  } else {
    race.session.startedAt = startedAt; // correction de l'heure de départ
  }
  req.space.save();
  broadcastFull(req.space);
  checkAlerts(req.space);
  res.json(race.session);
});

router.post('/session/finish', requireActive, (req, res) => {
  const race = req.race;
  stopSim(req.space);
  if (race.session.status === 'running') {
    race.session.status = 'finished';
    race.session.finishedAt = Date.now();
    race.session.endedBy = 'manual';
    snapshotRecap(race);
    req.space.save();
    // arrivée masquée sur la trace publique : l'état complet remplace les points déjà envoyés
    if (TRACK_MASK_M && race.track.length) broadcastFull(req.space);
    else broadcast(req.space, 'session', publicSession(race.session));
    checkAlerts(req.space);
  }
  res.json(race.session);
});

router.post('/session/resume', requireActive, (req, res) => {
  const race = req.race;
  if (race.session.status === 'finished') {
    race.session.status = 'running';
    race.session.finishedAt = null;
    race.session.endedBy = null;
    delete race.recap; // course reprise : l'ancien récap n'est plus valable
    req.space.save();
    if (TRACK_MASK_M && race.track.length) broadcastFull(req.space);
    else broadcast(req.space, 'session', publicSession(race.session));
  }
  res.json(race.session);
});

router.post('/session/reset', requireActive, (req, res) => {
  stopSim(req.space);
  clearSimCheers(req.space, req.race);
  req.race.session = defaultSession();
  req.race.track = [];
  delete req.race.recap;
  alerts.resetAlerts(req.race);
  req.space.save();
  broadcastFull(req.space);
  res.json(req.race.session);
});

router.post('/positions', (req, res) => {
  res.json(ingest(req.space, Array.isArray(req.body.points) ? req.body.points : []));
});

router.post('/messages', requireActive, (req, res) => {
  const race = req.race;
  const text = str(req.body.text, 500);
  if (!text) return res.status(400).json({ error: 'Message vide' });
  race.messages.unshift({ id: crypto.randomUUID(), text, t: Date.now() });
  race.messages = race.messages.slice(0, 100);
  req.space.save();
  broadcast(req.space, 'messages', race.messages);
  if (req.space.alertSettings().messages) {
    sendPush(req.space, { title: `💬 ${firstName(req.space.state.runner)}`, body: text, tag: `msg-${race.messages[0].id}` });
  }
  res.json(race.messages);
});

router.delete('/messages/:id', requireActive, (req, res) => {
  const race = req.race;
  race.messages = race.messages.filter((m) => m.id !== req.params.id);
  req.space.save();
  broadcast(req.space, 'messages', race.messages);
  res.json(race.messages);
});

// ---------------------------------------------------------------- simulation (test sans courir)

router.post('/sim/start', requireActive, (req, res) => {
  const race = req.race;
  const b = req.body || {};
  if (!race.course) return res.status(409).json({ error: 'Ajoute un parcours GPX à cette course pour la simuler.' });
  if (race.session.status === 'running' && !race.session.simulated) {
    return res.status(409).json({ error: 'Une vraie course est en cours : termine-la ou réinitialise le suivi avant de simuler.' });
  }
  const pace = parsePace(b.pace) || race.targetPace || 330;
  const speed = [1, 5, 10, 30].includes(Number(b.speed)) ? Number(b.speed) : 10;
  const startKm = Math.max(0, Number(b.startKm) || 0);
  res.json(startSim(req.space, race, { pace, speed, startKm, notify: !!b.notify }));
});

router.post('/sim/mode', (req, res) => {
  if (!isSimRunning(req.space)) return res.status(409).json({ error: 'Aucune simulation en cours.' });
  res.json(setSimModes(req.space, req.body || {}));
});

/** Arrête la simulation et efface tout ce qu'elle a produit (positions, alertes). */
router.post('/sim/stop', (req, res) => {
  stopSim(req.space);
  const race = req.space.activeRace();
  if (race) clearSimCheers(req.space, race);
  if (race && race.session.simulated) {
    race.session = defaultSession();
    race.track = [];
    alerts.resetAlerts(race);
    req.space.save();
    broadcastFull(req.space);
  }
  res.json(simStatus(req.space));
});

module.exports = { router, adminStream };
