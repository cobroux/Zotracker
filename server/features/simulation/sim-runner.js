'use strict';

/** Simulation de course (test sans courir) : coureur virtuel qui avance sur le parcours. */
const { defaultSession } = require('../../core/store');
const { addPosition } = require('../tracking/tracker');
const simulator = require('./simulator');
const alerts = require('../alerts/alerts');
const { broadcastFull, broadcastAdmin, broadcastPositions } = require('../../core/hub');
const { checkAlerts } = require('../alerts/notify');

// space.sim : { raceId, timer, notify, ...état du coureur virtuel }, null à l'arrêt
const SIM_TICK = 3000;

function simStatus(space) {
  const { sim } = space;
  const race = space.activeRace();
  const leftover = !!(race && race.session.simulated && !(sim && sim.raceId === race.id));
  if (!sim) return { active: false, leftover };
  return {
    active: true,
    raceId: sim.raceId,
    pace: sim.pace,
    speed: sim.speed,
    notify: sim.notify,
    modes: sim.modes,
    km: Math.round(sim.dist) / 1000,
    leftover: false,
  };
}

const isSimRunning = (space) => !!space.sim;

function stopSim(space) {
  if (!space.sim) return;
  clearInterval(space.sim.timer);
  space.sim = null;
  broadcastAdmin(space, 'sim', simStatus(space));
}

/** Une erreur dans la simulation d'un coureur l'arrête, sans faire tomber le serveur des autres. */
function simTick(space) {
  try {
    advance(space);
  } catch (err) {
    console.error(`Simulation arrêtée (compte ${space.id}) : ${err.message}`);
    stopSim(space);
  }
}

function advance(space) {
  const { sim } = space;
  const race = space.activeRace();
  // course changée, session relancée ou terminée : la simulation s'arrête d'elle-même
  if (!sim || !race || race.id !== sim.raceId || !race.session.simulated || race.session.status !== 'running' || !race.course) {
    stopSim(space);
    return;
  }
  const p = simulator.step(sim, race.course);
  // accéléré : le départ et les positions déjà reçues reculent dans le temps
  const shift = sim.startedAt - race.session.startedAt;
  if (shift) {
    const s = race.session;
    s.startedAt += shift;
    if (s.armedAt) s.armedAt += shift;
    if (s.offCourseSince) s.offCourseSince += shift;
    for (const pt of race.track) pt.t += shift;
  }
  const prevLast = race.track[race.track.length - 1];
  const r = p ? addPosition(race, p) : null;
  const added = r && !r.ignored ? [r] : [];
  space.save();
  // tout l'historique a changé d'heure : on renvoie l'état complet ; sinon, comme une vraie position
  if (shift) broadcastFull(space);
  else if (added.length) broadcastPositions(space, race, added, prevLast, false);
  checkAlerts(space);
  broadcastAdmin(space, 'sim', simStatus(space));
}

/** Lance une simulation sur `race` (déjà validée par l'appelant) et renvoie son état. */
function startSim(space, race, { pace, speed, startKm, notify }) {
  stopSim(space);
  const runner = simulator.createSim({ course: race.course, pace, speed, startKm });
  race.session = { ...defaultSession(), status: 'running', startedAt: runner.startedAt, armedAt: Date.now(), simulated: true, simNotify: notify };
  race.track = [];
  alerts.resetAlerts(race);
  const sim = { ...runner, raceId: race.id, notify };
  space.sim = sim;
  const history = simulator.backfill(sim, race.course);
  for (const p of history) addPosition(race, p);
  // les alertes déjà « passées » dans l'historique ne sont pas rejouées
  if (history.length) alerts.evaluate(race, space.state.runner, space.alertSettings());
  space.save();
  broadcastFull(space);
  sim.timer = setInterval(() => simTick(space), SIM_TICK);
  sim.timer.unref();
  simTick(space);
  return simStatus(space);
}

/** Active ou coupe les incidents simulés (détour, arrêt, perte de signal). */
function setSimModes(space, b) {
  const { sim } = space;
  for (const k of ['detour', 'stopped', 'signalLost']) if (typeof b[k] === 'boolean') sim.modes[k] = b[k];
  simTick(space);
  return simStatus(space);
}

module.exports = { simStatus, isSimRunning, startSim, stopSim, setSimModes };
