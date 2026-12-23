# Comptes, lot 3 : inscription

> **Pour les agents :** SOUS-SKILL REQUIS : superpowers:executing-plans (ou subagent-driven-development), tâche par tâche. Les étapes utilisent des cases (`- [ ]`).

**Objectif :** un coureur crée son compte, le confirme par e-mail, se connecte avec son adresse, réinitialise son mot de passe et supprime son compte. Une page de confidentialité décrit les données. Un compte non actif n'a ni page ni API publique. `SIGNUP_OPEN` reste fermé par défaut.

**Architecture :** l'inscription ajoute seulement une ligne `pending` dans `accounts.json`, qui réserve le nom. La confirmation crée le dossier et ouvre l'espace (`spaces.activate`). Les jetons (confirmation, réinitialisation) sont rangés hachés dans la ligne du compte. Les e-mails partent par `fetch` vers l'API Brevo, sans attendre la réponse dans la requête. La suppression détache l'espace, ferme flux et simulation, ferme le store, puis efface dossier et ligne. Le nouveau domaine vit dans `server/features/account/`.

**Technique :** Node 22, Express 5, CommonJS, front vanilla sans bundler, `node:test`. Aucune nouvelle dépendance : scrypt et `timingSafeEqual` sont déjà dans `server/core/security.js`, `fetch` et `AbortSignal.timeout` sont natifs.

**Spec :** `docs/specs/SPEC-comptes.md` (Parcours, Règles des comptes, E-mails, Limites, lot 3, critères 8 et 9). Cadrage : zt-architect et zt-ux-designer, le 23/12/2026. Branche : `v2`.

## Contraintes globales

- Aucune nouvelle dépendance. Aucun script, style ni gestionnaire inline (CSP stricte). Aucun `innerHTML` avec des données. Couleurs par les tokens CSS. DA bleue inchangée.
- Mot de passe : 12 caractères minimum. Nom d'adresse : motif `SLUG` de `server/core/accounts.js`. E-mail normalisé (`trim`, minuscules) et unique.
- Confirmation : lien valable **24 h**. Réinitialisation : **1 h**. Compte `pending` effacé après 24 h, nom libéré.
- Jetons : `crypto.randomBytes(32).toString('base64url')`, stockés en `sha256` hex, usage unique, placés après `#` dans l'URL. La page demande un clic avant d'envoyer le jeton.
- Expiré, utilisé ou falsifié : **même réponse**, `400 { error: 'Lien invalide ou expiré.' }`.
- Inscription et mot de passe oublié : **même réponse** que l'adresse existe ou non.
- Inscription ouverte seulement si `SIGNUP_OPEN === '1'` **et** `BREVO_API_KEY`, `MAIL_FROM` et `PUBLIC_URL` présents. Liens des e-mails construits depuis `PUBLIC_URL` seul, jamais depuis l'en-tête `Host`.
- E-mail : délai maximal 8 s, texte brut en français, échec journalisé avec le statut HTTP, **sans l'adresse**.
- Limites : 5 inscriptions par heure et par IP, 100 par jour sur le site, 3 e-mails par heure et par adresse (au-delà, rien n'est envoyé, réponse inchangée).
- **Un SOS passe toujours**, même compte suspendu.
- Nouveau compte en lien privé (`defaultState()` le fait déjà : à vérifier par un test en tâche 6).
- Fin de chaque tâche : `npm run check` et `npm test` verts. Commit à la fin du lot, après revue `zt-reviewer` et `zt-security`, sur `v2`, avec l'accord de l'utilisateur.

## Décisions de ce plan

1. **Pas de fuite par le nom.** Une inscription réserve le nom 24 h dans tous les cas. Si l'e-mail appartient déjà à un compte actif, la ligne `pending` est créée **sans e-mail** (simple réservation, jamais confirmable) et le titulaire reçoit un message d'information. Si l'e-mail a déjà une ligne `pending`, celle-ci est remplacée (renvoi, correction du nom).
2. **Nom pris : on le dit** (`409`, champ `slug`). Le nom est public par `/c/<nom>` ; la vérification du nom passe avant celle de l'e-mail, donc la réponse ne dépend pas de l'adresse.
3. **Le jeton active le mot de passe de sa propre demande** : le haché est dans la ligne `pending` qui porte le jeton.
4. **Connexion par e-mail.** `/api/login` accepte `email`. Sans e-mail : le propriétaire, comme aujourd'hui (compatibilité, `OWNER_EMAIL` vide). E-mail inconnu : vérification sur un haché factice, même message « E-mail ou mot de passe incorrect. ». Compte `pending` : « confirme ton adresse » seulement si le mot de passe est juste.
5. **Ouverture connue du navigateur par marqueur serveur**, sans route d'API : `<!-- zt:signup -->` sur l'accueil, `data-open="false"` par défaut sur les pages de compte, remplacé par le serveur.
6. **Propriétaire avec `ADMIN_PASSWORD`** dans l'environnement : pas d'e-mail de réinitialisation, même réponse au navigateur.
7. **Suppression** : mot de passe, code 2FA si active, puis le dialogue `ZTA.confirm` existant. Pas de nom à retaper. Interdite au propriétaire (`403`).
8. **Mot de passe oublié** : limite de 5 demandes par heure et par IP (non écrite dans la spec, même valeur que l'inscription), en plus des 3 e-mails par adresse.
9. **Hachage asynchrone** à l'inscription et à la réinitialisation : `scryptSync` bloquerait le serveur pendant une course.

## À trancher par l'utilisateur avant la tâche 8

- **Nom réutilisé après suppression** : ce plan libère le nom (critère 9 : la page répond comme un nom inconnu). Un lien `/c/<nom>` déjà partagé mènerait alors vers le nouveau titulaire. Alternative : liste de noms interdits.
- **Confidentialité** : responsable du traitement et adresse de contact à fournir (tâche 5).

## Points de vigilance

1. Deux inscriptions simultanées sur le même nom ou le même e-mail : le hachage async passe entre la vérification et l'ajout. `Accounts.add` refait la vérification ; le conflit répond `409`, jamais `500` (tâche 6).
2. Écriture tardive après suppression : `Store.write` sur un dossier effacé échoue en `ENOENT` et se relance chaque seconde. `Store.close()` l'empêche ; le dossier n'est jamais recréé (tâches 1 et 8).
3. En-tête `Host` forgé sur `/api/account/forgot` : le lien reçu pointe toujours vers `PUBLIC_URL` (tâche 7).
4. Nom `pending` expiré redemandé par un autre : la purge passe au début de chaque inscription, le nom est libre aussitôt (tâche 6).
5. Compte suspendu : `/c/<nom>` 404, `c=<nom>` 404, ingest 401, **SOS 200** avec la clé SOS comme avec la clé GPS (tâche 3).

## Fichiers

| Fichier | Rôle | Tâche |
|---|---|---|
| `server/core/accounts.js` | `byEmail`, `remove`, `removeExpiredPending`, champ `tokens`, e-mail normalisé | 1 |
| `server/core/spaces.js` | `pending` non ouvert, `activate`, `detach`, `erase` | 1 |
| `server/core/store.js` | `Store.close()` | 1 |
| `server/core/security.js` | `hashPasswordAsync`, `counter` | 1 |
| `server/features/account/tokens.js` (nouveau) | jetons | 2 |
| `server/features/account/mail.js` (nouveau) | configuration et envoi Brevo | 2 |
| `server/features/account/emails.js` (nouveau) | textes des e-mails | 2 |
| `server/core/auth.js`, `server/features/share/page.routes.js`, `server/features/tracking/ingest.routes.js` | compte actif exigé | 3 |
| `server/features/auth/auth.routes.js`, `server/features/admin/admin-config.js`, `public/admin.html`, `public/admin/js/core.js` | connexion par e-mail | 4 |
| `public/confidentialite.html`, `public/account/account.css`, `public/account/account.js` (nouveaux), `public/home.html`, `public/index.html` | confidentialité, base des pages de compte, liens de pied | 5 |
| `server/features/account/account.routes.js`, `signup.js` (nouveaux), `public/inscription.html`, `public/confirmer.html` (nouveaux), `server/index.js` | inscription, confirmation | 6 |
| `server/features/account/password.js` (nouveau), `public/reinitialiser.html` (nouveau) | mot de passe oublié | 7 |
| `server/features/account/delete.js` (nouveau), `public/admin/js/settings.js` | suppression | 8 |
| `deploy/oracle/{zotracker.server.yml,env.example}`, `docs/DEPLOIEMENT.md`, `docs/specs/CAPABILITIES.md` | configuration | 9 |

**Ordre :** tâches 1, 2 et 3 en parallèle (fichiers disjoints). Puis 4 et 5 en parallèle. Puis 6, 7, 8 et 9 l'une après l'autre (elles partagent `account.routes.js` et `account.js`).

---

### Tâche 1 : socle des comptes

**Fichiers :** `server/core/{accounts,spaces,store,security}.js`. Tests : `test/core/{accounts,spaces,store,security}.test.js`.

**Interfaces produites :**
- `accounts.byEmail(email) → account | null` (e-mail normalisé). `accounts.add(fields)` accepte `tokens` et `email: null` ; refuse un e-mail déjà pris (`Error`, `code: 'EMAIL_TAKEN'`) ou un nom pris (`code: 'SLUG_TAKEN'`).
- `accounts.remove(id)`. `accounts.removeExpiredPending(now) → number` : efface les lignes `pending` dont `createdAt < now - 24 h`.
- Ligne de compte : `tokens: { confirm?: { hash, exp }, reset?: { hash, exp } }` (absent par défaut).
- `spaces.activate(id) → Space` : crée le dossier (`state.json` par `defaultState()`, clés GPS et SOS), passe la ligne en `active`, ouvre l'espace, `reindex()`. Dossier retiré si une étape échoue.
- `spaces.detach(id)` : retire l'espace de la table et réindexe. `async spaces.erase(space)` : `await space.store.close()`, efface `users/<id>/`, puis `accounts.remove(id)`.
- `store.close() → Promise` : annule le minuteur, rend `save()` et `write()` sans effet, attend l'écriture en cours.
- `hashPasswordAsync(password) → Promise<string>`, même format que `hashPassword`. `counter({ windowMs, max }).hit(key) → boolean` (faux au-delà de `max`), extrait de `rateLimit`, que `rateLimit` réutilise.

- [ ] **Étape 1 : tests qui échouent.**
  - `add({ email: ' Bob@X.fr ', ... })` puis `byEmail('bob@x.fr')` → la ligne. Second `add` avec `BOB@x.fr` → `EMAIL_TAKEN`. Deux `add` avec `email: null` → acceptés.
  - `removeExpiredPending(createdAt + 24 h + 1)` efface la ligne `pending`, garde les `active` ; le nom est de nouveau libre.
  - Un `Spaces` construit sur une liste contenant une ligne `pending` ne l'ouvre pas : `get(id)` → `null`, aucun dossier.
  - `activate(id)` → dossier présent, `status === 'active'`, `byTrackerKey(clé)` trouve l'espace.
  - `detach` puis `erase` → `get(id)` null, clés refusées, dossier absent, `accounts.byId(id)` null.
  - `store.close()` puis `save()`, attendre 1,5 s → aucun fichier recréé, aucun `console.error`.
  - `verifyPassword(p, await hashPasswordAsync(p))` → vrai. `counter({ windowMs: 1000, max: 3 })` : 3 `hit('a')` vrais, le 4e faux, `hit('b')` vrai.
- [ ] **Étape 2 : voir l'échec** : `node --test test/core/`.
- [ ] **Étape 3 : implémenter** selon les interfaces. `create()` reste pour les tests existants.
- [ ] **Étape 4 : `npm run check` et `npm test` verts.**

### Tâche 2 : jetons et e-mails

**Fichiers :** créer `server/features/account/{tokens,mail,emails}.js`. Tests : `test/account/{tokens,mail}.test.js` (nouveaux).

**Interfaces produites :**
- `newToken(ttlMs, now = Date.now()) → { token, record: { hash, exp } }`. `hashToken(token) → string` (sha256 hex). `tokenValid(record, token, now) → boolean` : faux si `record` absent, expiré ou empreinte différente (`safeEqual`).
- `mailConfig(env) → { apiKey, from, publicUrl } | null` : `null` si une des trois valeurs manque.
- `sendMail(config, { to, subject, text }, fetchImpl = fetch) → Promise<boolean>` : `POST https://api.brevo.com/v3/smtp/email`, `AbortSignal.timeout(8000)`, jamais de rejet.
- `emails.js` : `confirmEmail(link)`, `alreadyRegisteredEmail(loginUrl, resetUrl)`, `resetEmail(link) → { subject, text }`.

- [ ] **Étape 1 : tests qui échouent.**
  - `tokenValid(record, token, exp - 1)` vrai ; à `exp + 1` faux ; avec un autre jeton faux ; avec `record` `undefined` faux. Le jeton fait 43 caractères base64url ; `record` ne contient pas le jeton.
  - `mailConfig({})` → `null` ; avec les trois variables → objet.
  - `sendMail` avec un `fetch` simulé qui répond 201 → `true`, en-tête `api-key`, corps JSON avec `to[0].email`.
  - Réponse 500 → `false`, `console.error` appelé, **le message ne contient pas l'adresse**. `fetch` qui rejette (délai) → `false`, même règle.
- [ ] **Étape 2 : voir l'échec.**
- [ ] **Étape 3 : implémenter.** Textes courts, tutoiement comme le reste du site, liens seuls sur leur ligne.
- [ ] **Étape 4 : `npm run check` et `npm test` verts.**

### Tâche 3 : compte actif exigé (repoussé du lot 2)

**Fichiers :** `server/core/auth.js` (`publicSpace`), `server/features/share/page.routes.js` (`spaceFromSlug`), `server/features/tracking/ingest.routes.js`. Tests : `test/share/pages-routes.test.js`, `test/tracking/ingest-apps.test.js`, `test/sos/isolation-sos.test.js`.

**Interfaces produites :** une seule règle, `space.account.status === 'active'`, dans ces trois points d'entrée. `sos.routes.js` n'est **pas** modifié.

- [ ] **Étape 1 : tests qui échouent** (Bob passé en `suspended` par `accounts.update`).
  - `GET /c/bob` → 404, contenu de `introuvable.html`. `GET /c/bob/recap?r=…` → 404.
  - `GET /api/state?c=bob` → 404 `{ error: 'Introuvable' }`, même corps qu'un nom inconnu.
  - `POST /api/ingest` avec la clé GPS de Bob → 401, comme une clé inconnue.
  - `POST /api/sos` avec la clé SOS de Bob → 200, ntfy appelé pour les contacts de Bob. Même chose avec sa clé GPS.
  - Alice (active) inchangée.
- [ ] **Étape 2 : voir l'échec.**
- [ ] **Étape 3 : implémenter.**
- [ ] **Étape 4 : `npm run check` et `npm test` verts.**

### Tâche 4 : connexion par e-mail

**Fichiers :** `server/features/auth/auth.routes.js`, `server/features/admin/admin-config.js`, `public/admin.html`, `public/admin/js/core.js`. Tests : `test/auth/login-email.test.js` (nouveau), test existant de `adminConfig`, `test/pages/pages-static.test.js`.

**Interfaces :**
- Consomme : `accounts.byEmail` (tâche 1).
- Produit : `POST /api/login { email?, password, code? }`. `adminConfig(space).account` vaut `{ slug, role }`.

- [ ] **Étape 1 : tests qui échouent.**
  - Bob (`bob@x.fr`) se connecte avec son e-mail et son mot de passe → session de Bob ; `GET /api/admin/config` → `account: { slug: 'bob', role: 'runner' }`.
  - Sans `email` : connexion du propriétaire avec son mot de passe (comportement actuel).
  - E-mail inconnu et mauvais mot de passe : même statut et même corps `{ error: 'E-mail ou mot de passe incorrect.' }`.
  - Ligne `pending` avec le bon mot de passe → 403 `{ error: 'unconfirmed' }` ; avec un mauvais → le message générique.
  - Bob avec 2FA active : le code reste exigé. Le limiteur actuel s'applique toujours.
  - `admin.html` : champ `name="email"`, `type="email"`, `autocomplete="username"`, sans `required` ; lien « Mot de passe oublié ? » vers `/reinitialiser`. Le champ caché `username="admin"` disparaît.
- [ ] **Étape 2 : voir l'échec.**
- [ ] **Étape 3 : implémenter.** Haché factice calculé une fois au chargement du module. Message d'échec côté écran : « E-mail ou mot de passe incorrect. Si tu viens de t'inscrire, confirme d'abord ton adresse. » ; `unconfirmed` : « Confirme d'abord ton adresse : le lien est dans ta boîte mail. ».
- [ ] **Étape 4 : `npm run check` et `npm test` verts.**

### Tâche 5 : confidentialité et base des pages de compte

**Fichiers :** créer `public/confidentialite.html`, `public/account/account.css`, `public/account/account.js` ; modifier `public/home.html`, `public/index.html` (pied), `server/features/share/page.routes.js`. Tests : `test/share/pages-routes.test.js`, `test/pages/pages-static.test.js`.

**Interfaces produites :**
- `accountPage(file, { open }) → handler` dans `page.routes.js` : sert le fichier, remplace `data-open="false"` par `data-open="true"` si `open`, et `<!-- zt:retention -->` par `RETENTION_DAYS`. `Cache-Control: no-store`.
- `GET /confidentialite` → `confidentialite.html`.
- `public/account/account.js` (`window.ZTAcc`) : `ZTAcc.post(url, body) → Promise<{ status, data }>`, `ZTAcc.readToken() → string` (lit `location.hash`, l'efface par `history.replaceState`), `ZTAcc.fieldError(input, message)`, `ZTAcc.busy(button, on)` (`aria-disabled`, double envoi bloqué).
- `account.css` : formulaire, `.warning` existant pour les erreurs, blocs `[data-open=true] .closed` / `[data-open=false] form` masqués.

- [ ] **Étape 1 : tests qui échouent.**
  - `GET /confidentialite` → 200, contient la durée de rétention (`90` par défaut) et les sections : données conservées, durées, prestataires (Brevo, ntfy, hébergeur, tuiles, services push), cookie et stockage local, suppression et sauvegardes.
  - `home.html`, `index.html` : lien `href="/confidentialite"` dans le pied.
  - `confidentialite.html`, `account.css`, `account.js` passent `pages-static.test.js` (aucun inline, aucun `innerHTML`).
- [ ] **Étape 2 : voir l'échec.**
- [ ] **Étape 3 : implémenter.** Plan de la page selon zt-ux-designer. Durées de sauvegarde lues dans `deploy/backup.sh`. Responsable et contact : marqués `[à compléter]` tant que l'utilisateur ne les a pas fournis.
- [ ] **Étape 4 : `npm run check` et `npm test` verts.**

### Tâche 6 : inscription et confirmation

**Fichiers :** créer `server/features/account/{signup,account.routes}.js`, `public/inscription.html`, `public/confirmer.html` ; modifier `server/index.js` (montage, purge horaire), `page.routes.js` (marqueur `zt:signup`, routes `/inscription`, `/confirmer`), `public/home.html`. Tests : `test/account/signup.test.js` (nouveau), `test/share/pages-routes.test.js` (ligne 130 : le lien « Créer un compte » n'apparaît que si l'inscription est ouverte).

**Interfaces :**
- Consomme : tâches 1, 2, 5.
- Produit : `signupOpen(env) → boolean`. `POST /api/account/signup { email, password, slug, consent }` et `POST /api/account/confirm { token }`.

| Cas | Réponse |
|---|---|
| inscription fermée | 403 `{ error: 'closed' }` |
| champ invalide | 400 `{ error, field }` (`email`, `password`, `slug`, `consent`) |
| nom pris (actif ou réservé) | 409 `{ error: 'Ce nom est déjà pris.', field: 'slug' }` |
| accepté (e-mail nouveau, en attente ou déjà inscrit) | 202 `{ ok: true }` |
| limite IP ou site | 429, message de `rateLimit` |
| confirmation valide | 200 `{ ok: true, slug }` |
| jeton expiré, utilisé, falsifié, absent | 400 `{ error: 'Lien invalide ou expiré.' }` |

- [ ] **Étape 1 : tests qui échouent** (`mail.sendMail` remplacé par un espion).
  - Fermée sans `SIGNUP_OPEN`, puis fermée avec `SIGNUP_OPEN=1` mais sans `BREVO_API_KEY` → 403.
  - E-mail nouveau → 202, ligne `pending` avec `passwordHash` et `tokens.confirm`, un e-mail dont le lien vaut `${PUBLIC_URL}/confirmer#<jeton>`, aucun dossier créé.
  - E-mail d'un compte actif, nom libre → 202, corps identique ; ligne `pending` avec `email: null` ; le titulaire reçoit `alreadyRegisteredEmail`.
  - Même e-mail `pending` réinscrit avec un autre nom → l'ancien nom est libre, l'ancien jeton refusé.
  - Nom pris → 409 avant toute vérification de l'e-mail. Nom `pending` expiré → accepté (purge au début de la requête).
  - Deux inscriptions simultanées sur le même nom → un 202, un 409.
  - 4e e-mail en une heure pour la même adresse → 202, aucun envoi.
  - 6e inscription de la même IP en une heure → 429.
  - Confirmation : 200, compte `active`, dossier créé, `privacy.mode === 'link'`, `/c/<nom>` → 200 ; le même jeton une seconde fois → 400 ; jeton après 24 h → 400 ; jeton inventé → 400 ; mêmes corps.
  - Connexion avec le mot de passe de l'inscription → session.
  - `GET /` : lien « Créer un compte » vers `/inscription` seulement si ouvert. `GET /inscription` → `data-open="true"` seulement si ouvert.
- [ ] **Étape 2 : voir l'échec.**
- [ ] **Étape 3 : implémenter.**
  - `signup.js` : validation, purge, hachage async, puis `accounts.add` ; l'erreur `SLUG_TAKEN` devient 409, `EMAIL_TAKEN` (course entre deux requêtes) devient 202 sans envoi. Envoi sans `await`.
  - `index.js` : `setInterval(() => accounts.removeExpiredPending(Date.now()), 3_600_000).unref()` dans `start()`, arrêté dans `shutdown()`.
  - Pages selon zt-ux-designer : champs, microcopie, aperçu `…/c/<nom>`, écran « Vérifie ta boîte mail » avec « Renvoyer le message » et « Corriger l'adresse », formulaires `method="post"`. `confirmer.html` : bouton « Activer mon compte », jeton envoyé seulement au clic.
- [ ] **Étape 4 : `npm run check` et `npm test` verts.**

### Tâche 7 : mot de passe oublié

**Fichiers :** créer `server/features/account/password.js`, `public/reinitialiser.html` ; modifier `account.routes.js`, `page.routes.js` (route `/reinitialiser`). Tests : `test/account/password.test.js` (nouveau).

**Interfaces :**
- Produit : `POST /api/account/forgot { email }` → 202 `{ ok: true }` toujours, 503 `{ error: 'unavailable' }` si `mailConfig` est `null` (indépendant de `SIGNUP_OPEN`), 429 au-delà de 5 par heure et par IP. `POST /api/account/reset { token, password }` → 200 `{ ok: true }`, 400 `{ error: 'Lien invalide ou expiré.' }`, 400 `{ error, field: 'password' }`.

- [ ] **Étape 1 : tests qui échouent.**
  - E-mail de Bob → 202, `tokens.reset` posé, lien `${PUBLIC_URL}/reinitialiser#<jeton>`, **même avec un en-tête `Host: evil.example`**. E-mail inconnu → 202, corps identique, aucun envoi.
  - Ligne `pending` ou propriétaire avec `ADMIN_PASSWORD` dans l'environnement → 202, aucun envoi.
  - Reset valide → 200 ; l'ancienne session de Bob reçoit 401 ; connexion avec le nouveau mot de passe → 2FA toujours exigée si active ; le même jeton → 400 ; jeton à `exp + 1` → 400.
  - Mot de passe de 11 caractères → 400 `field: 'password'`, jeton non consommé.
- [ ] **Étape 2 : voir l'échec.**
- [ ] **Étape 3 : implémenter.** Le reset passe par `space.secrets.update({ passwordHash, sessionVersion: +1 })` et efface `tokens.reset`. `reinitialiser.html` : sans jeton, formulaire de demande ; avec jeton, « Nouveau mot de passe » et « Confirme-le », rappel « Toutes tes sessions seront fermées. La double authentification restera demandée. ».
- [ ] **Étape 4 : `npm run check` et `npm test` verts.**

### Tâche 8 : suppression du compte

**Fichiers :** créer `server/features/account/delete.js` ; modifier `account.routes.js`, `public/admin.html` (carte « Supprimer mon compte »), `public/admin/js/settings.js`. Tests : `test/account/delete.test.js` (nouveau).

**Interfaces :**
- Consomme : `spaces.detach`, `spaces.erase` (tâche 1), `checkSecondFactor`, `closeStreams`, `stopSim`.
- Produit : `async deleteAccount(spaces, space)` : `detach`, fermeture des trois flux, arrêt de la simulation, puis `await spaces.erase(space)`. `POST /api/admin/account/delete { password, code? }` derrière `requireAdmin` → 200 `{ ok: true }` et cookie effacé ; 401 mot de passe ou code faux ; 403 pour le propriétaire.

- [ ] **Étape 1 : tests qui échouent.**
  - Bob avec un flux public ouvert et une simulation en cours : suppression → 200 ; le flux se ferme ; dossier absent, **toujours absent après `save()` et 2 s d'attente** ; ligne absente.
  - Ensuite : clé GPS de Bob → 401, clé SOS → refusée, `/c/bob` → 404 comme un nom inconnu, ancienne session → 401.
  - Mauvais mot de passe → 401, rien d'effacé. 2FA active sans code → 401.
  - Propriétaire → 403. Sans `Origin` du site → 403 (`requireAdmin`).
  - Alice intacte (données, flux, clés).
- [ ] **Étape 2 : voir l'échec.**
- [ ] **Étape 3 : implémenter.** Carte affichée seulement si `account.role === 'runner'`, texte de zt-ux-designer (ce qui est effacé, sauvegardes chiffrées), puis `ZTA.confirm` « Supprimer le compte <nom> ? ». Après succès, écran de connexion avec « Ton compte est supprimé. ».
- [ ] **Étape 4 : `npm run check` et `npm test` verts.**

### Tâche 9 : configuration et documentation

**Fichiers :** `deploy/oracle/zotracker.server.yml`, `deploy/oracle/env.example`, `docs/DEPLOIEMENT.md`, `docs/specs/CAPABILITIES.md`, `docs/specs/SPEC-comptes.md` (lien vers ce plan).

- [ ] **Étape 1 :** `SIGNUP_OPEN` absent du yml (fermé). `BREVO_API_KEY`, `MAIL_FROM` dans `env.example`, jamais dans le yml. `OWNER_EMAIL` rappelé pour la connexion par e-mail.
- [ ] **Étape 2 :** dans `DEPLOIEMENT.md`, rappeler qu'une restauration ou `--disable-2fa` serveur lancé réécrit `accounts.json` (inscriptions en cours perdues).
- [ ] **Étape 3 :** `CAPABILITIES.md` : routes `/api/account/*`, `/api/admin/account/delete`, `/api/login` avec `email`.
- [ ] **Étape 4 :** `npm run check` et `npm test` verts.

## Fin du lot

1. `zt-test-frontend` dans un vrai navigateur, serveur local (`DATA_DIR=$(mktemp -d)`, `SIGNUP_OPEN=1`, faux `BREVO_API_KEY`, `sendMail` journalisant le lien en local seulement) :
   - inscription, renvoi, confirmation, connexion par e-mail, mot de passe oublié, suppression ;
   - inscription fermée : accueil sans lien, `/inscription` affiche le bloc fermé ;
   - clair et sombre, 360 px, zoom 200 %, clavier seul, VoiceOver (erreurs, succès, focus) ;
   - gestionnaire de mots de passe : enregistrement à l'inscription, mise à jour après réinitialisation ;
   - console sans erreur CSP.
2. Revue `zt-reviewer` et `zt-security` (3 tours au maximum). Chaque constat est corrigé avec un test qui échoue d'abord, ou contesté avec une preuve.
3. Commit sur `v2` après accord de l'utilisateur (fichiers un par un, messages `Serveur : …` et `Interface : …`), push de `v2`. Jamais sur `main`.

## Hors lot

- Écran du propriétaire (lister, suspendre, supprimer), limites par compte hors inscription, déchargement de la mémoire, essai de charge : lot 4.
- Vérification Brevo (DKIM, quota), quotas ntfy.sh, conditions OSM : avant l'ouverture (lot 4).
- Relecture du texte de confidentialité et des e-mails par le propriétaire : avant l'ouverture.
- Ajout de `features/account` et `test/account` à la section Structure de `CLAUDE.md` : avec l'accord de l'utilisateur.
