# 🛡️ Registre des Cas Limites & Invariants — Enigme Bot

Ce document consigne l'ensemble des **cas limites**, **invariants de sécurité** et **règles de résilience** d'Enigme Bot. Tout nouveau cas limite découvert ou corrigé doit être ajouté à ce registre et être couvert par un test de non-régression dans le dossier `test/`.

---

## 🧭 Règle d'Or de l'Ingénierie
> **Un cas limite n'est considéré comme maîtrisé que s'il est validé par un test automatisé exécutable (`npm test`) ou par un garde-fou défensif explicite.**

---

## 1. ⏰ Cycle de Vie, Saisons & Crons (`src/game/cron.ts`, `src/services/season.ts`, `src/game/endgame.ts`)

| Identifiant | Domaine / Fonction | Scénario | Comportement Attendu | Test |
| :--- | :--- | :--- | :--- | :--- |
| **CRON-01** | `handle17hTransition` | 17h en semaine **sans énigme programmée**, saison active et joueurs présents. | Plateau ouvert, `tour + 1`, les non-fantômes regagnent `a_le_droit_de_jouer`. Un seul message, sans mention de verrouillage. | `test/cron_lifecycle.test.js` |
| **CRON-02** | `handle17hTransition` | Joueur fantôme lors d'une transition 17h sans énigme. | Il conserve `a_le_droit_de_jouer = false`. | `test/cron_lifecycle.test.js` |
| **CRON-03** | `handle17hTransition` | 17h sans énigme et **aucun joueur**. | Aucun message, `tour` inchangé. | `test/season_end.test.js` |
| **CRON-04** | `handle17hTransition` | Saison en attente (`tour === 0`) sans énigme programmée. | Rien ne se passe. | `test/cron_lifecycle.test.js` |
| **CRON-05** | `handle17hTransition` | Saison terminée (`season_ended`). | Aucun traitement, aucun message. | `test/cron_lifecycle.test.js` |
| **CRON-06** | `endSeason` | Clôture d'une saison déjà clôturée. | Idempotent : `{ alreadyEnded: true }`, aucune annonce en double. | `test/season_end.test.js`, `test/season_services.test.js` |
| **CRON-07** | `endSeason` | Clôture sans aucun joueur. | Pas de crash ; annonce dédiée ; `playerCount: 0`. | `test/season_end.test.js` |
| **CRON-08** | `applyGhostRules` | Troisième tour consécutif sans jouer. | Le joueur devient fantôme et est annoncé ; les oublieurs du jour sont listés. | `test/season_services.test.js` |
| **CRON-09** | `handle15hReminder` | Rappel de 15h hors saison active. | Aucun MP. | `test/cron_lifecycle.test.js` |
| **CRON-10** | Paris / Marché Noir | Samedi/dimanche en mode sans boutique (`ile_defis`) ou saison terminée. | Rien ne s'ouvre. | `test/cron_lifecycle.test.js` |
| **CRON-11** | `endSeason` | Fin de saison Mario Party. | Étoiles bonus (catégories tirées comme avant, voir PARITY-06 ; éligibilité voir END-01), statut `season_ended`, joueurs bloqués et choix en attente effacés **dans une transaction**, puis annonces séquentielles hors verrou. | `test/season_services.test.js`, `test/season_end.test.js`, `test/legacy_endgame_parity.test.js` |
| **CRON-12** | `dailyTransition` | Un joueur a vaincu le Dragon sur l'île. | La saison se clôture au 17h suivant (annonce des vainqueurs). ⚠️ Nouveau : l'ancien code enregistrait la victoire sans jamais clore la saison (voir PARITY-07). | `test/season_services.test.js` |
| **CRON-13** | Marché Noir | Ouverture du dimanche, ou double déclenchement le même jour Paris. | Seuls les non-fantômes regagnent le droit de jouer ; idempotent par date Paris (`mode_data.marche_noir_date`). | `test/season_services.test.js` |
| **CRON-14** | `publishHint` | Publication d'indice (heures configurées dans `planning`, 18h/19h/20h par défaut) et échec réseau Discord. | Le verrou est relâché avant l'envoi Discord (`claimHintDetails` → `afterGameAction`) ; en cas d'échec d'envoi, `unclaimHint` réarme l'indice pour un nouvel essai ; l'heure affichée suit `hintHours(planning)`. | `test/cron_lifecycle.test.js`, `test/schedule.test.js` |
| **CRON-15** | `handle17hTransition` | Transition quotidienne sans énigme atteignant le dernier tour (`tour >= maxTours`). | Clôture immédiate de la saison sans annoncer que le plateau reste ouvert. | `test/cron_lifecycle.test.js` |
| **CRON-16** | `nextEnigmaPublication` / `nextPublication` (`time.ts`, `schedule.ts`, #17, #19) | Programmation (`/admin programmer_enigme`) ou `/deviner` (`NOT_YET`) hors jours d'énigme, après l'heure de publication, aux passages DST ou changement d'année, y compris avec un planning personnalisé. | Calcule la prochaine publication réelle en heure de Paris à partir du planning actif (`aujourd'hui à <h>h` avant l'horaire un jour d'énigme, sinon `<jour> <JJ>/<MM> à <h>h`) ; rejette un planning invalide. | `test/enigma_services.test.js`, `test/discord_flow.test.js`, `test/schedule.test.js` |
| **SCHED-01** | `src/domain/schedule.ts` (#19) | Planning absent (`null`), par défaut, ou invalide (jours vides/dupliqués/hors `0..6`, collisions entre jours d'énigme, paris et Marché Noir, `reminderHour >= publishHour`, décalages d'indices non strictement croissants, dernier indice `>= closeHour`, `bets.reminderHour >= bets.openHour >= bets.closeHour`, clés inconnues). | `DEFAULT_PLANNING` (gelé) reproduit à 100 % le calendrier historique ; toute violation d'invariant lève `GameRuleError('PLANNING')` ; tranches et dés bonus (`ile_defis`) calculés dynamiquement depuis le planning actif sans dépendre de `17h-21h`. | `test/schedule.test.js` |
| **SCHED-02** | `/admin planning`, `applyPlanningUpdate`, `initCronJobsFromBoard`, `resumeAfterRestart`, `Plateau.afterFind` (#19) | Modification ou réinitialisation pendant une énigme active ou des paris ouverts (`paris_ouverts === true`), JSON `planning` corrompu en base au démarrage ou à l'exécution, réarmements répétés des crons (y compris pendant la narration de course de Yoshis), redémarrage avec indices/paris manqués sous planning personnalisé, `/admin open_bets` / `open_black_market` / `/jouer` / `/documentation` / `/settings` sous planning personnalisé, accès non-MJ, persistance sur `/admin start`. | Modification/réinitialisation refusée pendant `enigme_status === 'active'` (`ACTIVE`) ou `mode_data.paris_ouverts === true` (`BETS_OPEN`), et autorisée hors énigme/paris (y compris `season_ended`) ; JSON corrompu lève `TypeError` dans `afterFind`, retombe sur `DEFAULT_PLANNING` au démarrage (`initCronJobsFromBoard`) sans bloquer `bindInteractions` et reste réparable par `/admin planning reinitialiser` ; `applyPlanningUpdate` / `rearmCronJobs` sous verrou global unique détruit les anciens jobs sans annuler les timers de narration de course (zéro doublon, 11 jobs exacts) ; `resumeAfterRestart` rattrape indices et paris selon le planning persisté ; `/admin start` préserve `plateau.planning` ; `/admin planning` strictement réservé au MJ (`config.mjUserId`). | `test/schedule.test.js` |
| **END-01** | `endgame` (`mario_party` & `ile_defis`, #13) | Fantômes, joueurs inertes à `0` (Paresseux), ex-æquo actifs, saison 100 % fantômes, rythme d'annonce, erreur Discord partielle et arrêt gracieux. | Fantômes (`est_fantome: true`) exclus des étoiles bonus, du podium/classement final et du rôle Vainqueur ; score `> 0` requis sur toutes les catégories (y compris `stat_cases_avancees > 0` pour le Paresseux) ; ex-æquo actifs partagent l'étoile ; saison 100 % fantômes clôturée en un message sans cérémonie ni pause ; révélation séquentielle (2,5 s) hors verrou et hors file ordonnée (`ordered: false`), isolée contre les erreurs d'envoi intermédiaires et purgée immédiatement sur `shutdown` (`flushEndgameDelays`). | `test/season_end.test.js` |
| **HIST-01** | `endSeason`, `archiveSeasonInTransaction`, `SeasonEnd.buildArchiveData`, `startSeason` (#49) | Archivage atomique à la clôture (`mario_party` & `ile_defis`), échec d'écriture archive, double appel `endSeason`, `/admin start` suivant, ordre chronologique Dragon et départage déterministe. | L'archive (`season_archives`) est écrite dans la **même transaction Sequelize** que `endSeason` via `getActiveMode().getEndgame().buildArchiveData` (tout échec rollback bonus, statut et verrouillage) ; double appel idempotent (`alreadyEnded: true`, aucun doublon) ; `/admin start` préserve intégralement `season_archives` et la saison suivante incrémente `season_number` (`UNIQUE`) ; sur `ile_defis`, les vainqueurs du Dragon priment à rang 1 dans leur ordre chronologique (`winner_discord_id === podium[0].discord_id`), et sur `mario_party` le tie-break déterministe (`discord_id`) est identique entre `last_winner_id` et l'archive. | `test/season_history.test.js` |
| **HIST-02** | `archiveSeasonInTransaction`, `SeasonArchive` (#49) | Saison clôturée à 0 joueur, saison 100 % fantômes, égalité en 1re place, JSON corrompu ou incohérent (`est_fantome` vs `rank`), tentative de mutation d'archive. | 0 joueur : aucune archive vide créée (`season_number` non consommé) ; 100 % fantômes : archive avec `winner_discord_id: null`, `podium: []`, fantômes en `rankings` (`est_fantome: true, rank: null`, jamais comptés dans `getHallOfFame`) ; égalité 1re place : ex-æquo actifs (`rank: 1, tied: true`) crédités dans `champions` et exposés dans `recentSeasons[].winners` ; validation stricte `beforeCreate` + `afterFind` (`TypeError` sur JSON corrompu ou fantôme classé) et immutabilité appliquée (`beforeUpdate` / `beforeBulkUpdate`). | `test/season_history.test.js` |
| **HIST-03** | `/hall_of_fame`, `src/services/history.ts` (#49) | Historique vide, détail d'une saison, saison inexistante, ancien joueur parti / `users.fetch` en échec, saison > 25 joueurs (y compris étoile bonus > rang 30), pseudos Markdown, co-vainqueurs, pagination WebApp. | Réponse éphémère hors verrou (`afterGameAction`, `ordered: false`) ; saison inexistante → `GameRuleError('NOT_FOUND')` éphémère sans `[ERROR]` ; priorité cache → pseudo archivé (0 appel REST inutile) puis `users.fetch` borné (concurrence 4 + budget 2,5 s) → `<@id>`, y compris pour les vainqueurs d'étoiles bonus hors top 30 ; pseudos échappés Markdown ; affichage des co-vainqueurs et champions ex-æquo ; troncature stricte sous les limites Discord (≤ 25 champs, ≤ 1024 car./champ) ; `listSeasonArchives` valide `limit`/`offset`. | `test/season_history.test.js` |
| **BET-01** | Paris du samedi (#18) | Ouverture de 10h manquée (redémarrage ou `/admin start` samedi 10h–21h, y compris avec énigme du vendredi expirée), `/admin open_bets`, double ouverture, double règlement, double pari. | Rattrapage automatique au démarrage (`resumeAfterRestart`, après clôture d'une éventuelle énigme expirée et avec erreurs Discord isolées) et après `/admin start` pendant la fenêtre de paris configurée (y compris à `tour === 0`) ; `/admin open_bets` réservé au MJ le jour des paris avant l'heure de clôture ; refus si `enigme_status === 'active'` ou `tour >= MAX_TOURS`. L'ouverture est persistée et idempotente (`plateau.mode_data.paris_ouverts`) sans écraser les paris en cours ni réappliquer `applyGhostRules` ; un seul pari par joueur ; le règlement est transactionnel et ne paie qu'une fois. | `test/season_services.test.js`, `test/cron_lifecycle.test.js`, `test/discord_flow.test.js`, `test/schedule.test.js` |

---

## 2. 🌐 Fiabilité Discord, Réseau & Médias (`src/discord/`, `src/utils/canvas.ts`, `src/utils/remote-image.ts`)

| Identifiant | Composant | Scénario | Comportement Attendu | Test |
| :--- | :--- | :--- | :--- | :--- |
| **DISC-01** | `getChannel` | Salon absent du cache (redémarrage). | `channels.fetch` puis repli sur le cache ; `null` si aucun client. | `test/cron_lifecycle.test.js` |
| **DISC-02** | `handleInteraction` | Traitement de plus de 3 secondes. | Accusé de réception **avant** le handler (`deferUpdate`, `deferReply` éphémère ou public selon la commande) ; sauf interactions ouvrant une modale. | `test/interactions.test.js` |
| **DISC-03** | `handleInteraction` | Interaction expirée (`10062`) ou déjà acquittée (`40060`), y compris encapsulée dans `PresentationError` / `AggregateError`. | `[TIMEOUT]`, aucun handler métier exécuté, pas de `followUp` ni `[ERROR]`. | `test/interactions.test.js` |
| **DISC-04** | `handleInteraction` | Composant d'un autre joueur ou sans métadonnées de propriétaire. | Refus éphémère fail-closed, sauf préfixes explicitement publics (`pari_*`, `plateau_zone_*`). | `test/interactions.test.js` |
| **DISC-05** | `handleInteraction` | Non-MJ sur `/admin`, `/dev`, `admin_*`, `reponse_*`, `modal_programmer_enigme`. | Refus éphémère à la frontière indépendamment des rôles Discord. | `test/interactions.test.js`, `test/dev_tools.test.js` |
| **DISC-06** | `triggerEnigmaEnd` | Salon énigme indisponible à 21h. | Clôture et droits de jouer validés en base avant l'annonce. | `test/enigma_offline.test.js` |
| **DISC-07** | `handleInteraction` | Règle de jeu refusée (`GameRuleError`). | Message éphémère explicite, aucun `[ERROR]`. | `test/discord_flow.test.js` |
| **DISC-08** | Routeur | `customId` de composant ou modale inconnu. | Refus explicite « Action non disponible » (`UNKNOWN`). | `test/discord_flow.test.js` |
| **DISC-09** | `/plateau` (île) | Navigation par zone après un redémarrage. | Boutons sans état (`plateau_zone_<zone>`) traités par le routeur (et refusés sur les modes sans zones). | `test/discord_flow.test.js` |
| **CANV-01** | `canvas.ts` | Zoom autour d'un bouclage de plateau (`40 -> 1`) ; panneau latéral `ile_defis` avec leaders hors zone. | `zoomedCaseWindow` suit le graphe (`next`) ; `generateBoardImage` précharge les avatars des leaders hors zone. | `test/canvas.test.js` |
| **CANV-02** | `loadRemoteImage` | URL hors CDN Discord, non-HTTPS, `Content-Type` non-image ou fichier > 5 Mo. | Rejet strict avant ou pendant la lecture (`ALLOWED_IMAGE_HOSTS`, `MAX_REMOTE_IMAGE_BYTES`). | `test/canvas.test.js` |
| **CANV-03** | `podium-canvas.ts`, `podium-primitives.ts`, `channels.ts`, `endgame.ts` (#10) | Infographie podium 1200×800 en fin de saison (`mario_party` & `ile_defis`) : 0/1/2/3 joueurs (entrées triées ou non), égalités parfaites (1er-2e, 2e-3e, triple), 0 à 6+ étoiles bonus (0 gagnant ou 4+ ex-æquo), pseudos Unicode (drapeaux, teintes de peau, touches, paires de substitution), avatar CDN 404/timeout, échec Canvas, saison vide ou 100 % fantômes. | Tri stable défensif, mise en page dynamique sans crash (1 marche centrée, 2 équilibrées, 3 classiques, max 6 cartes bonus), couronnes et mention `EX-ÆQUO` partagées sur égalité, icônes vectorielles et nettoyage Unicode (`stripEmojis` + `fitText` par points de code) sans dépendance police emoji (Docker), préchargement borné aux seuls avatars affichés avec budget timeout (`avatarTimeoutMs` + timeout `buildPodiumAttachment`) et repli initiales (`loadRemoteImage` + `BoundedCache`), repli texte seul sans bloquer le rôle Vainqueur si le rendu échoue ; aucune image attachée sur saison vide ou 100 % fantômes. | `test/canvas.test.js`, `test/season_end.test.js` |

---

## 3. 🔒 Concurrence, Transactions & Intégrité (`src/game/transaction.ts`)

| Identifiant | Composant | Scénario | Comportement Attendu | Test |
| :--- | :--- | :--- | :--- | :--- |
| **LOCK-01** | `withGameLock` (verrou global) | Double clic, deux commandes simultanées, deux joueurs en même temps. | Une seule opération à la fois ; la seconde interaction reçoit `GameBusyError`. | `test/transaction.test.js` |
| **LOCK-02** | `withGameLock` | Exception pendant une action. | Libération dans `finally`. | `test/transaction.test.js` |
| **LOCK-03** | Watchdog | Opération de plus de 50 s. | `[WARN]` seulement, jamais de déverrouillage. | `test/transaction.test.js` |
| **LOCK-04** | `withScheduledLock` | Cron ou timer pendant une action. | Il attend ; un timer n'hérite pas du verrou de l'opération créatrice. | `test/transaction.test.js` |
| **DB-01** | `booSteal` | Échec d'écriture de la cible. | Rollback des deux soldes ; le choix Boo reste en attente. | `test/economy_atomicity.test.js` |
| **DB-02** | `resolveStar` | Échec d'écriture du plateau. | Rollback complet de l'achat. | `test/economy_atomicity.test.js` |
| **DB-03** | `applyLanding` | Échec pendant un effet multi-joueurs. | Rollback de toutes les cibles et des blocs cachés. | `test/landing.test.js` |
| **DB-04** | Champs JSON | Modification d'un tableau/objet JSON. | Toujours réassigner un **nouvel** objet. Muter puis réassigner la même référence n'est pas sauvegardé (bug corrigé : portails, cascade et victoires au Dragon perdus). | `test/ile_turn.test.js` |
| **DB-05** | `migrate` | Base neuve, historique, `004-complete-snapshots`, `005-season-config`, `006-season-archives`, `007-planning`, `008-enigma-bank` ou schéma plus récent incompatible. | Création/adoption idempotente (`PRAGMA busy_timeout` + `WAL` sur fichier), refus sans modification si version inconnue. | `test/migrations.test.js` |
| **DB-06** | `backupDatabase` | Sauvegarde vers un fichier existant. | Refus d'écraser ; copie vérifiée. | `test/backup.test.js` |
| **DB-07** | `startTurn` | Échec pendant l'atterrissage. | Tout le tour (snapshot, lancer, déplacement, effets) est annulé. | `test/mario_turn.test.js`, `test/ile_turn.test.js` |
| **SEC-01** | `finishEnigma`, `startTurn` & `endgame` | Fantôme à 21h, tentant de lancer ou en fin de saison. | Seuls les non-fantômes sont débloqués ; un fantôme ne peut pas lancer ; aucun fantôme ne reçoit d'étoile bonus ni de place au podium (END-01). | `test/ghost_security_and_plateau_defaults.test.js`, `test/season_end.test.js` |
| **DATA-01** | Modèle `Plateau` | Création. | `tour = 0`, `enigme_status = 'season_ended'`. | `test/ghost_security_and_plateau_defaults.test.js` |

---

## 4. ⏸️ Choix en attente & anciens boutons (`action_en_attente`)

| Identifiant | Composant | Scénario | Comportement Attendu | Test |
| :--- | :--- | :--- | :--- | :--- |
| **PEND-01** | Boo | Menu `boo_target_*` réutilisé hors de la case Boo (exploit : vol illimité). | `STALE`, aucun transfert. | `test/mario_turn.test.js` |
| **PEND-02** | Étoile | Bouton d'achat réutilisé après l'achat. | `STALE`. | `test/mario_turn.test.js`, `test/discord_flow.test.js` |
| **PEND-03** | Boutique | Ancien bouton d'achat après avoir quitté la boutique. | `STALE`. | `test/mario_turn.test.js` |
| **PEND-04** | Objets | Bouton `use_<objet>_<index>` dont l'emplacement contient un autre objet (exploit : effet appliqué, autre objet détruit). | `STALE`, inventaire intact. | `test/mario_turn.test.js` |
| **PEND-05** | Dé pipé | Menu de valeur réutilisé après consommation. | Le menu porte l'emplacement ; objet consommé et valeur appliqués ensemble. | `test/mario_turn.test.js` |
| **PEND-06** | Expiration | Timer d'un choix déjà résolu ou remplacé. | Ignoré (jeton différent). | `test/mario_turn.test.js`, `test/ile_turn.test.js` |
| **PEND-07** | Redémarrage | Choix en attente au moment d'un redémarrage. | Timers réarmés (avec nom d'utilisateur résolu) ; `/jouer` réaffiche le choix. | `test/discord_flow.test.js` |
| **PEND-08** | Boo | Fin du choix Boo (vol, passage, expiration). | Le déplacement reprend automatiquement (il restait bloqué auparavant). | `test/mario_turn.test.js` |
| **PEND-09** | Énigme active | Résolution d'un choix en attente (Étoile, Boutique, Boo, Continuer, Défi île) pendant `enigme_status === 'active'`. | Refusé (`LOCKED`) tant que l'énigme est ouverte. | `test/mario_turn.test.js`, `test/ile_turn.test.js` |
| **RESTART-01** | Mise à jour depuis l'ancien code (Mario) | Joueur arrêté sur l'Étoile, une Boutique ouverte ou Boo, avec des pas restants mais sans choix persisté (l'ancien code le gardait en mémoire). | Au démarrage, le choix est reconstitué une fois, sans minuteur : il attend le prochain `/jouer`. Intersection : redemandée par « Continuer ». Boutique fermée (tour 30) : rien. | `test/legacy_restart.test.js` |
| **RESTART-02** | Mise à jour depuis l'ancien code (île) | Joueur arrêté sur une Intersection, une Liane, la Cascade active ou devant un Portail fermé, sans choix persisté. | Obstacle reconstitué (cible du portail comprise) ; sans obstacle identifiable, le déplacement se termine au lieu de bloquer le joueur (l'île n'a pas d'action « Continuer »). | `test/legacy_restart.test.js` |

---

## 5. 🎲 Économie & Plateau Mario Party (`src/gamemodes/mario_party/`)

| Identifiant | Composant | Scénario | Comportement Attendu | Test |
| :--- | :--- | :--- | :--- | :--- |
| **ECO-01** | Boutique | Solde insuffisant. | `FUNDS`, aucune écriture. | `test/economy_rules.test.js` |
| **ECO-02** | Étoile | Moins de 20 pièces, pas de choix d'étoile en attente, saison fermée. | `FUNDS`, `STALE`, `CLOSED`. | `test/economy_rules.test.js` |
| **ECO-03** | Boutique | Objet plus proposé. | `STALE_SHOP`. | `test/shop_rules.test.js` |
| **ECO-04** | Cases rouges / bleues | Solde faible ; tours 26-30. | Jamais négatif ; gains/pertes doublés. | `test/landing.test.js`, `test/mario_turn.test.js` |
| **INV-01** | Inventaire | Achat avec inventaire plein (3 max). | Demande d'un objet à jeter ; l'achat prend l'emplacement de l'objet jeté (comme avant) ; un pack sans place suffisante est refusé (`FULL`). | `test/economy_rules.test.js` |
| **INV-02** | Remplacement | Index hors inventaire. | `SLOT`. | `test/shop_rules.test.js` |
| **INV-03** | Clé | Utilisation manuelle d'une Clé. | Refusée (`PASSIVE`) : elle est consommée automatiquement aux zones bonus. | `test/mario_turn.test.js` |
| **BOARD-01** | Déplacement | Intersections, passage devant Étoile/Boutique/Boo, boutique fermée au dernier tour. | Arrêt avant l'intersection ; arrêt sur l'étoile avec les pas restants ; boutique ignorée si `tour >= 30`. | `test/mario_rules.test.js` |
| **BOARD-02** | Direction | Chemin bonus (46, 55) sans Clé ; chemin qui ne part pas de la case. | `NO_KEY`, `DIRECTION` ; la Clé est consommée à l'entrée. | `test/mario_turn.test.js` |
| **BOARD-03** | Dés | Double, triple, pipé, dé limité, champignon. | 2-20, 3-30, valeur exacte, limite à 3 puis bonus ; modificateurs consommés. | `test/mario_rules.test.js` |
| **GAME-01** | Samedi matin vs paris | Samedi 00h00–09h59 Paris (tour du vendredi) vs >= 10h00 Paris ou `paris_ouverts === true`. | Autorisé avant 10h tant que les paris ne sont pas ouverts ; bloqué (`SATURDAY`) dès 10h ou dès l'ouverture des paris. | `test/mario_turn.test.js`, `test/season_services.test.js` |
| **TURN-01** | Lancer | Pas le droit, fantôme, énigme en cours, samedi (>= 10h / paris), déplacement en cours. | `NOT_ALLOWED`, `GHOST`, `LOCKED`, `SATURDAY`, `IN_PROGRESS`. | `test/mario_turn.test.js` |

---

## 6. 🏝️ Île aux Défis (`src/gamemodes/ile_defis/`)

| Identifiant | Composant | Scénario | Comportement Attendu | Test |
| :--- | :--- | :--- | :--- | :--- |
| **ILE-01** | Dragon | Attaque répétée avec le même bouton (exploit : victoire garantie). | Une attaque par choix en attente (`STALE` ensuite). | `test/ile_turn.test.js` |
| **ILE-02** | Dragon | Lancer de dé sur la case 73 (plantage et tour consommé auparavant). | Nouveau choix « attaquer le Dragon » sans déplacement. | `test/ile_turn.test.js` |
| **ILE-03** | Portail | Portail atteint par le chemin de droite d'une intersection (bouton inopérant auparavant). | La cible du portail est mémorisée dans le choix en attente ; la direction est conservée. | `test/ile_turn.test.js` |
| **ILE-04** | Obstacles partagés | Portail ouvert, cascade désactivée, victoire au Dragon. | Persistés pour tous (DB-04). | `test/ile_turn.test.js` |
| **ILE-05** | Double | Dé standard égal au dé bonus. | Un seul lancer gratuit ; `double_lancer` est recalculé à chaque lancer (il restait vrai auparavant). | `test/ile_turn.test.js` |
| **ILE-06** | Intersection | Mauvais côté (50 %). | Chute à l'eau (case 10 ou 31), fin du tour. | `test/ile_turn.test.js` |
| **ILE-07** | Rocher | Atterrissage sur un Rocher. | Tous les joueurs de la zone, déclencheur compris, reculent de 5. | `test/ile_turn.test.js` |
| **ILE-08** | Expiration & fantômes | Expiration d'une intersection ou liane ; déblocage fantôme (`unblockGhost`). | L'expiration d'intersection applique le même risque de chute à 50 % ; la liane saute automatiquement ; `unblockGhost` vérifie `season_ended` et le verrou d'énigme. | `test/ile_turn.test.js` |

---

## 7. 🧩 Énigme & Administration (`src/services/enigma.ts`, `src/services/admin.ts`)

| Identifiant | Composant | Scénario | Comportement Attendu | Test |
| :--- | :--- | :--- | :--- | :--- |
| **ENIG-01** | Validation MJ | Double clic sur « Bonne réponse ». | Une seule récompense (`ALREADY`). | `test/enigma_services.test.js` |
| **ENIG-02** | Validation tardive | Validation après 21h d'un joueur ayant déjà joué. | Récompense sans nouveau droit de jouer (un second tour était offert auparavant). | `test/enigma_services.test.js` |
| **ENIG-03** | Programmation | Énigme en cours ou saison terminée. | Refus (`ACTIVE`, `CLOSED`) ; la réponse passe par un champ de la modale (plus de limite de 100 caractères du `customId`). | `test/enigma_services.test.js` |
| **ENIG-04** | `/deviner` | Cooldown 30 min, 3 pièces max par jour, fantôme. | Respectés. | `test/enigma_services.test.js` |
| **ENIG-05** | Propositions & MP | Double clic sur refus/pénalité MJ ; échec d'envoi du MP au MJ sur `/deviner`. | Idempotence par `proposalId` (`propositions_jugees` → `ALREADY`) ; `rollbackFailedGuess` restaure cooldown et pièce si le MP échoue. | `test/enigma_services.test.js` |
| **ENIG-06** | `EnigmaFormatRegistry` & formats (`src/enigmas/`, #6) | Format inconnu, doublon d'enregistrement, `uiMode` non canonique (autre que `'discord'` ou `'web'`), payload `'texte'` invalide (énoncé vide ou > 1500 chars, indices ≠ 3, clés inconnues), payload corrompu en base (`afterFind`), `/deviner` sur une énigme `uiMode: 'web'`. | `requireEnigmaFormat` lève `GameRuleError('FORMAT')` ; doublon et `uiMode` invalide rejetés à l'enregistrement ; payload validé strictement à l'écriture (`GameRuleError`) et au chargement (`TypeError` sur corruption DB) ; `/deviner` refuse avec `WEB_ENIGMA` sans consommer le cooldown ni donner de pièce. | `test/enigma_bank.test.js` |
| **ENIG-07** | Auto-validation `'texte'` & `config_override` (#6) | Réponse avec accents, casse, ligatures (`œ`/`æ`), ponctuation, articles français en tête ou synonymes ; `autoValidate: false` ; proposition non concordante ; `config_override.enigmaRewards` ; mode `ile_defis` ; échec d'annonce salon public ; confidentialité. | `normalizeAnswer` normalise de façon pure (un article seul ne devient jamais vide) ; si `autoValidate: true` et correspondance, validation atomique dans la transaction `recordGuess` (pièces ou dé bonus `ile_defis`, en priorisant `config_override.enigmaRewards`), annonce publique et réponse joueur isolées dans deux `afterGameAction` (sans divulguer la réponse ni MP au MJ) ; si non-concordance ou `autoValidate: false`, transmission classique au MJ ; aucune réponse, synonyme ni indice non publié dans les logs ou annonces avant 21h. | `test/enigma_bank.test.js` |
| **ENIG-08** | Banque d'énigmes, cycle 17h & alerte stock (#6) | Priorité `planifiee` du jour (date Paris) vs `en_stock` (pioche déterministe `Random`) vs réserve vide (`no_enigma` avec ou sans `planifiee` futures) ; `planifiee` expirées (`< todayKey`) ; double déclenchement pendant `'active'` ; `tour === 0` avec `en_stock` seul vs `planifiee` ; stock `<= SEUIL_STOCK_ALERTE` ; clôture 21h (`finishEnigmaWithDetails`) / `endSeason` / `/admin start` / `/admin lancer_enigme` ; rétrocompatibilité `/admin programmer_enigme` ; `/admin banque` non-MJ / tri `planifiee` avant `en_stock` / suppression d'une énigme active. | À 17h, priorité `programmee` → `planifiee` du jour Paris → `en_stock` (`tour > 0` uniquement) → repli `CRON-01` + alerte stock/réserve vide (`reserveEmpty`) ; les `planifiee` expirées ne gonflent pas le stock ; `dailyTransition` renvoie `skip` si déjà `'active'` ; alerte stock bas envoyée **après commit** hors verrou sur `ALERT_CHANNEL_ID` avec ping `ROLE_CONCEPTEUR_ENIGME_ID` ; `finishEnigmaWithDetails`, `endSeason` et `/admin start` passent l'énigme active à `'terminee'` (sans requête hors transaction) ; `/admin lancer_enigme` remet en stock une `programmee` liée ; `/admin programmer_enigme` crée/met à jour une entrée `'planifiee'` sans doublon ; `/admin banque` strictement réservé au MJ en éphémère (`planifiee` triées avant `en_stock`, sans exposer les réponses dans `voir`, refus de supprimer une énigme `'active'`). | `test/enigma_bank.test.js` |
| **ADM-01** | `/admin start` | Nouvelle saison. | Remise à zéro atomique de tous les joueurs, snapshots et champs de saison, `mode_data` compris ; étoile et blocs cachés sur des cases distinctes. | `test/admin_services.test.js` |
| **ADM-02** | `/admin set_position` | Case inexistante sur la map active. | Refus ; un choix en attente est annulé. | `test/admin_services.test.js` |
| **ADM-03** | `/admin annuler_tour` | Annulation du dernier tour (Mario & Île). | Restauration atomique complète : joueur (`mode_data`, `boutique_du_jour`, `stat_*`), plateau (`plateau_mode_data`, portails/cascade/dragon) et autres joueurs (`mode_data`) ; snapshot consommé. | `test/admin_services.test.js` |
| **ADM-04** | `/admin give` objet | Objet hors catalogue ou inventaire plein. | Refus (`ITEM`, `FULL`). | `test/admin_services.test.js` |
| **ADM-05** | `/admin start` (Night Sky) | Placement initial de l'étoile et des blocs cachés. | Filtre strict sur `starEligible` : jamais dans les zones bonus verrouillées par clé (`46..58`). | `test/admin_services.test.js` |
| **CFG-01** | `SeasonConfig` (#11) | Config absente (`null`), partielle ou corrompue en base ; bornes invalides / clés racine ou de section inconnues ; objet désactivé déjà en inventaire ou dans `boutique_du_jour` ; pack non-dimanche sur case `Chance` ; `updateSeasonConfig` sur saison terminée ou `maxTours < tour` ; boutique normale ou Marché Noir vide ; non-MJ sur `/admin config`. | `null` → `DEFAULT_SEASON_CONFIG` (`standard`, parité 100 %) ; clés inconnues, bornes invalides, saison terminée ou `maxTours < tour` rejetés (`CONFIG`/`CLOSED`) ; JSON corrompu lève `TypeError` (log `[ERROR]`) sans bloquer `/admin start` ni `updateSeasonConfig` ; un objet désactivé reste utilisable s'il est déjà dans l'inventaire et disparaît de la boutique et des prompts en attente (`renderPending`/`shopPrompt`) ; les packs sont exclus des récompenses `Chance` ; `showInventory` découpe par rangées de 5 boutons ; `/admin config` et `/admin start` strictement verrouillés sur `config.mjUserId` sous `withGameLock` + transaction. | `test/season_config.test.js` |
| **DEV-01** | `/dev` (#20) | Bot de production (`DEV_MODE` absent), ou utilisateur autre que `MJ_USER_ID`. | Commande ni enregistrée (`deploy-commands`) ni chargée ; exécutée quand même → `DEV_ONLY` ; `setDevClock` lève une erreur ; non-MJ refusé à la frontière. | `test/dev_tools.test.js` |
| **DEV-02** | Horloge virtuelle (`src/utils/clock.ts`) | `/dev horloge <jour> <heure>` et transitions DST Europe/Paris. | Toutes les règles lisent `gameNow()` ; `parisTodayAt`/`parisDayAt` gèrent exactement les changements d'heure été/hiver. Décalage **en mémoire uniquement**, perdu au redémarrage. | `test/dev_tools.test.js` |
| **DEV-03** | `/dev etape <étape>` | Déclenchement manuel d'une étape planifiée, éventuellement répété. | Même handler que le cron, exécuté sous le verrou de l'interaction (réentrant) ; idempotence héritée des handlers ; étape inconnue → `STEP` sans écriture. | `test/dev_tools.test.js` |

---

## 8. ⚖️ Équivalence avec l'ancien code JavaScript (`test/legacy_*_parity.test.js`)

Critère de la migration TypeScript : **à état initial et tirages identiques, mêmes conséquences de jeu**. Des extraits de `main` (`a7405ca`) sont figés, copiés tels quels, dans `test/fixtures/legacy-*.js` ; seules leurs dépendances (modèles, aléatoire, horloge) sont injectées. **Ne jamais modifier ces oracles pour suivre le nouveau code.** Toute différence est soit corrigée, soit listée ici comme exception.

| Identifiant | Domaine | Comparaison / Exception | Comportement retenu | Test |
| :--- | :--- | :--- | :--- | :--- |
| **PARITY-00** | Règles comparées | Dés, étoile, tuyau ; effets d'atterrissage Mario (2 500 scénarios, chaque branche atteinte) ; déplacement Mario et île (toutes cases, longueurs, reprises) ; boutique du jour ; étoiles bonus. | Identiques à l'ancien code. | `test/legacy_parity.test.js`, `test/legacy_landing_parity.test.js`, `test/legacy_walk_parity.test.js`, `test/legacy_island_parity.test.js`, `test/legacy_shop_parity.test.js`, `test/legacy_endgame_parity.test.js` |
| **PARITY-01** | Piège | Exception : un joueur tombe sur **son propre** piège. L'ancien code relisait une copie du joueur et perdait les 10 pièces ou l'Étoile. | Neutre : le poseur se « vole » lui-même. | `test/legacy_landing_parity.test.js` |
| **PARITY-02** | Révolution Bowser, Loterie, Don au dernier | Exception : pièces gagnées ou perdues plus tôt sur la même case (bloc caché, piège) puis effet sur tous les joueurs. L'ancien code relisait/triait les soldes avant sauvegarde puis réécrivait l'ancien solde du joueur. | Le partage et le classement « dernier » comptent les pièces réellement détenues. | `test/legacy_landing_parity.test.js`, `test/landing.test.js` |
| **PARITY-03** | Boutique fermée (tour 30) | Exception : arrêt exact sur la boutique fermée. L'ancien code terminait le tour sans résoudre la case (bloc caché et piège ignorés). | La case est résolue normalement. | `test/mario_turn.test.js` |
| **PARITY-04** | Boutique du jour | Écart corrigé : le palier de rareté doit être tiré **une fois** par emplacement ; un doublon ne retire que l'objet dans ce palier. | Tirage historique restauré. | `test/legacy_shop_parity.test.js` |
| **PARITY-05** | Remplacement d'objet | Écart corrigé : l'objet acheté prend l'emplacement de l'objet jeté (l'ordre compte pour la perte aléatoire Malchance). | Comportement historique restauré. | `test/economy_rules.test.js` |
| **PARITY-06** | Étoiles bonus | Écart corrigé : catégories tirées par `sort(() => 0.5 - random())` (mélange non uniforme, conservé tel quel). | Tirage historique restauré. | `test/legacy_endgame_parity.test.js` |
| **PARITY-07** | Dragon (île) | Changement de règle assumé : l'ancien code annonçait la fin « gérée en fin de tour » sans l'implémenter, la saison continuait jusqu'au tour 30. | Clôture au 17h suivant la première victoire (CRON-12). Validé (10/10/2026). | `test/season_services.test.js` |

Les autres corrections volontaires sont signalées dans leurs sections par « auparavant » : SEC-01, END-01, PEND-01 à PEND-09, ILE-01 à ILE-08, INV-03, ENIG-02, ENIG-05, CRON-13 à CRON-16, BOARD-02, GAME-01, ADM-03, ADM-05.

