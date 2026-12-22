'use strict';

/** Temps réel (Server-Sent Events) : diffusions vers les pages ouvertes d'un seul espace. */
const { haversine } = require('./geo');
const { spaces, TRACK_MASK_M } = require('./context');
const { isAdminOf } = require('./auth');
const { compactPoint, raceInfo, publicSession, publicTrack, publicState } = require('../features/tracking/public-state');

const frame = (event, data) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

function send(res, event, data) {
  res.write(frame(event, data));
}

/** adminData : variante envoyée aux pages de ce compte connecté (trace complète, non masquée). */
function broadcast(space, event, data, adminData = data) {
  // session revérifiée à chaque envoi : déconnexion ou « déconnecter tous les appareils » pris en compte
  // chaque variante n'est sérialisée qu'une fois, pas une fois par client
  const pub = frame(event, data);
  const adm = adminData === data ? pub : frame(event, adminData);
  for (const res of space.clients) res.write(adm !== pub && res.ztAdmin && isAdminOf(res.req, space) ? adm : pub);
}

/** Diffuse l'état complet (version masquée au public, complète pour l'admin). */
function broadcastFull(space) {
  const pub = publicState(space);
  const hasAdmin = TRACK_MASK_M > 0 && [...space.clients].some((res) => res.ztAdmin);
  broadcast(space, 'full', pub, hasAdmin ? publicState(space, { raw: true }) : pub);
}

setInterval(() => {
  for (const s of spaces.all()) for (const res of [...s.clients, ...s.adminClients, ...s.sosClients]) res.write(': ping\n\n');
}, 25_000).unref();

/** Prévient les pages ouvertes si la course modifiée est celle en ligne. */
function notifyIfActive(space, race, event = 'full') {
  if (race && race.id === space.state.activeRaceId) {
    if (event === 'full') broadcastFull(space);
    else broadcast(space, event, { runner: space.state.runner, race: raceInfo(space, race) });
  }
}

function broadcastAdmin(space, event, data) {
  const msg = frame(event, data);
  for (const res of space.adminClients) res.write(msg);
}

/**
 * Diffuse de nouveaux points : en incrémental (comme une vraie position), ou l'état complet à la
 * sortie de la zone du départ (le marqueur réapparaît, trace resynchronisée) et à l'arrivée (la fin
 * de trace passe dans la zone masquée). Le public ne reçoit jamais un point situé dans une zone
 * masquée, pas même la position actuelle ; l'admin reçoit tout.
 */
function broadcastPositions(space, race, added, prevLast, wasFinished) {
  const session = publicSession(race.session);
  const all = { points: added.map(compactPoint), session };
  if (!TRACK_MASK_M) return broadcast(space, 'positions', all);
  const visible = new Set(publicTrack(race));
  const last = race.track[race.track.length - 1];
  const leftZone = prevLast && !visible.has(prevLast) && visible.has(last) && haversine(last.lat, last.lon, race.track[0].lat, race.track[0].lon) >= TRACK_MASK_M;
  if (leftZone || (race.session.status === 'finished' && !wasFinished)) return broadcastFull(space);
  broadcast(space, 'positions', { points: added.filter((p) => visible.has(p)).map(compactPoint), session }, all);
}

module.exports = { send, broadcast, broadcastFull, broadcastAdmin, broadcastPositions, notifyIfActive };
