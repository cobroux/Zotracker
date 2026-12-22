# Mise en ligne de Zotracker

Ce guide met Zotracker en ligne sur un petit serveur (VPS), en HTTPS. Une fois en place, chaque modification poussée sur `main` est déployée automatiquement, à condition que tous les contrôles de sécurité passent.

```
 GitHub (push sur main)
   │  CI : tests · audit npm · recherche de secrets · CodeQL · scan Trivy de l'image
   ▼
 GitHub Container Registry (image avec attestation de provenance + SBOM)
   │  SSH (clé dédiée, limitée à deploy.sh)
   ▼
 Serveur : pare-feu ─▶ Caddy (HTTPS auto) ─▶ Zotracker (conteneur durci) ─▶ volume de données
                                                        └─▶ sauvegarde chiffrée quotidienne
```

**Budget** : environ 4 à 6 €/mois pour un VPS de 1 vCPU / 1 Go de RAM (Hetzner, OVH, Scaleway…), plus un nom de domaine (environ 10 €/an). C'est largement suffisant pour des milliers de supporters.


## Production actuelle : VM Oracle (parcours à suivre)

> Les sections 1 à 5 plus bas décrivent le **chemin générique** (image ghcr + Caddy propre), conservé dans `deploy/generic/` et **non utilisé sur Oracle**. Sur Oracle, le HTTPS est fait par le Caddy de Zofolio (`/opt/zofolio`, à ne jamais toucher) et l'appli est construite sur la VM.

```
push sur main ─▶ CI verte ─▶ SSH (clé à commande forcée) ─▶ deploy.sh sur la VM
   deploy.sh : sauvegarde si > 24 h, vérifie que le SHA est dans main, git checkout, build, --wait
   puis GitHub contrôle https://$DOMAIN/healthz ; si KO : commande « rollback » ; ntfy dans tous les cas d'échec
```

Fichiers versionnés : `deploy/oracle/` (compose, cron, `env.example`, `deploy.sh`, `check-backup.sh`), `deploy/backup.sh`, `deploy/restore.sh`, `deploy/restore-test.sh`.

### Étapes manuelles (une fois)

- **M1 Oracle** : bucket privé `zotracker-backups`, utilisateur IAM dédié, « Customer Secret Key » S3 limitée au bucket, règle de cycle de vie 90 j. Note le namespace et la région.
- **M2 Mac** : `age-keygen -o zotracker.agekey` ; clé privée dans le gestionnaire de mots de passe (2 copies) ; seule la clé publique `age1...` va sur la VM.
- **M3 VM** : `sudo apt install age rclone` ; `rclone config` (remote `oracle`, `chmod 600 ~/.config/rclone/rclone.conf`) ; dans `/opt/zotracker/.env` : `BACKUP_AGE_RECIPIENT`, `BACKUP_RCLONE_REMOTE=oracle:zotracker-backups`, `NTFY_TOPIC` (voir `deploy/oracle/env.example`). Liens :
  ```bash
  cd /opt/zotracker && ln -sf src/deploy/backup.sh backup.sh && ln -sf src/deploy/restore.sh restore.sh \
    && ln -sf src/deploy/restore-test.sh restore-test.sh && ln -sf src/deploy/oracle/deploy.sh deploy.sh \
    && ln -sf src/deploy/oracle/check-backup.sh check-backup.sh
  sudo cp src/deploy/oracle/zotracker-backup.cron /etc/cron.d/zotracker-backup
  ```
- **M4 Clé de déploiement** : `ssh-keygen -t ed25519 -N "" -C github-zotracker -f zotracker-deploy` ; sur la VM, dans `~/.ssh/authorized_keys` : `command="/opt/zotracker/deploy.sh",restrict,no-pty ssh-ed25519 AAAA... github-zotracker` ; `git -C /opt/zotracker/src checkout main && git -C /opt/zotracker/src pull` si le clone suit l'ancienne branche.
- **M5 Secrets GitHub** : `DEPLOY_SSH_KEY`, `DEPLOY_KNOWN_HOSTS`, `DEPLOY_HOST`, `DEPLOY_USER`, `NTFY_TOPIC` ; variable `DOMAIN` ; **`DEPLOY_ENABLED=true` en dernier**.
- **M6 GitHub** : environnement `production`, protection de `main` (PR, checks requis, branche à jour, pas de force-push).
- **M7 Calendrier** : rappel mensuel du test de restauration.

### Premier déploiement

Le premier déploiement n'a pas de version précédente (pas de retour arrière) : fais-le à la main, hors course : `/opt/zotracker/deploy.sh $(git -C /opt/zotracker/src rev-parse origin/main)`.

### Restauration à blanc (mensuelle)

Depuis le Mac, avec la vraie clé : `rclone copyto oracle:zotracker-backups/<fichier>.age b.age && age -d -i zotracker.agekey b.age | tar tzf -`. Sur la VM, `./restore-test.sh /chemin/zotracker.agekey` (la clé est apportée à la main puis supprimée ; jamais stockée sur la VM).

### Restauration réelle

`cd /opt/zotracker && COMPOSE_FILE=zotracker.server.yml ./restore.sh oracle:zotracker-backups/zotracker-AAAA.tar.gz.age /chemin/zotracker.agekey` (confirmation « oui », sauvegarde de sécurité préalable).

### Retour arrière manuel

`COMPOSE_FILE=zotracker.server.yml /opt/zotracker/deploy.sh rollback` revient à la version précédente. Pour une version précise : `/opt/zotracker/deploy.sh <sha-40-caractères>` (doit être dans l'historique de `main`).

### Passage aux comptes (lot 1, une seule fois)

Au premier démarrage, `state.json` et les clés sont copiés dans `data/users/<id>/`, puis `accounts.json` est créé. Les anciens fichiers restent en place : l'ancienne version peut redémarrer avec eux.

1. Pas de déploiement pendant une course ni la veille.
2. Sur la VM, mets à jour `/opt/zotracker/zotracker.server.yml` (copie hors du clone, `deploy.sh` ne la remplace pas) depuis `deploy/oracle/zotracker.server.yml`, et ajoute `OWNER_EMAIL` au `.env` si tu veux. Vérifie avec `docker compose -f zotracker.server.yml config | grep OWNER_SLUG` : sans `OWNER_SLUG: enzo`, le compte s'appellerait `coureur`, et ce nom ne se change plus ensuite.
3. Lance une sauvegarde à la main : `cd /opt/zotracker && COMPOSE_FILE=zotracker.server.yml ./backup.sh`. `deploy.sh` n'en fait pas si la dernière a moins de 24 h.
4. Déploie, reconnecte-toi (une seule fois), vérifie les courses, puis envoie un point GPS et un SOS de test.
5. Une fois tout vérifié, supprime l'ancien état, qui contient des positions : `docker compose -f zotracker.server.yml exec app rm /app/data/state.json`. Ne touche pas à `secrets.json` (secrets du site). **Le retour arrière simple n'est alors plus possible** : il faudrait restaurer la sauvegarde de l'étape 3.

Après un retour arrière, l'ancienne version ne voit pas les données reçues depuis la migration. À l'inverse, redéployer la nouvelle version reprend `data/users/`, pas ce que l'ancienne a reçu entre-temps. Si l'ancienne version a servi après le retour arrière (y compris un retour automatique de `deploy.sh`), refais la migration depuis le `state.json` à jour, **avant l'étape 5** : sauvegarde, puis, appli arrêtée, mets de côté les fichiers de la première migration et redéploie :

```bash
docker compose -f zotracker.server.yml stop app
docker compose -f zotracker.server.yml run --rm --no-deps --entrypoint sh app \
  -c 'mkdir /app/data/avant-reprise && mv /app/data/accounts.json /app/data/users /app/data/avant-reprise/'
```

Ce que la nouvelle version avait reçu avant le retour arrière reste dans `avant-reprise/` (à supprimer après vérification).

### Interrupteur

Variable `DEPLOY_ENABLED` absente ou différente de `true` : aucun déploiement. Ne déploie jamais pendant une course.

---

## 1. Le serveur

1. Commande un VPS sous **Ubuntu 24.04**. À la création, ajoute ta **clé SSH**. Si tu n'en as pas encore, crée-la sur ton ordinateur avec `ssh-keygen -t ed25519`.
2. Chez ton registrar, crée un enregistrement DNS **A** (et **AAAA** si tu as une IPv6), par exemple `suivi.mondomaine.fr`, qui pointe vers l'IP du serveur.
3. Connecte-toi au serveur, puis lance le script de durcissement **après l'avoir relu** :

   ```bash
   ssh root@IP_DU_SERVEUR
   curl -fsSLO https://raw.githubusercontent.com/cobroux/zotracker/main/deploy/generic/server-setup.sh
   less server-setup.sh
   bash server-setup.sh
   ```

   Ce script :
   - installe les mises à jour système et active les mises à jour de sécurité automatiques ;
   - configure le pare-feu pour n'ouvrir que les ports 22, 80 et 443 ;
   - installe fail2ban ;
   - limite SSH aux connexions par clé, avec l'utilisateur `deploy` uniquement (root interdit) ;
   - installe Docker ;
   - planifie une sauvegarde quotidienne.

4. À partir de maintenant, connecte-toi avec `ssh deploy@IP_DU_SERVEUR` : root ne peut plus se connecter.

## 2. Installer l'application

Depuis ton ordinateur, dans le dossier du projet :

```bash
scp deploy/generic/{docker-compose.yml,Caddyfile,.env.example,deploy.sh} deploy/{backup.sh,restore.sh} deploy@IP_DU_SERVEUR:/opt/zotracker/
```

Sur le serveur :

```bash
cd /opt/zotracker
cp .env.example .env && chmod 600 .env
nano .env        # DOMAIN, ACME_EMAIL, VAPID_SUBJECT… (voir les commentaires)
```

### Chiffrement des sauvegardes (fortement recommandé)

Sur **ton ordinateur**, pas sur le serveur :

```bash
age-keygen -o zotracker-backup.key     # garde ce fichier précieusement (gestionnaire de mots de passe, clé USB…)
age-keygen -y zotracker-backup.key     # affiche la clé publique « age1… »
```

Mets ensuite la clé publique dans `BACKUP_AGE_RECIPIENT` du `.env` du serveur. Le serveur pourra chiffrer les sauvegardes, mais **jamais les déchiffrer** : même un attaquant qui prendrait le contrôle du serveur ne pourrait pas lire les anciennes sauvegardes.

### Accès à l'image Docker

L'image est publiée sur GitHub Container Registry, en privé par défaut. Pour que le serveur puisse la télécharger, crée un jeton GitHub : *Settings → Developer settings → Fine-grained tokens*, avec uniquement la permission **read:packages**. Ensuite, sur le serveur :

```bash
docker login ghcr.io -u TON_PSEUDO_GITHUB     # colle le jeton comme mot de passe
```

### Variante sans GitHub Actions : construire l'image sur le serveur

Tant que la CI n'a pas encore publié d'image (premier déploiement, dépôt pas encore fusionné sur `main`…), `docker compose up` échoue avec `denied`. Tu peux alors construire l'image directement sur le serveur :

```bash
git clone https://github.com/cobroux/zotracker.git ~/zotracker-src
docker build -t zotracker:local ~/zotracker-src
cd /opt/zotracker
sed -i 's/^ZOTRACKER_IMAGE=.*/ZOTRACKER_IMAGE=zotracker/; s/^ZOTRACKER_TAG=.*/ZOTRACKER_TAG=local/' .env
docker compose up -d
```

Pour une mise à jour : `git -C ~/zotracker-src pull && docker build -t zotracker:local ~/zotracker-src && docker compose up -d`.

## 3. Déploiement automatique depuis GitHub

### Clé SSH dédiée à la CI (limitée au déploiement)

Sur ton ordinateur :

```bash
ssh-keygen -t ed25519 -N "" -C github-deploy -f zotracker-deploy
```

Sur le serveur, ajoute la clé publique en la **limitant** à la commande de déploiement :

```bash
echo "command=\"/opt/zotracker/deploy.sh\",restrict $(cat zotracker-deploy.pub)" >> ~/.ssh/authorized_keys
```

Même si cette clé fuitait, elle ne permettrait que de déployer une image publiée par ton dépôt. Elle ne donne ni shell, ni accès aux fichiers, ni redirection de port.

### Secrets et variables GitHub

Dans le dépôt GitHub, va dans *Settings → Environments* et crée l'environnement **production**. Tu peux exiger ton approbation avant chaque déploiement avec *Required reviewers*. Ajoute-y ces secrets :

| Secret | Valeur |
| --- | --- |
| `DEPLOY_HOST` | IP ou nom du serveur |
| `DEPLOY_USER` | `deploy` |
| `DEPLOY_SSH_KEY` | contenu de `zotracker-deploy` (clé **privée**) |
| `DEPLOY_KNOWN_HOSTS` | résultat de `ssh-keyscan -t ed25519 IP_DU_SERVEUR`, à vérifier contre l'empreinte affichée par ton hébergeur |

Puis dans *Settings → Secrets and variables → Actions → Variables* :

| Variable | Valeur |
| --- | --- |
| `DOMAIN` | `suivi.mondomaine.fr` |
| `DEPLOY_ENABLED` | `true`, une fois le serveur prêt |

Supprime ensuite la clé privée `zotracker-deploy` de ton ordinateur : elle ne sert plus qu'à GitHub.

### Premier déploiement

Pousse sur `main`, ou lance *Actions → Déploiement → Run workflow*. Le workflow :

1. relance toute la CI : tests, audit des dépendances, recherche de secrets, scan de l'image ;
2. publie l'image `ghcr.io/cobroux/zotracker:sha-xxxxxxxxxxxx`, avec provenance et SBOM ;
3. se connecte au serveur, **sauvegarde les données**, met à jour, puis attend que l'application soit en bonne santé ;
4. **revient automatiquement à la version précédente** si la nouvelle ne démarre pas.

Au premier lancement sans `ADMIN_PASSWORD`, le mot de passe admin généré s'affiche une seule fois :

```bash
docker compose logs app | grep "Mot de passe"
```

Connecte-toi sur `https://suivi.mondomaine.fr/admin`, puis va dans ⚙️ **Paramètres** :
1. **Change le mot de passe** (12 caractères minimum).
2. **Active la double authentification** et range les codes de secours en lieu sûr.

Si tu perds à la fois ton téléphone d'authentification et tes codes de secours, désactive la double authentification depuis le serveur :

```bash
docker compose stop app   # indispensable : l'appli en marche réécrirait l'ancienne liste des comptes
docker compose run --rm app node server/index.js --disable-2fa
docker compose up -d app
```

### Protection de la branche main (recommandé)

Dans *Settings → Branches → Add rule* pour `main` :
- exige une pull request avant de fusionner ;
- exige que les vérifications **CI** et **CodeQL** passent ;
- interdis les force-push.

Active aussi *Settings → Code security* : Dependabot alerts, Secret scanning et Push protection.

## 4. Au quotidien

| Action | Commande (sur le serveur, dans `/opt/zotracker`) |
| --- | --- |
| Voir l'état | `docker compose ps` |
| Voir les journaux | `docker compose logs -f app` |
| Déployer une version précise | `./deploy.sh sha-xxxxxxxxxxxx` |
| Revenir à la version précédente | `./deploy.sh <tag précédent>` (voir `.current-tag` et l'historique GitHub) |
| Sauvegarder maintenant | `./backup.sh` |
| Restaurer | `./restore.sh /var/backups/zotracker/zotracker-….tar.gz.age ~/zotracker-backup.key` |

Pour restaurer une sauvegarde chiffrée, copie **temporairement** la clé `age` sur le serveur, puis efface-la après usage.

**Teste une restauration au moins une fois** avant ta première course : une sauvegarde jamais testée n'est pas une sauvegarde.

### Copie hors du serveur

Si le serveur disparaît, les sauvegardes locales disparaissent avec lui. Configure [rclone](https://rclone.org) vers un stockage externe (Backblaze B2, S3, Google Drive…), puis renseigne `BACKUP_RCLONE_REMOTE`. Seules les sauvegardes **chiffrées** sont envoyées hors site.

### Surveillance

L'application expose `https://suivi.mondomaine.fr/healthz`. Branche-la sur un service gratuit comme UptimeRobot ou Better Stack, qui t'alertera si le site tombe, surtout la veille d'une course.

## Dépannage

| Message | Cause | Solution |
| --- | --- | --- |
| `no configuration file provided: not found` | Tu n'es pas dans le bon dossier | Sur ton ordinateur, lance la commande à la racine du projet (`docker compose up --build`). Sur le serveur, lance-la dans `/opt/zotracker`. |
| `required variable DOMAIN is missing a value` | Le fichier `.env` est absent ou incomplet | `cp .env.example .env`, puis renseigne `DOMAIN` et `ACME_EMAIL`. |
| `error from registry: denied` | L'image n'est pas encore publiée, ou le serveur n'est pas connecté à ghcr.io | Fais `docker login ghcr.io` (voir plus haut) ou construis l'image sur le serveur (variante ci-dessus). |
| `toomanyrequests` / `429` | Limite de téléchargement de Docker Hub | Attends quelques minutes, ou connecte-toi avec `docker login` (compte Docker Hub gratuit). |
| Caddy n'obtient pas de certificat | Le DNS ne pointe pas encore vers le serveur, ou les ports 80/443 sont fermés | Vérifie avec `dig +short suivi.mondomaine.fr` et `sudo ufw status`, puis consulte `docker compose logs caddy`. |
| `app` reste `unhealthy` | L'application ne démarre pas | `docker compose logs app` |

## 5. Avant chaque course

- [ ] Le site répond en HTTPS et `/healthz` renvoie `{"ok":true}`.
- [ ] Il y a une sauvegarde de moins de 24 h : `ls -lt /var/backups/zotracker | head`.
- [ ] Traccar Client est configuré avec la clé actuelle, et un test de 5 minutes a été fait.
- [ ] Le lien SOS est sur l'écran d'accueil du téléphone, et le « test aux contacts » ntfy a été reçu.
- [ ] La confidentialité est choisie : suivi public ou lien privé.
