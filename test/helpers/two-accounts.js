'use strict';

/** Serveur de test avec deux comptes : `a` est le propriétaire (alice), `b` s'appelle bob. */
const fs = require('fs');
const os = require('os');
const path = require('path');

/** À appeler une fois par fichier, après avoir réglé les variables d'environnement propres au test. */
async function twoAccounts() {
  process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'zt-two-'));
  process.env.ADMIN_PASSWORD = 'mot-de-passe-de-test';
  process.env.OWNER_SLUG = 'alice';
  const srv = require('../../server/index');
  const sec = require('../../server/core/security');
  const { newRace } = require('../../server/core/store');
  const { siteSecrets } = require('../../server/core/context');

  const a = srv.spaces.owner();
  const b = srv.spaces.create({ slug: 'bob', email: null, passwordHash: sec.hashPassword('mot-de-passe-de-bob') });
  for (const [space, name] of [[a, 'alice'], [b, 'bob']]) {
    const race = newRace({ name: `Course de ${name}` });
    space.state.runner.name = name;
    space.state.races.push(race);
    space.state.activeRaceId = race.id;
  }

  const server = srv.start(0);
  await new Promise((r) => server.on('listening', r));
  return {
    srv,
    a,
    b,
    base: `http://127.0.0.1:${server.address().port}`,
    cookieOf: (space) => `${sec.SESSION_COOKIE}=${sec.signSession(siteSecrets.tokenSecret, { uid: space.id, version: space.secrets.sessionVersion })}`,
    close() {
      server.close();
      server.closeAllConnections();
    },
  };
}

module.exports = { twoAccounts };
