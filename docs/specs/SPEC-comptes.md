# Spec : module `comptes` (plusieurs coureurs, inscription libre)

Statut : validée par Enzo le 21/12/2026. Branche : `feat/comptes`. Établie le 21/12/2026 sur `c08b3a3`.

Les choix marqués **[choix]** n'ont pas été discutés : ce sont des propositions à relire en priorité.

## Objectif

N'importe quel coureur crée son compte et gère son propre suivi. Ses proches ouvrent son lien et suivent la course **sans se connecter**, sans rien pouvoir modifier.

**Échec même si tout marche** : la position, la clé ou le SOS d'un coureur visible par un autre compte ; un SOS qui ne part plus ; les courses actuelles perdues à la migration.

**Hors périmètre** : annuaire de coureurs, clubs, paiement, plusieurs coureurs sur une carte, connexion Google.

## Approches étudiées

| Approche | Pour | Contre |
|---|---|---|
| **1. Un dossier par compte (retenue)** | isolation forte, stockage actuel réutilisé, suppression simple | une vingtaine de fichiers à adapter, inactifs à décharger de la mémoire |
| 2. Propriétaire sur chaque course, fichier unique | peu de changements au départ | un filtre oublié expose une position ; tout est réécrit à chaque point GPS |
| 3. SQLite | solide avec des milliers de comptes | réécriture du stockage, en plus de la séparation des comptes |

## Parcours

| Adresse | Contenu | Accès |
|---|---|---|
| `/` | présentation, « Créer un compte », « Se connecter », lien vers `/c/enzo` | tous |
| `/c/<nom>` | page de suivi du coureur | tous, ou clé `?k=` en lien privé |
| `/c/<nom>/recap?r=<id>` | récap | selon `recapMode`, comme aujourd'hui |
| `/admin` | espace du coureur connecté | session |
| `/sos?key=` | écran SOS, coureur retrouvé par sa clé | clé SOS |
| `/confirmer`, `/reinitialiser` | liens reçus par e-mail | jeton |
| `/confidentialite` | données conservées, durée, sous-traitants, suppression | tous |

Les supporters gardent les encouragements et les notifications sans compte. Il y a une seule course en ligne par coureur.

**Anciens liens** : `/?k=<clé>` et `/recap?r=<id>` redirigent vers la page du propriétaire, clé conservée. `/` sans clé devient l'accueil. Les adresses `/api/ingest` et `/sos` et les clés existantes ne changent pas : aucun téléphone à reconfigurer.

## Règles des comptes

- **Inscription** : e-mail, mot de passe (12 caractères minimum), nom d'adresse. Nom : 3 à 30 caractères, `a-z`, `0-9` et tiret, unique, non modifiable en v1 **[choix]**.
- **Confirmation** : lien valable 24 h. Avant le clic, rien n'est actif. Un compte non confirmé est effacé après 24 h et son nom libéré **[choix]**.
- **Mot de passe oublié** : lien valable 1 h. Le changement déconnecte toutes les sessions. La double authentification reste exigée ensuite.
- **Pas de fuite d'e-mail** : inscription et mot de passe oublié répondent pareil que l'adresse existe ou non. Si elle existe déjà, son titulaire reçoit un message qui l'en informe.
- **Jetons** : aléatoires, à usage unique, stockés hachés, placés après `#` dans l'URL (absents des journaux). La page demande un clic : les antivirus qui ouvrent les liens ne consomment pas le jeton.
- **Lien privé par défaut** pour tout nouveau compte. Le mode du compte existant ne change pas.
- **Suppression** : mot de passe exigé (et code si la double authentification est active). Elle ferme les flux ouverts, arrête la simulation, annule l'écriture en attente, puis efface le dossier et la ligne du compte. Les sauvegardes chiffrées gardent les données jusqu'à leur expiration : la page de confidentialité le dit.
- **Propriétaire du site** : seul rôle particulier. Il liste, suspend et supprime les comptes, sans accès aux positions depuis l'interface. Son compte ne peut être ni suspendu ni supprimé.
- **Suspension** : connexion, page publique et réception GPS coupées. **Un SOS passe toujours** **[choix]**.

## Architecture

### Stockage

```
data/accounts.json             liste des comptes
data/secrets.json              secrets du site : tokenSecret, vapid
data/users/<id>/state.json     profil, courses, réglages, abonnés
data/users/<id>/secrets.json   clés GPS et SOS
```

Un compte : `id`, `email`, `slug`, `role` (`owner` ou `runner`), `status` (`pending`, `active`, `suspended`), `passwordHash`, `sessionVersion`, `totp`, `createdAt`, jetons en cours. `<id>` est un UUID généré par le serveur, jamais une valeur reçue.

Restent communs au site : clés VAPID (l'abonnement d'un navigateur y est lié) et fond de carte, réglable par le propriétaire seul **[choix]**, car il détermine aussi les en-têtes CSP.

### Espace du coureur

Un « espace » regroupe ce qui est global aujourd'hui : `store`, `state`, `secrets`, `push`, flux ouverts (public, admin, SOS), simulation et activation 2FA en cours. Il est **passé explicitement** aux fonctions. `core/context.js` n'exporte plus `state` ni `activeRace` : un usage oublié provoque une erreur, pas une fuite.

| Requête | Espace choisi par |
|---|---|
| `/api/admin/*` | l'identifiant de compte signé dans la session |
| API publiques (`state`, `stream`, `cheers`, `push`, `recap`) | paramètre `c=<nom>` |
| `/api/ingest` | clé GPS |
| `/api/sos`, `/api/sos/cheers` | clé SOS (ou clé GPS pour déclencher, comme aujourd'hui) |

- Le paramètre `c` conserve les chemins d'API : les exclusions de compression de Caddy pour `/api/stream` restent valables.
- **`isAdmin(req)` devient « connecté au compte de cette page »**. Sans cela, tout inscrit verrait la trace non masquée des autres et passerait outre leur lien privé.
- L'index clé → compte est reconstruit en mémoire au démarrage et mis à jour à chaque rotation.
- Alertes (20 s), relance des SOS et rétention passent par tous les comptes concernés, y compris non chargés pour la rétention. Une erreur sur un compte est journalisée et n'arrête pas les autres.

### Mémoire

Un espace est chargé à la demande et déchargé après 30 min sans activité, une fois ses données écrites **[choix]**. Il reste chargé tant qu'il a une course en cours, une simulation, un flux ouvert ou un SOS actif. Au démarrage, les espaces ayant une course en cours ou un SOS actif sont rechargés.

### Navigateur

- La page lit son nom dans l'adresse et l'ajoute à tous ses appels. La clé privée mémorisée devient propre à chaque coureur.
- **Notifications** : un navigateur n'a qu'un abonnement pour tout le site. L'état « abonné » est donc mémorisé par coureur, et se désabonner de l'un n'annule pas l'abonnement du navigateur. Le `tag` inclut le compte et le clic ouvre `/c/<nom>`.

### E-mails

Appel HTTPS direct à l'API Brevo avec `fetch`, sans dépendance. Variables : `BREVO_API_KEY`, `MAIL_FROM`. Délai maximal de 8 s. Un échec est journalisé sans l'adresse, et la page propose de renvoyer le message.

## Migration du compte actuel

Au premier démarrage, si `accounts.json` n'existe pas :

1. Copier `state.json` et les clés dans `data/users/<id>/`.
2. Écrire `accounts.json` **en dernier** : une coupure avant cette étape fait simplement recommencer.
3. **Laisser les anciens fichiers en place.** `deploy.sh` revient seul à l'ancienne version si le démarrage échoue ; sans `state.json`, elle repartirait de zéro.

Le nom d'adresse vient de `OWNER_SLUG` (`enzo`) et l'e-mail de `OWNER_EMAIL`. Mot de passe, 2FA, clés et abonnés sont conservés. `ADMIN_PASSWORD`, `TRACKER_KEY` et `--disable-2fa` ne concernent plus que le propriétaire. Il faudra se reconnecter une fois.

Limites : après un retour arrière, les données reçues depuis la migration ne sont pas dans l'ancien fichier. Les anciens fichiers contiennent des positions : ils sont à supprimer à la main une fois la migration vérifiée, étape incluse dans la procédure de livraison du lot 1.

**Sauvegardes** : `backup.sh` prend déjà les sous-dossiers. `restore.sh` (`rm -f data/*`, `chmod 600 data/*`) et `restore-test.sh` (`state.json` à la racine) ne gèrent que des fichiers à plat. Ils sont corrigés dans le lot 1, et restaurent aussi une archive d'avant migration.

## Limites contre les abus **[choix]**

| Objet | Limite |
|---|---|
| Inscriptions | 5 par heure et par IP, 100 par jour sur le site |
| E-mails | 3 par heure et par adresse |
| Courses | 20 par compte |
| Import GPX | 10 par heure et par compte |
| Positions GPS | 120 requêtes par minute et par compte, 50 000 points par course |
| Flux ouverts | 1 000 par compte, dans la limite actuelle de 5 000 |
| Abonnés aux notifications | 500 par compte, 5 000 pour le propriétaire |
| Encouragements | plafond global actuel (30 par minute) appliqué par compte |

Les protections actuelles de la connexion restent. Ces limites ne bloquent jamais un SOS, qui garde la sienne (10 par minute et par IP).

## Lots

Chaque lot suit le cycle du projet : tests d'abord, `npm run check` et `npm test` verts, revue, puis accord avant commit.

1. **Séparer les données** : espaces, migration, scripts de restauration. Aucun changement visible, hors reconnexion. Plan : `tasks/plan-comptes-lot1.md`.
2. **Adresses** : `/c/<nom>`, accueil, redirections, notifications par coureur. Sans bouton d'inscription. Plan : `tasks/plan-comptes-lot2.md`.
3. **Inscription** : création, confirmation, mot de passe oublié, suppression, page de confidentialité.
4. **Ouverture** : écran du propriétaire, limites, déchargement de la mémoire, essai de charge.

`SIGNUP_OPEN` est fermé par défaut et reste fermé en production jusqu'à la fin du lot 4. L'inscription reste aussi fermée si la configuration Brevo manque.

**Préalable séparé** : passer `PUBLIC_URL` à `https://zotracker.zoworks.fr`, ajouter ce domaine à `edge.caddy`, et rediriger l'ancienne adresse sauf `/api/ingest`, `/sos` et `/api/sos*`, avec les fichiers dont la page SOS a besoin.

## Critères d'acceptation

1. **Isolation** : avec deux comptes A et B, chaque route est testée avec la session, la clé ou le nom de l'autre. A n'obtient jamais une donnée privée de B, n'en modifie aucune et ne reçoit aucun de ses événements temps réel.
2. Connecté en A, la page publique de B montre la trace masquée, et son lien privé reste exigé.
3. Un SOS de A n'atteint que les contacts de A, même si le compte est suspendu ou non chargé.
4. La migration d'un jeu de données complet conserve courses, traces, clés, 2FA et abonnés. L'interrompre puis la relancer donne le même résultat.
5. L'ancienne version redémarre sur les données d'avant migration.
6. Une sauvegarde contenant deux comptes se restaure entièrement.
7. Un visiteur sans compte peut suivre, encourager et s'abonner, mais aucune route de modification ne lui répond.
8. Un jeton expiré, déjà utilisé ou falsifié est refusé, avec le même message.
9. Après suppression d'un compte, son dossier a disparu et n'est pas recréé, ses clés sont refusées et sa page répond comme un nom inconnu.
10. Essai de charge : 20 courses simultanées et 500 supporters sous 400 Mo de mémoire **[choix]**.

## Risques et points à vérifier

- **ntfy.sh** : tous les SOS partent de la même IP et partagent donc ses quotas. À vérifier avant l'ouverture ; selon le résultat, prendre un compte payant ou héberger ntfy. **Bloquant pour ouvrir l'inscription.**
- **OpenStreetMap** : vérifier que les conditions d'usage des tuiles conviennent au trafic attendu.
- **Brevo** : DKIM, état du compte et quota d'envoi restent à vérifier.
- **Données personnelles** : le propriétaire du site devient responsable des positions et contacts de tiers. Le texte de confidentialité doit être relu par lui avant l'ouverture.

## Laissé au développeur

Noms des modules et fonctions, forme exacte de l'espace, mise en page dans la DA actuelle, textes des e-mails (en français, relus avant l'ouverture).
