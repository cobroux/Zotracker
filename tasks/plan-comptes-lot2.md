# Comptes, lot 2 : une adresse par coureur

> **Pour les agents :** SOUS-SKILL REQUIS : superpowers:executing-plans (ou subagent-driven-development), tâche par tâche. Les étapes utilisent des cases (`- [ ]`).

**Objectif :** chaque coureur a sa page `/c/<nom>` (suivi, récap, notifications), `/` devient l'accueil, et les anciens liens mènent à la page du propriétaire sans rien casser.

**Architecture :** le serveur sert `index.html` et `recap.html` sous `/c/:slug` avec l'aperçu et le manifeste du coureur. Le navigateur lit le nom dans l'adresse (petit module pur `runner-ref.js`, testé sous Node) et l'ajoute en `c=` à chaque appel d'API. Les API ne changent pas : elles acceptent déjà `c` depuis le lot 1.

**Technique :** Node 22, Express 5, CommonJS, front vanilla sans bundler, `node:test`.

**Spec :** `docs/specs/SPEC-comptes.md` (sections Parcours, Navigateur, lot 2). Branche : `v2`.

## Contraintes globales

- Aucune nouvelle dépendance. Aucun script, style ni gestionnaire inline (CSP stricte). Aucun `innerHTML` avec des données. Couleurs par les tokens CSS. DA bleue inchangée.
- Aucun bouton ni route d'inscription dans ce lot (lot 3).
- `/api/ingest`, `/sos`, `/api/sos*` et les clés existantes ne changent pas : aucun téléphone à reconfigurer.
- Anciens liens : `/?k=<clé>` et `/recap?r=<id>` redirigent vers la page du propriétaire, **clé et paramètres conservés**. `/` sans clé devient l'accueil.
- Nom d'adresse : motif `SLUG` de `server/core/accounts.js` (3 à 30 caractères, `a-z`, `0-9`, tiret).
- Toute valeur insérée dans le HTML côté serveur passe par `escapeHtml` (`server/features/share/share-meta.js`).
- Fin de chaque tâche : `npm run check` et `npm test` verts. Commit à la fin du lot, après revue `zt-reviewer` et `zt-security`, sur `v2`.

## Décisions de ce plan

1. **API sans `c`** : elle répond toujours pour le propriétaire. Une page ouverte avant le déploiement (le jour d'une course) continue de fonctionner. Ce n'est pas une fuite : `requireViewer` s'applique de la même façon.
2. **Clé mémorisée** : rangée sous `zt-view-key:<nom>`. L'ancienne clé `zt-view-key` sert de repli en lecture, puis est recopiée sous le nouveau nom au premier succès.
3. **Notifications** : l'état « abonné » est rangé sous `zt-push:<nom>`. Se désabonner d'un coureur retire seulement l'endpoint de sa liste : l'abonnement du navigateur reste. Les abonnés d'avant le lot 2 voient « S'abonner » une fois ; cliquer réinscrit le même endpoint, puisque `PushStore.subscribe` dédoublonne.
4. **Majuscules** : `/c/Enzo` redirige en 301 vers `/c/enzo`. Un nom invalide ou inconnu renvoie la page « Coureur introuvable » avec un statut 404.
5. **Manifeste par coureur** : `/c/<nom>/manifest.webmanifest`, avec `start_url` égal à `/c/<nom>`. L'appli installée depuis une page coureur rouvre cette page, pas l'accueil.

## Points de vigilance

1. `/c/__proto__`, `/c/../admin`, `/c/a%2Fb`, `/c/<31 caractères>` : 404, jamais 500 ni la page du propriétaire (tâche 1).
2. `/?k=<clé>&utm=x` : la redirection garde **tous** les paramètres. `/?utm=x` sans `k` affiche l'accueil (tâche 1).
3. Mode lien privé : `/c/<nom>` sans clé affiche l'écran « suivi privé » du coureur, pas celui d'un autre. Avec la clé d'Alice sur `/c/bob` : refusé (tâche 3).
4. Notification de Bob : le clic ouvre `/c/bob`, et le `tag` d'une alerte de Bob ne remplace pas celle d'Alice sur le même téléphone (tâche 5).
5. Nom du coureur contenant `<script>` ou des guillemets dans l'aperçu et sur l'accueil : échappé (tâche 1).

## Fichiers

| Fichier | Rôle |
|---|---|
| `server/features/share/page.routes.js` | `/`, `/c/:slug`, `/c/:slug/recap`, manifeste, redirections |
| `server/features/share/share-meta.js` | `og:url` vers la page du coureur |
| `public/home.html` (nouveau), `public/home/home.css` (nouveau) | accueil |
| `public/introuvable.html` (nouveau) | page 404 d'un coureur |
| `public/tracking/js/runner-ref.js` (nouveau) | nom tiré de l'adresse, URL d'API, noms de stockage (pur) |
| `public/tracking/js/{stream,status,cheer,push}.js`, `public/index.html` | appels avec `c`, lien du récap, abonnement par coureur |
| `public/recap/js/{core,list}.js`, `public/recap.html` | récap sous `/c/<nom>/recap` |
| `server/features/admin/admin-config.js`, `public/admin/js/settings.js`, `public/admin.html` | liens de l'admin vers `/c/<nom>` |
| `server/features/alerts/notify.js` | `url` et `tag` des notifications par coureur |

---

### Tâche 1 : pages servies par coureur, accueil et redirections

**Fichiers :**
- Modifier : `server/features/share/page.routes.js`, `server/features/share/share-meta.js`, `server/index.js` (montage, si besoin)
- Créer : `public/home.html`, `public/home/home.css`, `public/introuvable.html`
- Tests : `test/share/pages-routes.test.js` (nouveau, serveur à deux comptes via `test/helpers/two-accounts.js`), `test/share/share-meta.test.js`, `test/pages/pages-static.test.js` (ajouter `home.html` et `introuvable.html` à `PAGES`)

**Interfaces :**
- Produit : `shareMetaTags({ origin, slug, privacy, runner, race })` et `recapMetaTags({ origin, slug, ... })`, avec `og:url` égal à `${origin}/c/${slug}` ou `${origin}/c/${slug}/recap`.
- Produit : dans le HTML servi sous `/c/:slug`, la balise `<link rel="manifest">` pointe vers `/c/<nom>/manifest.webmanifest`.
- Produit : l'accueil contient un lien `id="ownerLink"` vers `/c/<nom du propriétaire>`, et un lien « Se connecter » vers `/admin`.

- [ ] **Étape 1 : écrire les tests qui échouent** (`test/share/pages-routes.test.js`)
  - `GET /c/alice` → 200, HTML de `index.html`, `og:url` se termine par `/c/alice`, manifeste `/c/alice/manifest.webmanifest`, `Cache-Control: no-store`.
  - `GET /c/bob` → l'aperçu reprend le nom de Bob, pas celui d'Alice.
  - `GET /c/Alice` → 301, `Location: /c/alice`, paramètres conservés.
  - `GET /c/inconnu`, `/c/__proto__`, `/c/ab`, `/c/a%2Fb`, `/c/` suivi de 31 `a` → 404, `text/html`, contenu de `introuvable.html`.
  - `GET /c/alice/recap?r=<id terminé>` → 200, aperçu du récap d'Alice ; `og:url` se termine par `/c/alice/recap`.
  - `GET /c/alice/manifest.webmanifest` → JSON, `start_url` égal à `/c/alice`, mêmes icônes et couleurs que `public/manifest.webmanifest`.
  - `GET /?k=abc&x=1` → 302, `Location: /c/<propriétaire>?k=abc&x=1`. Même chose pour `GET /index.html?k=abc`.
  - `GET /recap?r=r1&k=abc` → 302, `Location: /c/<propriétaire>/recap?r=r1&k=abc`. `GET /recap` → 302 vers `/c/<propriétaire>/recap`.
  - `GET /` et `GET /?utm=x` → 200, accueil : `ownerLink` a `href="/c/<propriétaire>"`. Aucun lien ni texte « Créer un compte ».
  - Nom du propriétaire `Zo "<b>"` → échappé dans l'accueil et dans l'aperçu (`&lt;b&gt;`, `&quot;`).
- [ ] **Étape 2 : lancer et voir l'échec** : `node --test test/share/pages-routes.test.js`. Attendu : échecs sur `/c/alice` (404 du static) et sur les redirections.
- [ ] **Étape 3 : implémenter.**
  - Dans `page.routes.js`, supprimer la constante `owner`. Une fonction `spaceFromSlug(slug)` renvoie `spaces.bySlug(slug)` si `SLUG.test(slug)`, sinon `null`.
  - Les routeurs reçoivent `(spaces, file, publicUrl)` pour les tests. Les routes passent avant `express.static`, comme aujourd'hui.
  - L'accueil est lu par `cachedReader`. Le lien du propriétaire est inséré par remplacement d'un marqueur `<!-- zt:owner -->`, avec la valeur échappée. Le contenu de l'accueil (présentation, deux liens) se règle avec `zt-ux-designer` avant l'écriture du CSS.
  - Le manifeste repart de `public/manifest.webmanifest` lu une fois, avec `start_url` et `id` remplacés.
- [ ] **Étape 4 : lancer** `node --test test/share/` puis `npm run check` et `npm test`. Attendu : tout passe.

### Tâche 2 : liens de l'admin vers `/c/<nom>`

**Fichiers :** `server/features/admin/admin-config.js`, `public/admin/js/settings.js`, `public/admin.html`. Tests : test existant de `adminConfig` (le retrouver avec `grep -rln adminConfig test`), `test/pages/pages-static.test.js`.

**Interfaces :**
- Produit : `adminConfig(space).account` vaut `{ slug }`, et rien d'autre (ni e-mail ni id).

- [ ] **Étape 1 : tests qui échouent.**
  - `GET /api/admin/config` avec la session de Bob → `account` vaut `{ slug: 'bob' }`.
  - Avec celle d'Alice → `{ slug: 'alice' }`.
  - `admin.html` ne contient plus `href="/"` sur les liens « Voir la page publique » : ils portent `class="js-public-link"`.
- [ ] **Étape 2 : voir l'échec.**
- [ ] **Étape 3 : implémenter.**
  - Dans `settings.js`, `publicLink` vaut `${location.origin}/c/${slug}` et `privateLink` vaut `${location.origin}/c/${slug}?k=…`.
  - Les liens `.js-public-link` reçoivent `href` égal à `/c/${slug}`, avec `?k=` en mode lien privé.
- [ ] **Étape 4 : `npm run check` et `npm test` verts.**

### Tâche 3 : page de suivi, appels avec `c` et clé par coureur

**Fichiers :**
- Créer : `public/tracking/js/runner-ref.js` (UMD comme `myspot-core.js`, `window.ZTRef`)
- Modifier : `public/index.html` (script chargé avant `core.js`), `public/tracking/js/stream.js`, `status.js`, `cheer.js`
- Tests : `test/tracking/runner-ref.test.js` (nouveau)

**Interfaces :**
- Produit : `slugFromPath(pathname) → string | ''`. Lit `/c/<nom>` ou `/c/<nom>/recap`, et renvoie `''` hors de ce motif ou si le nom ne respecte pas le motif `SLUG`.
- Produit : `apiUrl(url, { slug, key }) → string`. Ajoute `c=<nom>` puis `k=<clé>`, encodés, en respectant un `?` déjà présent ; chaque paramètre est omis s'il est vide.
- Produit : `withKey(url, key) → string` : ajoute seulement `k`, pour les liens de page (`/c/<nom>/recap?r=…`), où `c` est déjà dans le chemin.
- Produit : `viewKeyName(slug) → 'zt-view-key:' + slug` et `pushFlagName(slug) → 'zt-push:' + slug`.
- Produit côté page : `P.slug`, `P.api(url)`. `P.api` remplace `P.withKey` partout, et `P.withKey` disparaît.

- [ ] **Étape 1 : tests qui échouent** (`runner-ref.test.js`).
  - `slugFromPath('/c/alice')` → `'alice'`, `slugFromPath('/c/alice/recap')` → `'alice'`.
  - `slugFromPath('/')`, `'/c/'`, `'/c/A'`, `'/c/../x'` → `''`.
  - `apiUrl('/api/state', { slug: 'bob', key: 'k 1' })` → `'/api/state?c=bob&k=k%201'`.
  - `apiUrl('/api/recap?x=1', { slug: 'bob', key: '' })` → `'/api/recap?x=1&c=bob'`.
  - `apiUrl('/api/state', { slug: '', key: '' })` → `'/api/state'`.
  - `withKey('/c/bob/recap?r=1', 'x')` → `'/c/bob/recap?r=1&k=x'` ; `withKey('/c/bob', '')` → `'/c/bob'`.
- [ ] **Étape 2 : voir l'échec.**
- [ ] **Étape 3 : implémenter.**
  - `stream.js` : `P.slug = ZTRef.slugFromPath(location.pathname)`.
  - `P.viewKey` vaut, dans l'ordre : la clé de l'adresse, puis `storage[viewKeyName]`, puis l'ancienne `zt-view-key`. Au premier `/api/state` réussi, la clé est recopiée sous `viewKeyName`.
  - Les appels `/api/state`, `/api/stream` et `/api/push/key` passent par `P.api`.
  - `cheer.js` : le corps contient `c: P.slug`.
  - `status.js` : le lien du récap vaut `ZTRef.withKey('/c/' + P.slug + '/recap?r=…', P.viewKey)`.
- [ ] **Étape 4 : `npm run check` et `npm test` verts.** Vérification réelle dans le navigateur en fin de lot.

### Tâche 4 : récap sous `/c/<nom>/recap`

**Fichiers :** `public/recap.html` (charger `runner-ref.js`), `public/recap/js/core.js`, `public/recap/js/list.js`. Test : `test/tracking/runner-ref.test.js` (cas `/c/alice/recap` déjà couvert) et, s'il existe un test statique du récap, y ajouter le chargement du script.

- [ ] **Étape 1 : test qui échoue.** `recap.html` charge `/tracking/js/runner-ref.js` avant `/recap/js/core.js` (test statique dans `pages-static.test.js`).
- [ ] **Étape 2 : voir l'échec.**
- [ ] **Étape 3 : implémenter.**
  - `R.slug = ZTRef.slugFromPath(location.pathname)`. `R.query()` ajoute `c` et `k`.
  - `backLink` vaut `ZTRef.withKey('/c/<nom>', R.key)`.
  - `list.js` : les liens de la liste valent `ZTRef.withKey('/c/<nom>/recap?r=…', R.key)`.
- [ ] **Étape 4 : `npm run check` et `npm test` verts.**

### Tâche 5 : notifications par coureur

**Fichiers :** `server/features/alerts/notify.js`, `public/tracking/js/push.js`. Tests : `test/sos/isolation-sos.test.js` (ou le test d'alertes existant qui espionne `space.push.send`).

**Interfaces :**
- Consomme : `pushFlagName(slug)` (tâche 3), `P.slug`, `P.api`.
- Produit : `sendPush(space, payload)` envoie par défaut `url: '/c/' + space.account.slug`, et le `tag` d'une alerte vaut `${space.account.slug}-${a.id}`.

- [ ] **Étape 1 : tests qui échouent.**
  - Une alerte de Bob est reçue par `b.push.send` avec `url === '/c/bob'` et un `tag` qui commence par `bob-`.
  - Une alerte d'Alice a un `tag` qui commence par `alice-` : deux alertes de même id chez Alice et Bob ont des `tag` différents.
- [ ] **Étape 2 : voir l'échec.**
- [ ] **Étape 3 : implémenter.**
  - `notify.js` comme indiqué dans « Produit ». Le `topic` Web Push est déjà assaini dans `push.js` côté serveur.
  - `push.js` (front) : l'abonné à ce coureur est repéré par la présence d'une subscription et par `storage[pushFlagName(P.slug)] === '1'`.
  - Activer : réutiliser `getSubscription()` s'il existe, sinon `subscribe()`. Puis `POST /api/push/subscribe` avec `{ c, k, subscription }` et poser le drapeau.
  - Désactiver : `POST /api/push/unsubscribe` avec `{ c, k, endpoint }`, puis retirer le drapeau, **sans** `existing.unsubscribe()`.
- [ ] **Étape 4 : `npm run check` et `npm test` verts.**

## Fin du lot

1. `zt-test-frontend` dans un vrai navigateur, serveur local à deux comptes (`DATA_DIR=$(mktemp -d)`) :
   - accueil, `/c/alice`, `/c/bob`, lien privé avec et sans clé ;
   - ancien lien `/?k=` ;
   - récap et liste des récaps ;
   - encouragement envoyé depuis `/c/bob`, reçu chez Bob seulement ;
   - abonnement à Alice puis à Bob, et désabonnement de Bob : Alice reste abonnée ;
   - console sans erreur CSP ;
   - thèmes clair et sombre sur l'accueil.
2. Revue `zt-reviewer` et `zt-security` (3 tours au maximum). Chaque constat est corrigé avec un test qui échoue d'abord, ou contesté avec une preuve.
3. Commit sur `v2` (fichiers un par un, message `Interface : …`), puis push de `v2` (aucun déploiement : seul `main` déploie).

## Hors lot

- Inscription, confirmation, mot de passe oublié, suppression, confidentialité : lot 3.
- Compte suspendu ou en attente qui garde une page publique, limites par compte : lot 4.
- Passage de `PUBLIC_URL` à `zotracker.zoworks.fr` : préalable séparé (Caddy et VM).
