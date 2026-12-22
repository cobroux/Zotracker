# Comptes, lot 1 : séparer les données par coureur

> **Pour les agents :** SOUS-SKILL REQUIS : superpowers:subagent-driven-development ou superpowers:executing-plans, tâche par tâche. Les étapes utilisent des cases (`- [ ]`).

**Objectif :** ranger les données de chaque coureur dans son propre dossier et faire travailler tout le serveur dans l'espace d'un coureur précis, sans changement visible hors une reconnexion.

**Architecture :** un registre `spaces` charge un `Space` par compte (stockage, secrets, flux, simulation). Chaque requête résout son espace dans `req.space`, puis le passe explicitement aux fonctions. Les exports globaux de `core/context.js` restent des alias du propriétaire pendant la conversion ; la tâche 6 les supprime.

**Technique :** Node 22, Express 5, CommonJS, stockage JSON, `node:test`.

**Spec :** `docs/specs/SPEC-comptes.md`

## Contraintes globales

- Aucune nouvelle dépendance. Commentaires et messages en français. Fichiers de 800 lignes au plus.
- Une course, une clé, un SOS ou un événement ne passe jamais d'un compte à l'autre.
- Un SOS n'est jamais bloqué par un compte tiers en erreur.
- `data/state.json` n'est ni modifié, ni déplacé, ni supprimé par la migration.
- Fichiers de données en `0600`, dossiers en `0700`, écritures atomiques.
- Les adresses `/api/ingest`, `/sos`, `/api/sos` et les clés existantes ne changent pas.
- Aucune route d'inscription dans ce lot.
- Fin de chaque tâche : `npm run check` et `npm test` verts. **Commit seulement avec l'accord de l'utilisateur**, fichiers ajoutés un par un, message `Domaine : résumé`, sans mention d'IA.

## Points de vigilance

1. `state.json` illisible chez un coureur : les autres comptes démarrent, son fichier n'est pas écrasé (tâche 2).
2. `accounts.json` disparu alors que des dossiers existent : refus de démarrer, jamais une nouvelle migration depuis de vieilles données (tâche 1).
3. `ADMIN_PASSWORD` retiré du `.env` après la migration : le propriétaire garde un moyen de se connecter (tâche 2).
4. `?c=a&c=b`, `?c=__proto__` ou nom inconnu : 404, jamais 500 ni la page du propriétaire (tâche 3).
5. Clé GPS renouvelée : l'ancienne est refusée et la nouvelle acceptée sans redémarrage (tâche 2).

## Fichiers

| Fichier | Rôle |
|---|---|
| `server/core/accounts.js` (nouveau) | lecture et écriture de `accounts.json` |
| `server/core/migrate-accounts.js` (nouveau) | passage de l'ancien format au dossier du propriétaire |
| `server/core/space.js` (nouveau) | espace d'un coureur |
| `server/core/spaces.js` (nouveau) | registre : par id, nom, clé GPS, clé SOS |
| `server/core/context.js` | configuration du site et registre |
| `server/core/store.js` | exporte `readJson`, `writeJson`, `loadSecrets` |
| `test/helpers/two-accounts.js` (nouveau) | serveur de test avec deux comptes |

---

### Tâche 1 : comptes et migration

**Fichiers :** créer `server/core/accounts.js`, `server/core/migrate-accounts.js`, `test/core/accounts.test.js`, `test/core/migrate-accounts.test.js` ; modifier `server/core/store.js`.

**Produit :**
- `store.js` : `readJson(file)`, `writeJson(file, data)`, `loadSecrets(dir)` (corps actuel de `Store.prototype.secrets`, qui l'appelle désormais).
- `class Accounts(dir)` : `list()`, `byId(id)`, `bySlug(slug)`, `add(fields) -> account`, `update(id, changes) -> account`. `add` et `update` écrivent aussitôt, de façon synchrone, et lèvent une erreur si le nom est invalide ou pris.
- `SLUG = /^[a-z0-9][a-z0-9-]{1,28}[a-z0-9]$/`
- Compte : `{ id, email, slug, role, status, passwordHash, sessionVersion, totp, createdAt }`, `email` valant `null` si absent.
- `migrateToAccounts(dir, { slug, email }) -> Accounts` : ne fait rien si `accounts.json` existe.

- [ ] **Étape 1 : tests qui échouent**, `accounts.test.js`

```js
test('ajoute, relit et refuse un nom pris ou invalide', () => {
  const a = new Accounts(dir).add({ slug: 'alice', role: 'runner', status: 'active' });
  assert.match(a.id, /^[0-9a-f-]{36}$/);
  assert.strictEqual(new Accounts(dir).bySlug('alice').id, a.id);
  assert.throws(() => new Accounts(dir).add({ slug: 'alice' }), /déjà pris/);
  for (const slug of ['ab', 'Alice', '-ab', 'a/b', '../x', 'a'.repeat(31)]) {
    assert.throws(() => new Accounts(dir).add({ slug }), /invalide/);
  }
  assert.strictEqual(fs.statSync(path.join(dir, 'accounts.json')).mode & 0o777, 0o600);
});
```

- [ ] **Étape 2 : tests qui échouent**, `migrate-accounts.test.js`. Jeu de données : 2 courses (une avec trace, messages, encouragements et récap), 1 abonné push, 2FA active, clés GPS et SOS, `privacy` en `link`.

```js
test('conserve toutes les données et laisse state.json intact', () => {
  const before = fs.readFileSync(path.join(dir, 'state.json'));
  const owner = migrateToAccounts(dir, { slug: 'enzo', email: null }).bySlug('enzo');
  const userDir = path.join(dir, 'users', owner.id);
  assert.deepStrictEqual(readJson(path.join(userDir, 'state.json')), JSON.parse(before));
  assert.deepStrictEqual(readJson(path.join(userDir, 'secrets.json')), { trackerKey: old.trackerKey, sosKey: old.sosKey });
  assert.strictEqual(owner.role, 'owner');
  assert.strictEqual(owner.status, 'active');
  assert.strictEqual(owner.passwordHash, old.adminPasswordHash);
  assert.deepStrictEqual(owner.totp, old.totp);
  assert.deepStrictEqual(fs.readFileSync(path.join(dir, 'state.json')), before);
  assert.strictEqual(fs.statSync(userDir).mode & 0o777, 0o700);
});
```

  Autres tests, avec leur résultat attendu :
  - `une seconde exécution ne change rien` : contenu de `accounts.json` identique.
  - `reprend après une coupure avant accounts.json` : dossier avec `.migrating` présent, puis relance ; un seul dossier dans `users/`, mêmes données que ci-dessus.
  - `refuse de démarrer si accounts.json manque alors que des comptes existent` : dossier sans `.migrating` ; `assert.throws(…, /accounts\.json.*sauvegarde/)`, dossier intact.
  - `installation neuve` : dossier vide ; un propriétaire créé, clés de 24 caractères.
  - `ancien format à une seule course` (racine `race`, `course`, `track`) : une course dans l'espace chargé.

- [ ] **Étape 3 :** `node --test test/core/accounts.test.js test/core/migrate-accounts.test.js`. Attendu : échec, modules introuvables.
- [ ] **Étape 4 : écrire les deux modules.** `state.json` est recopié tel quel : `Store` convertit déjà les anciens formats à la lecture. Ordre imposé de la migration :
  1. Si `accounts.json` manque : supprimer les dossiers `users/<id>` contenant `.migrating` ; s'il en reste un autre, lever l'erreur.
  2. Créer `users/<id>` avec le fichier `.migrating`, puis écrire `state.json` (s'il existe) et `secrets.json`.
  3. Écrire `accounts.json`.
  4. Effacer `.migrating`, y compris s'il en reste un alors que `accounts.json` existe.
- [ ] **Étape 5 :** relancer l'étape 3 (attendu : tout passe), puis `npm run check` et `npm test`.

### Tâche 2 : espace d'un coureur et registre

**Fichiers :** créer `server/core/space.js`, `server/core/spaces.js`, `test/core/spaces.test.js` ; modifier `server/core/context.js`, `server/index.js`, `test/core/security.test.js`, `test/auth/twofactor.test.js`, `test/sos/sos.test.js` (chemins des fichiers lus).

**Consomme :** tâche 1.

**Produit :**
- `class Space` : `id`, `account`, `isOwner`, `store`, `state`, `secrets`, `push`, `clients`, `adminClients`, `sosClients` (des `Set`), `sim` et `pendingTotp` (`null` au départ), `activeRace()`, `alertSettings()`, `save()`.
- `space.secrets` garde la forme actuelle : `trackerKey`, `sosKey`, `trackerKeyFromEnv`, `passwordHash`, `passwordFromEnv`, `sessionVersion`, `totp`, `update(changes)`. `update` écrit les clés dans `users/<id>/secrets.json` et le reste dans `accounts.json`. Les variables d'environnement ne s'appliquent qu'au propriétaire.
- `class Spaces` : `owner()`, `all()`, `get(id)`, `bySlug(slug)`, `byTrackerKey(key)`, `bySosKey(key)`, `create({ slug, email, passwordHash }) -> Space`. Les recherches renvoient `null` si rien ne correspond.
- `context.js` ajoute `accounts`, `spaces` et `siteSecrets` (`tokenSecret`, `vapid`, `generatedPassword`). `store`, `state`, `secrets`, `push`, `activeRace`, `alertSettings` deviennent des alias de `spaces.owner()`, provisoires.
- `index.js` exporte toujours `store`, `state`, `secrets` (ceux du propriétaire) pour les tests, et en plus `spaces`.

- [ ] **Étape 1 : tests qui échouent**, `spaces.test.js`

```js
test('deux espaces ne partagent rien', () => {
  const a = spaces.owner();
  const b = spaces.create({ slug: 'bob', email: null, passwordHash: null });
  assert.notStrictEqual(a.state, b.state);
  assert.notStrictEqual(a.clients, b.clients);
  assert.notStrictEqual(a.secrets.trackerKey, b.secrets.trackerKey);
  assert.notStrictEqual(a.state.safetySettings.ntfyTopic, b.state.safetySettings.ntfyTopic);
  assert.strictEqual(a.push.publicKey, b.push.publicKey);
  assert.strictEqual(b.state.privacy.mode, 'link');
  assert.strictEqual(b.isOwner, false);
});

test('clé renouvelée : effet immédiat', () => {
  const b = spaces.bySlug('bob');
  const old = b.secrets.trackerKey;
  b.secrets.update({ trackerKey: 'n'.repeat(24) });
  assert.strictEqual(spaces.byTrackerKey(old), null);
  assert.strictEqual(spaces.byTrackerKey('n'.repeat(24)), b);
  assert.strictEqual(spaces.bySosKey('n'.repeat(24)), null);
});
```

  Autres tests :
  - `état illisible d'un coureur` : le registre démarre, `get(id)` vaut `null`, une erreur est journalisée sans donnée personnelle, le fichier est identique octet pour octet.
  - `état illisible du propriétaire` : le démarrage échoue avec `/illisible/`, comme aujourd'hui.
  - `ADMIN_PASSWORD et TRACKER_KEY` : appliqués au propriétaire, sans effet sur Bob.
  - `ADMIN_PASSWORD retiré ensuite` : le propriétaire reçoit un mot de passe généré, enregistré haché dans son compte.
  - `clé vide, undefined ou tableau` : `byTrackerKey` et `bySosKey` renvoient `null`.
  - `OWNER_SLUG invalide` : erreur claire au démarrage. Valeur par défaut : `coureur`.

- [ ] **Étape 2 :** `node --test test/core/spaces.test.js`. Attendu : échec, module introuvable.
- [ ] **Étape 3 : écrire `Space` et `Spaces`.** Les initialisations de `state` faites dans `context.js` (sécurité, confidentialité, carte) passent dans `Space`. L'index des clés est une `Map` dont la clé est le SHA-256 de la valeur : la recherche ne révèle rien par sa durée. L'arrêt du serveur enregistre et ferme les flux de `spaces.all()`.
- [ ] **Étape 4 :** adapter les chemins des trois tests existants, puis `npm run check` et `npm test`. Attendu : tout passe.

### Tâche 3 : session et choix de l'espace

**Fichiers :** modifier `server/core/security.js`, `server/core/auth.js`, `server/features/auth/auth.routes.js`, `server/features/admin/admin-config.js`, `server/index.js` ; créer `test/helpers/two-accounts.js`, `test/auth/session-space.test.js`.

**Produit :**
- `signSession(secret, { uid, version }, now)` et `readSession(token, secret, now) -> { uid, version } | null`, qui remplace `verifySession`.
- `sessionSpace(req) -> Space | null` : signature, version et statut `active` vérifiés.
- `isAdminOf(req, space) -> boolean` : vrai seulement si la session appartient à cet espace.
- `requireAdmin` remplit `req.space` depuis la session.
- `publicSpace(req, res, next)` : remplit `req.space` depuis `c` (requête ou corps). Sans `c` : le propriétaire, règle provisoire que le lot 2 retirera. Valeur inconnue ou non textuelle : 404 `{ error: 'Introuvable' }`.
- `requireViewer` utilise `req.space` et se place après `publicSpace`.
- `checkSecondFactor(space, code)`, `renewSession(req, res, space)`, `adminConfig(space)`.
- `twoAccounts() -> { srv, base, a, b, cookieOf(space), close() }` : `a` est le propriétaire, `b` s'appelle `bob` ; chacun a une course active nommée d'après lui.

- [ ] **Étape 1 : tests qui échouent**

```js
test('la session de Bob n’ouvre que l’espace de Bob', async () => {
  const cfg = await (await fetch(`${base}/api/admin/config`, { headers: { cookie: cookieOf(b) } })).json();
  assert.strictEqual(cfg.trackerKey, b.secrets.trackerKey);
});

test('nom absent, inconnu ou piégé', async () => {
  assert.strictEqual((await fetch(`${base}/api/state`)).status, 200);
  for (const q of ['c=inconnu', 'c=bob&c=alice', 'c=__proto__', 'c=']) {
    assert.strictEqual((await fetch(`${base}/api/state?${q}`)).status, 404, q);
  }
});
```

  Autres tests :
  - Ancien cookie sans compte, signature modifiée ou `uid` inconnu : 401.
  - Changer la version de session de Bob le déconnecte, pas le propriétaire.
  - Une activation 2FA commencée par A ne peut pas être confirmée par B.
  - Un compte dont le statut n'est pas `active` : 401 sur `/api/admin/config`.
  - Un gros corps GPX sans session : 401 avant lecture, comme aujourd'hui.

- [ ] **Étape 2 :** `node --test test/auth/session-space.test.js`. Attendu : échec.
- [ ] **Étape 3 : implémenter.** La connexion par mot de passe seul reste celle du propriétaire dans ce lot. Dans `adminConfig(space)`, pour un autre compte que le propriétaire, `map` vaut `{ provider, maptilerKey: '', cartoKey: '', fromEnv: true }` : cela désactive déjà le formulaire et ne transmet aucune clé.
- [ ] **Étape 4 :** `npm run check` et `npm test`. Attendu : tout passe.

### Tâche 4 : temps réel, état public et récap

**Fichiers :** modifier `server/core/hub.js`, `server/features/tracking/public-state.js`, `server/features/tracking/public.routes.js`, `server/features/recap/recap.routes.js`, `server/features/share/page.routes.js` et leurs appelants ; tests `test/core/hub.test.js`, `test/tracking/privacy.test.js`, nouveau `test/tracking/isolation-stream.test.js`.

**Produit :** `space` devient le premier paramètre :
- `broadcast(space, event, data, adminData)`, `broadcastFull(space)`, `broadcastAdmin(space, event, data)`, `broadcastPositions(space, race, added, prevLast, wasFinished)`, `notifyIfActive(space, race, event)`. `send` ne change pas.
- `publicState(space, { raw })`, `raceInfo(space, race)`, `recapMode(space, race)`.
- `hub.js` n'exporte plus `clients`, `adminClients` ni `sosClients`.

Les appelants que les tâches 5 et 6 convertiront passent `spaces.owner()` en attendant.

- [ ] **Étape 1 : tests qui échouent**
  - Un flux ouvert sur chaque compte, une position pour A : le flux de A la reçoit, celui de B ne reçoit rien en 300 ms. Même test pour les flux admin.
  - Connecté en A, `/api/state?c=bob` avec la clé de lien de Bob : la trace est masquée, identique à celle d'un anonyme.
  - Connecté en A, sans la clé : 403 sur `/api/state?c=bob`, `/api/stream?c=bob` et le récap privé de Bob.
  - `/api/recap/<course de A>?c=bob` : 404. `/api/recap?c=bob` ne liste que les courses de Bob.
- [ ] **Étape 2 :** `node --test test/tracking/isolation-stream.test.js`. Attendu : échec.
- [ ] **Étape 3 : convertir.** Le plafond de 5 000 flux reste celui du site, calculé sur la somme des espaces.
- [ ] **Étape 4 :** `npm run check` et `npm test`. Attendu : tout passe.

### Tâche 5 : GPS, alertes, SOS, simulation, encouragements, rétention

**Fichiers :** modifier `server/features/tracking/ingest.routes.js`, `server/features/alerts/notify.js`, `server/features/sos/sos.routes.js`, `server/features/simulation/sim-runner.js`, `server/features/cheers/cheers.routes.js`, `cheers.sos.routes.js`, `server/core/retention.js` ; tests existants associés, nouveau `test/sos/isolation-sos.test.js`.

**Produit :**
- `ingest(space, points)`, `noteDeviceFix(space, race, now)`.
- `sendPush(space, payload)`, `checkAlerts(space)`, `dispatchSafety(space, alert)`, `triggerSos(space, options)`, `retryUndeliveredSos()` (tous les espaces).
- `simStatus(space)`, `isSimRunning(space)`, `startSim(space, race, options)`, `stopSim(space)`, `setSimModes(space, modes)`. L'état vit dans `space.sim`.
- `notifyCheers(space, race)`, `deliverToSos(space, race)`, `purgeOldTracks(now)` (tous les espaces).

- [ ] **Étape 1 : tests qui échouent.** Faux serveur ntfy sur le modèle de `test/sos/sos.test.js`.

```js
test('le SOS de Bob n’atteint que ses contacts', async () => {
  await post('/api/sos', { key: b.secrets.sosKey, lat: 45, lon: 6 });
  assert.deepStrictEqual(ntfyReceived.map((m) => m.topic), [b.state.safetySettings.ntfyTopic]);
  assert.strictEqual(a.activeRace().safety.sos, null);
});
```

  Autres tests :
  - `alarm=sos` avec la clé GPS de Bob : même résultat. La clé GPS de Bob ne lève pas l'alerte (403).
  - A, connecté, ne peut pas lever le SOS de Bob avec sa session : l'annulation par session agit sur l'espace de la session.
  - Une erreur levée pendant `checkAlerts` ou la relance d'un compte n'empêche pas la livraison du SOS d'un autre.
  - Position avec la clé de Bob : ajoutée chez Bob seulement.
  - Deux simulations en parallèle ; arrêter celle de A laisse tourner celle de Bob.
  - Le même encouragement de la même IP vers A puis Bob arrive chez les deux.
  - La rétention efface les anciennes traces des deux comptes.
- [ ] **Étape 2 :** `node --test test/sos/isolation-sos.test.js`. Attendu : échec.
- [ ] **Étape 3 : convertir.** Les minuteries parcourent `spaces.all()` avec un `try/catch` par espace, qui journalise l'identifiant du compte et le message. L'anti-doublon des encouragements inclut `space.id` dans sa clé.
- [ ] **Étape 4 :** `npm run check` et `npm test`. Attendu : tout passe.

### Tâche 6 : routes admin, fin de l'état global, test d'isolation complet

**Fichiers :** modifier `server/features/admin/session.routes.js`, `settings.routes.js`, `server/features/races/races.routes.js`, `server/features/cheers/cheers.admin.routes.js`, `server/features/recap/recap.routes.js` (partie admin), `server/features/tracking/tiles.js`, `server/core/context.js` ; tests qui importent `state` depuis `context` ; nouveau `test/core/isolation.test.js`.

**Produit :** `context.js` n'exporte plus `store`, `state`, `secrets`, `push`, `activeRace` ni `alertSettings`. Les tests passent par `spaces.owner()`.

- [ ] **Étape 1 : tests qui échouent**

```js
test('aucun état global exporté', () => {
  const ctx = require('../../server/core/context');
  for (const k of ['store', 'state', 'secrets', 'push', 'activeRace', 'alertSettings']) assert.ok(!(k in ctx), k);
});
```

  Un test en table couvre **toutes** les routes `/api/admin` : session de Bob, identifiants de course, de message et d'encouragement de A. Attendu : aucune donnée de A dans la réponse, 404 si une course ou un encouragement de A est dans l'adresse, et `a.state` identique avant et après (`deepStrictEqual` sur une copie). La table est comparée aux routes déclarées dans les routeurs Express : une route ajoutée plus tard sans entrée fait échouer le test.

  Autres tests :
  - Bob reçoit 403 sur `PUT /api/admin/map` ; le propriétaire garde l'accès.
  - `GET /api/admin/config` de Bob ne contient aucune clé, aucun canal ntfy et aucune course de A.
  - Sans session : 401 sur toute la table.
- [ ] **Étape 2 :** `node --test test/core/isolation.test.js`. Attendu : échec.
- [ ] **Étape 3 : convertir** avec `req.space`, puis retirer les alias. `tiles.js` lit la carte dans `spaces.owner().state.map`.
- [ ] **Étape 4 :** `grep -rnE "spaces\.owner\(\)" server`. Attendu : seulement `core/auth.js` (règle provisoire), `features/auth/auth.routes.js` (connexion), `features/tracking/tiles.js`, `features/share/page.routes.js` (pages `/` et `/recap` jusqu'au lot 2) et `index.js`.
- [ ] **Étape 5 :** `npm run check` et `npm test`. Attendu : tout passe.

### Tâche 7 : restauration, configuration et répétition

**Fichiers :** modifier `deploy/restore.sh`, `deploy/restore-test.sh`, `deploy/oracle/zotracker.server.yml`, `deploy/oracle/env.example`, `docs/DEPLOIEMENT.md`, `docs/specs/CAPABILITIES.md`, `README.md`, `CLAUDE.md` (structure de `core/`) ; créer `test/deploy/restore.test.js`.

- [ ] **Étape 1 : tests qui échouent.** Les scripts tournent avec de faux `docker`, `age` et `rclone` placés en tête du `PATH` ; le faux `docker` remplace `/app/data` par un dossier temporaire.
  - Archive à deux comptes restaurée sur des données existantes : arborescence identique à l'archive, aucun ancien fichier restant, fichiers `0600`, dossiers `0700`.
  - Archive d'avant migration : `state.json` et `secrets.json` restaurés, `accounts.json` et `users/` absents.
  - `restore-test.sh` accepte les deux formats et échoue si un `users/<id>/state.json` est vide ou si `accounts.json` et `state.json` manquent tous les deux.
- [ ] **Étape 2 :** `node --test test/deploy/restore.test.js`. Attendu : échec sur les sous-dossiers.
- [ ] **Étape 3 : corriger.** Dans le conteneur : `rm -rf /app/data/* && tar xzf - -C /app/data --no-same-owner && chmod -R u=rwX,go= /app/data`.
- [ ] **Étape 4 :** ajouter `OWNER_SLUG: enzo` dans `zotracker.server.yml`, `OWNER_EMAIL=` dans `env.example`, et documenter les deux.
- [ ] **Étape 5 : répéter la migration et le retour arrière** dans un dossier `mktemp -d`, avec des données fictives :
  1. Lancer la version `c08b3a3` depuis un worktree temporaire, créer une course et envoyer des positions, puis arrêter.
  2. Lancer la nouvelle version : la course, la trace et les clés sont là.
  3. Relancer `c08b3a3` sur le même dossier : elle démarre avec les données d'avant migration.
  4. Retirer le worktree et vérifier qu'aucun serveur lancé pour l'essai ne tourne encore.
- [ ] **Étape 6 : écrire la procédure de mise en production** dans `docs/DEPLOIEMENT.md` :
  1. Pas de déploiement pendant une course ni la veille.
  2. Lancer `backup.sh` à la main : `deploy.sh` ne sauvegarde pas si la dernière sauvegarde a moins de 24 h.
  3. Déployer, se reconnecter, vérifier les courses, envoyer un point GPS et un SOS de test.
  4. Après vérification, supprimer l'ancien `data/state.json`. Le retour arrière simple n'est alors plus possible.
- [ ] **Étape 7 :** `npm run check` et `npm test`, puis revue `zt-reviewer` et `zt-security` sur toute la branche.

## Couverture de la spec

| Critère | Tâche |
|---|---|
| 1. Isolation | 3 à 6 |
| 2. Trace masquée et lien privé pour un autre compte | 4 |
| 3. SOS cloisonné (compte suspendu ou déchargé : lot 4) | 5 |
| 4. Migration complète et reprise | 1 |
| 5. Retour à l'ancienne version | 7 |
| 6. Restauration de deux comptes | 7 |

Les critères 7 à 10 relèvent des lots 2 à 4. `data/secrets.json` garde après la migration l'ancien mot de passe haché et les anciennes clés, nécessaires au retour arrière : à nettoyer au lot 2.
