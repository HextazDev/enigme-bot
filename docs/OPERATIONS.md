# Exploitation, sauvegarde et restauration

## Préparer une livraison

Le bot est packagé en image Docker (Node 24, compilation TypeScript incluse dans le build multi-stage) et publié automatiquement sur GHCR (`ghcr.io/hextazdev/enigme-bot:prod`) à chaque push sur `main`.

* **Instance unique obligatoire** : le verrou de partie étant en mémoire dans le processus, exécuter **un seul conteneur** contre une base SQLite donnée.
* **Build local** :
  ```bash
  docker build -t enigme-bot .
  docker run -d --name enigme-bot --restart unless-stopped \
    --env-file .env \
    -v "$PWD/data:/app/data" \
    enigme-bot
  ```
  Monter un volume inscriptible par l'utilisateur `node` dans `/app/data`. Les `.env*`, bases et fichiers Git sont exclus du contexte de l'image.
* **Rollout automatisé avec rollback** : un script générique (`deploy/enigme-bot-rollout.sh`) et ses unités systemd (`deploy/systemd/`) permettent de récupérer l'image `:prod` et de revenir automatiquement à l'image précédente si le conteneur ne reste pas sain au démarrage.
* **Commandes slash** : `npm run deploy` n'est nécessaire que lorsqu'une définition dans `src/commands/` change. Cette commande contacte réellement Discord ; elle ne fait pas partie des tests.

**`DEV_MODE` ne doit jamais être défini en production.** Sans lui, `npm run deploy` n'enregistre ni `/dev` ni l'option `force` de `/admin start`, et le bot refuse leur exécution. Si `/dev` ou `/admin start force` apparaît sur le serveur de production (déploiement fait par erreur avec `DEV_MODE=1`), retirer la variable puis relancer `npm run deploy`, qui remplace la liste complète des commandes.

En production, `/admin start` est bloqué tant qu'une saison est en cours : terminer d'abord la saison active avec `/admin stop` afin d'archiver le podium au Hall of Fame avant d'en lancer une nouvelle.

## Sauvegarder

Le bot lit `DATABASE_STORAGE` si défini, sinon `DATA_DIR/database.sqlite`, sinon le fichier à la racine du projet. Charger le même environnement pour les commandes d'exploitation (ou exécuter la commande depuis le conteneur).

```bash
npm run db:backup -- /chemin/backup.sqlite
```

La commande utilise `VACUUM INTO`, puis `PRAGMA integrity_check` sur la copie. Elle refuse d'écraser un fichier existant. Une sauvegarde n'est pas une simple copie à chaud du fichier principal SQLite : des écritures peuvent se trouver dans le WAL. Protéger les sauvegardes comme les données du bot ; elles contiennent notamment les réponses d'énigmes.

Les images d'énigmes (#66) et les extraits du Blind Test (#51) ne sont **pas** dans SQLite : ils vivent sous `DATA_DIR/uploads/images/` et `DATA_DIR/uploads/audio/`. Sauvegarder ces dossiers avec la base (même moment, mêmes protections : il contient notamment les images originales secrètes des silhouettes). Un fichier absent au moment de publier n'empêche pas la publication (le message part sans lui, avec une alerte MJ).

### Purge des médias orphelins (AUD-DATA-01)

Chaque nuit à minuit (heure de Paris, même tâche que la purge des snapshots de tours), le bot purge sous le verrou de jeu :

* les fichiers de `DATA_DIR/uploads/images/` et `DATA_DIR/uploads/audio/` sans ligne `enigma_media` correspondante (crash entre l'écriture du fichier et son enregistrement) et les fichiers temporaires `.<uuid>.tmp`, **plus vieux que 10 minutes** (un envoi en cours n'est jamais touché) ;
* les médias envoyés depuis plus de **7 jours** (`MEDIA_ORPHAN_RETENTION_DAYS`) qu'**aucune** énigme ne référence (brouillons abandonnés du back-office) : ligne puis fichier.

Un média référencé par une énigme, quel que soit son statut (y compris `terminee`), n'est jamais supprimé. Une énigme au payload illisible conserve tous les identifiants qu'elle mentionne (`[WARN]`). Les entrées inattendues du dossier (autres noms, sous-dossiers, liens) ne sont jamais touchées. Les suppressions sont journalisées en `[CRON] Purge des médias : …` (identifiants opaques uniquement) ; une suppression impossible donne un `[WARN]` et sera retentée la nuit suivante.

* **Conséquence** : la rétention se compte depuis l'**envoi** de l'image, pas depuis son retrait. Un brouillon rouvert plus de 7 jours après l'envoi d'une image jamais enregistrée dans une énigme, ou une image retirée (énigme modifiée ou supprimée) d'une énigme dont l'image a été envoyée il y a plus de 7 jours, est purgée dès la nuit suivante : la réutiliser est refusé avec `MEDIA_MISSING` ; renvoyer le fichier.
* **Restauration** : restaurer la base, `uploads/images/` et `uploads/audio/` **du même instant**. Une base plus ancienne que le dossier fait apparaître des fichiers sans ligne, supprimés par la purge suivante : arrêter le bot avant restauration et vérifier la paire avant de le redémarrer.
* **Test manuel** : `/dev etape purge_medias` sur le bot de dev. Les âges (7 jours, 10 minutes de grâce) sont mesurés en heure réelle : décaler l'horloge simulée (`/dev horloge`) ne rend pas une image « ancienne ». Pour tester la purge d'un brouillon, utiliser une image envoyée il y a plus de 7 jours ou appeler `purgeOrphanMedia({ now })` dans un test.

### Saison programmée (#85)

Depuis le back-office (**Nouvelle saison**) : étape Règles (preset, puis « Personnaliser » avec les mêmes sections que Configuration de saison), étape Lancement (« Lancer maintenant » ou « Programmer » à l'heure de Paris, avec récapitulatif : 1re énigme, chevauchement avec la saison en cours, stock d'énigmes). Une fois programmée, la carte « Saison programmée » permet de la modifier ou de l'annuler ; la Supervision rappelle la date.

Une tâche tourne chaque minute (heure du jeu, donc `/dev horloge` compris) : une lecture indexée de `saisons_programmees` hors verrou, sans log quand rien n'est dû. Elle n'acquiert le verrou de jeu que pour envoyer le rappel J-1 ou lancer la saison.

* **Redémarrage** : `resumeAfterRestart` lance une programmation dépassée de 6 h au plus, sinon la passe en échec `OVERDUE` (alerte MJ). Un arrêt prolongé pendant la date prévue ne lance donc jamais une saison des jours plus tard.
* **Échecs** (`SEASON_ACTIVE`, `OVERDUE`, `INVALID_CONFIG`, `ERROR`) : alerte dans `ALERT_CHANNEL_ID` avec mention de `MJ_USER_ID`, ligne conservée en `echouee` jusqu'à acquittement (bouton « Acquitter » du bandeau, sur Supervision et Nouvelle saison). Sans salon d'alerte configuré, l'échec n'apparaît que dans les logs (`[WARN]`).
* **Déploiement** : une map, une variante ou un mode retiré alors qu'une saison est programmée dessus fait échouer le lancement (`INVALID_CONFIG`) ; vérifier la programmation en cours (`/admin config voir`) avant de livrer une telle suppression.
* **Logs** : `[ADMIN]` pour les actions du MJ, `[CRON]` pour le rappel et le lancement, jamais le JSON de configuration.
* **API interne** (MJ uniquement) : `POST /internal/admin/season/schedule`, `PUT` / `DELETE /internal/admin/season/schedule/:id` (jeton `updatedAt` obligatoire sur `PUT`, `409 SCHEDULE_STALE` s'il est périmé), `POST /internal/admin/season/schedule/:id/ack`, `GET /internal/admin/season/schedule/preview?startsAt=…&maxTours=…`. `GET /internal/admin/season/options` renvoie la programmation, le stock d'énigmes, la fin théorique de la saison en cours, `serverTime` (horloge du jeu, base des comptes à rebours) et `catalog` (objets de base et effets de la case Événement, pour l'éditeur de règles) ; `GET /internal/public/season` expose `nextSeason` sans détail des règles.

## Migrer une base existante

1. Arrêter le conteneur du bot et conserver une sauvegarde vérifiée.
2. Tester la livraison sur une copie isolée, en définissant `DATABASE_STORAGE` sur cette copie.
3. Exécuter `npm run db:migrate`. Le premier passage vérifie la présence des colonnes de la base historique avant adoption ; un schéma incomplet est refusé.
4. Vérifier les joueurs, inventaires, positions, état de saison et `schema_migrations`.
5. Redémarrer le conteneur validé. Les migrations sont aussi exécutées au démarrage, de manière idempotente.

Ne pas lancer `sync({ force: true })` ou `sync({ alter: true })` sur une base de production. Aucune migration ne doit importer les modèles courants pour recréer un schéma historique.

## Restaurer / revenir en arrière

1. Arrêter le conteneur (`docker stop enigme-bot`) et vérifier qu'aucun autre processus n'utilise la base.
2. Conserver la base en panne et ses éventuels fichiers WAL/SHM dans un dossier de diagnostic.
3. Restaurer la sauvegarde à l'emplacement configuré (`/app/data/database.sqlite` côté volume), sans réutiliser de WAL/SHM provenant d'une autre version du fichier.
4. Vérifier `PRAGMA integrity_check` et les totaux de joueurs/pièces/étoiles.
5. Démarrer un tag d'image Docker compatible avec cette sauvegarde (`ghcr.io/hextazdev/enigme-bot:sha-<commit>`).

La restauration perd les actions postérieures à la sauvegarde : annoncer ce point aux joueurs. Les migrations fournies sont ascendantes ; le retour arrière opérationnel repose sur la paire image + sauvegarde, pas sur une suppression automatique de colonnes.

## Diagnostic

- `[ERROR]` : erreur à examiner avec sa stack ; `[WARN]` : dégradation ou opération lente ; `[TIMEOUT]` : accusé Discord expiré.
- Une opération lente conserve son verrou : examiner le réseau et SQLite avant de redémarrer.
- Un échec d’annonce ne doit pas faire répéter un transfert économique déjà validé.
- La santé Kuma est une surveillance de Discord/SQLite, pas une preuve de succès du dernier cron.
- Les choix en attente (`joueurs.action_en_attente`) sont persistants : au redémarrage, leurs expirations sont réarmées et `/jouer` réaffiche le choix. Seuls les rappels MP de `/deviner` sont en mémoire.
- Les paris du samedi sont persistés (`plateau.mode_data.paris_ouverts`) : un redémarrage entre 10h et 21h ne les perd plus.
- `WINNER_ROLE_ID` (optionnel) définit le rôle donné au vainqueur ; s'il est vide, aucun rôle n'est attribué automatiquement.

Le test `backup.test.js` vérifie sauvegarde et relecture indépendante. Un exercice de restauration sur une copie représentative de votre base de production reste nécessaire avant livraison ; aucune base de production n’a été utilisée dans les tests locaux.

## API interne & WebApp compagnon (`web/`, #7)

* **Architecture mono-écriture SQLite** : le conteneur `enigme-bot` reste l'unique processus qui ouvre SQLite et porte le verrou `withGameLock`. La WebApp (`web/Dockerfile`, Next.js `output: "standalone"`) ne monte jamais la base SQLite et communique exclusivement avec le bot via `BOT_API_URL` + `Authorization: Bearer <BOT_API_SECRET>` sur un réseau Docker privé (ne jamais exposer `BOT_API_PORT` sur Internet).
* **Build de l'image WebApp** :
  ```bash
  docker build -t enigme-bot-web ./web
  docker run -d --name enigme-bot-web --restart unless-stopped \
    --env-file web/.env \
    enigme-bot-web
  ```
* **Variables requises** : `BOT_API_PORT` / `BOT_API_HOST=0.0.0.0` / `BOT_API_SECRET` / `WEB_PUBLIC_URL` côté bot ; `WEB_PUBLIC_URL`, `BOT_API_URL`, `BOT_API_SECRET`, `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`, `NEXTAUTH_SECRET` côté WebApp (voir `web/.env.example`). `MEDIA_MAX_IMAGE_BYTES` (optionnel, 5 Mo par défaut) et `MEDIA_MAX_AUDIO_BYTES` (optionnel, extraits du Blind Test, 10 Mo par défaut) se règlent à la même valeur des deux côtés : la WebApp les utilise comme limite d'entrée et pour l'affichage, le bot les revérifie selon le type réel du fichier. Les médias sont stockés sous `DATA_DIR/uploads/images/` et `DATA_DIR/uploads/audio/` (à inclure dans les sauvegardes du volume). Déclarer `<WEB_PUBLIC_URL>/api/auth/callback/discord` dans le Discord Developer Portal (onglet OAuth2).

