'use strict';

/** Vue d'ensemble renvoyée à l'admin après chaque modification. */
const safety = require('../sos/safety');
const { RETENTION_DAYS, NTFY_SERVER } = require('../../core/context');
const { raceInfo } = require('../tracking/public-state');
const { siteMap } = require('../tracking/tiles');
const { simStatus } = require('../simulation/sim-runner');

/** Résumé d'une course pour l'admin (sans la trace GPS complète). */
const adminRace = (space, r) => ({
  ...raceInfo(space, r),
  course: r.course,
  session: r.session,
  trackCount: r.track.length,
  messageCount: r.messages.length,
  recapMode: r.recapMode || null,
  createdAt: r.createdAt,
  lastDeviceFixAt: r.lastDeviceFixAt ?? null,
});

/** Le fond de carte est commun au site : seul le propriétaire voit ses clés et peut le modifier. */
const mapConfig = ({ isOwner, state: { map } }) => (isOwner
  ? { provider: map.provider, maptilerKey: map.maptilerKey, cartoKey: map.cartoKey, fromEnv: !!process.env.TILE_URL }
  : { provider: siteMap().provider, maptilerKey: '', cartoKey: '', fromEnv: true });

function adminConfig(space) {
  const { secrets, state, push } = space;
  const race = space.activeRace();
  return {
    account: { slug: space.account.slug }, // adresse publique /c/<nom> ; ni e-mail ni id
    trackerKey: secrets.trackerKey,
    sosKey: secrets.sosKey,
    alertSettings: space.alertSettings(),
    safetySettings: state.safetySettings,
    privacy: state.privacy,
    passwordFromEnv: secrets.passwordFromEnv,
    map: mapConfig(space),
    twoFactor: { enabled: !!(secrets.totp && secrets.totp.enabled), recoveryLeft: secrets.totp && secrets.totp.enabled ? secrets.totp.recovery.length : 0 },
    trackerKeyFromEnv: secrets.trackerKeyFromEnv,
    retentionDays: RETENTION_DAYS,
    ntfyServer: NTFY_SERVER,
    safety: race ? safety.ensureSafety(race) : { alerts: [], sos: null },
    subscribers: push.count,
    runner: state.runner,
    activeRaceId: state.activeRaceId,
    lastDeviceFixAt: state.lastDeviceFixAt ?? null,
    races: state.races.map((r) => adminRace(space, r)),
    sim: simStatus(space),
  };
}

module.exports = { adminConfig };
