# Schéma de données

Source : `src/db/models.ts`. Évolution : `src/db/migrations.ts` et baseline figée `schema-v1.json`.

```mermaid
erDiagram
  joueurs {
    string discord_id PK
    int pieces
    int etoiles
    int position
    json inventaire
    json mode_data
    int temp_choix_direction
    json action_en_attente
  }
  plateau {
    int id PK
    int tour
    string enigme_status
    string game_mode
    string game_variant
    string game_map
    int position_etoile
    json pieges_actifs
    json mode_data
    json season_config
    date season_started_at
    json planning
    int active_enigme_id
  }
  enigmes {
    int id PK
    string titre
    string type
    json payload
    string reponse_principale
    json synonymes_acceptes
    json config_override
    dateonly date_programmee
    string statut
    string auteur_id
  }
  tour_snapshots {
    int id PK
    string discord_id
    int tour
    date timestamp
    json autres_joueurs_snapshot
  }
  season_archives {
    int id PK
    int season_number UK
    date started_at
    date ended_at
    string game_mode
    string game_variant
    string game_map
    int tours_played
    string winner_discord_id
    json podium
    json rankings
    json bonus_stars
    json config_summary
  }
  schema_migrations {
    string name PK
  }
  joueurs ||..o{ tour_snapshots : "référence logique sans FK"
  plateau ||..o| enigmes : "active_enigme_id (sans FK)"
```

Le plateau `id = 1` est une convention applicative, pas une contrainte SQL empêchant un second plateau. Une seule partie active est gérée par cette installation ; à sa clôture (`endSeason`), un instantané immuable est conservé dans `season_archives` (préservé lors des `/admin start` suivants, tout comme la banque `enigmes`). Les snapshots ne sont pas reliés par une clé étrangère et ne forment pas un journal complet de transactions. L’index `snapshot_player_time` couvre `discord_id, timestamp` ; l’index unique `season_archives_season_number` couvre `season_number` ; l’index `enigmes_statut_date` couvre `statut, date_programmee`.

## Dictionnaire des colonnes

Les valeurs par défaut ci-dessous sont celles des modèles/baseline actuels. L’adoption d’une ancienne base ne réécrit pas ses lignes ni ses valeurs SQL par défaut historiques. Les colonnes sans `allowNull: false` peuvent être nulles au niveau SQL ; le typage TypeScript ne constitue pas une contrainte SQL.

### `joueurs`

| Colonne | Type | Défaut / contrainte |
|---|---|---|
| `discord_id` | STRING | PK |
| `etoiles` | INTEGER | défaut `0` |
| `pieces` | INTEGER | défaut `0` |
| `position` | INTEGER | défaut `1` |
| `inventaire` | JSON | défaut `[]` |
| `guess_du_jour` | INTEGER | défaut `0` |
| `a_le_droit_de_jouer` | BOOLEAN | défaut `false` |
| `bonus_prochain_lancer` | INTEGER | défaut `0` |
| `de_limite` | BOOLEAN | défaut `false` |
| `type_de` | STRING | défaut `"normal"` |
| `de_pipe_valeur` | INTEGER | défaut `0` |
| `de_bonus_enigme` | STRING | nullable (`'gold' \| 'silver' \| 'bronze' \| null`), défaut `null`, migration 011 |
| `auto_remind_guess` | BOOLEAN | défaut `false` |
| `auto_remind_turn` | BOOLEAN | défaut `false` |
| `auto_remind_plateau_open` | BOOLEAN | NOT NULL, défaut `false`, migration 010 |
| `boutique_du_jour` | JSON | défaut `[]` |
| `jours_inactifs` | INTEGER | défaut `0` |
| `est_fantome` | BOOLEAN | défaut `false` |
| `fantome_unblock_used` | BOOLEAN | défaut `false` |
| `a_joue_ce_tour` | BOOLEAN | défaut `false` |
| `cases_restantes` | INTEGER | défaut `0` |
| `last_deviner_time` | DATE | — |
| `pari_coureurId` | INTEGER | défaut `null` |
| `pari_montant` | INTEGER | défaut `0` |
| `a_trouve_enigme` | BOOLEAN | défaut `false` |
| `stat_cases_chance` | INTEGER | défaut `0` |
| `stat_cases_malchance` | INTEGER | défaut `0` |
| `stat_cases_avancees` | INTEGER | défaut `0` |
| `stat_enigmes_trouvees` | INTEGER | défaut `0` |
| `stat_objets_utilises` | INTEGER | défaut `0` |
| `mode_data` | JSON | défaut `{}` |
| `temp_choix_direction` | INTEGER | nullable, défaut `null`, migration 002 |
| `action_en_attente` | JSON | nullable, défaut `null`, migration 003 |

### `plateau`

| Colonne | Type | Défaut / contrainte |
|---|---|---|
| `id` | INTEGER | PK, auto-incrément |
| `position_etoile` | INTEGER | défaut `1` |
| `pieges_actifs` | JSON | défaut `[]` |
| `tour` | INTEGER | défaut `0` |
| `enigme_resolue` | BOOLEAN | défaut `false` |
| `enigme_status` | STRING | défaut `"season_ended"` |
| `enigme_reponse` | STRING | — |
| `enigme_text` | TEXT | — |
| `enigme_indice1` | STRING | — |
| `enigme_indice2` | STRING | — |
| `enigme_indice3` | STRING | — |
| `enigme_publiee` | BOOLEAN | défaut `false` |
| `indice1_publie` | BOOLEAN | défaut `false` |
| `indice2_publie` | BOOLEAN | défaut `false` |
| `indice3_publie` | BOOLEAN | défaut `false` |
| `enigme_gagnants` | JSON | défaut `[]` |
| `enigme_channel_id` | STRING | — |
| `fin_enigme_timestamp` | BIGINT | — |
| `blocs_caches` | JSON | défaut `{}` |
| `game_mode` | STRING | défaut `"mario_party"` |
| `game_variant` | STRING | défaut `"standard"` |
| `game_map` | STRING | défaut `"night_sky"` |
| `mode_data` | JSON | défaut `{}` |
| `season_config` | JSON | nullable, défaut `null`, migration 005 |
| `season_started_at` | DATE | nullable, défaut `null`, migration 006 |
| `planning` | JSON | nullable, défaut `null`, migration 007 |
| `active_enigme_id` | INTEGER | nullable, défaut `null`, migration 008 |

### `enigmes` (migration 008)

| Colonne | Type | Défaut / contrainte |
|---|---|---|
| `id` | INTEGER | PK, auto-incrément |
| `titre` | STRING | NOT NULL |
| `type` | STRING | NOT NULL, défaut `"texte"` (enregistré dans `EnigmaFormatRegistry`) |
| `payload` | JSON | NOT NULL (validé par le format correspondant) |
| `reponse_principale` | STRING | NOT NULL |
| `synonymes_acceptes` | JSON | NOT NULL, défaut `[]` (`string[]`) |
| `config_override` | JSON | nullable, défaut `null` (`{ enigmaRewards?: [number, number, number, number] }`) |
| `date_programmee` | DATEONLY | nullable, défaut `null` (`YYYY-MM-DD`, index `enigmes_statut_date`) |
| `statut` | STRING | NOT NULL, défaut `"en_stock"` (`brouillon`, `en_stock`, `planifiee`, `active`, `terminee`) |
| `auteur_id` | STRING | nullable, défaut `null` |

### `enigma_media` (migration 016, #66)

Registre des fichiers joints aux énigmes (images #66, extraits audio du Blind Test #51). Le fichier est stocké hors base sous `DATA_DIR/uploads/images/<id>.<ext>` ou `DATA_DIR/uploads/audio/<id>.<ext>` ; le payload de l'énigme (`media`, `clips`) ne contient que l'identifiant opaque.

| Colonne | Type | Défaut / contrainte |
|---|---|---|
| `id` | STRING(36) | PK, UUID v4 minuscule (`crypto.randomUUID()`) |
| `kind` | STRING | NOT NULL (`image`, `audio` ; cohérent avec `mime`, aucune migration : colonne texte) |
| `mime` | STRING | NOT NULL (`image/png`, `image/jpeg`, `image/webp`, `audio/mpeg`, `audio/wav`, déterminé par magic bytes) |
| `size` | INTEGER | NOT NULL, ≥ 1 (octets après nettoyage des métadonnées) |
| `uploaded_by` | STRING | NOT NULL, Discord ID de l'envoyeur (index `enigma_media_uploaded_by`, contrôle Concepteur) |
| `created_at` | DATE | NOT NULL, défaut maintenant |
| `duration_ms` | INTEGER | NULL (migration 018) : durée réelle mesurée d'un extrait audio (trames MPEG / taille `data` WAV) ; toujours NULL pour une image ; NULL pour un extrait envoyé avant 018, mesuré et rempli au premier enregistrement d'énigme qui le référence |

### `board_duels` (migration 017, #74)

Duels 1v1 du plateau Mario Party. Les deux mises sont en séquestre dans `pot` jusqu'au verdict ou à la fin du tour.

| Colonne | Type | Défaut / contrainte |
|---|---|---|
| `id` | INTEGER | PK auto-incrémentée |
| `tour` | INTEGER | NOT NULL, tour du défi (index `board_duels_tour`) |
| `challenger_id` | STRING | NOT NULL, Discord ID du lanceur |
| `opponent_id` | STRING | NOT NULL, Discord ID de l'adversaire (≠ `challenger_id`) |
| `minigame_id` | STRING | NOT NULL (`quiz_1v1`, ou `dice_1v1` pour le repli banque QCM vide) |
| `stake` | INTEGER | NOT NULL, ≥ 1 (mise de chacun) |
| `pot` | INTEGER | NOT NULL, `2 × stake` |
| `quiz_session_id` | INTEGER | nullable (`quiz_sessions.id`, `context_type = 'board_duel'`, `context_key = 'duel:<id>'`) |
| `status` | STRING | NOT NULL, défaut `open` (`open`, `resolved`, `cancelled` ; index `board_duels_status`) |
| `winner_id` | STRING | nullable (`null` = égalité, remboursement ou annulation) |
| `created_at` | DATE | NOT NULL, horodatage réel (comparé à `tour_snapshots.timestamp` par `undoTurn`) |
| `resolved_at` | DATE | nullable, horodatage réel du verdict ou de l'annulation |

Invariants : un joueur n'a jamais plus d'un duel `open` ; le pot est intégralement reversé (vainqueur, ou mise rendue à chacun) ; statut et mini-jeu validés par les hooks `beforeSave` / `afterFind`.

### `saisons_programmees` (migration 019, #85)

Lancements de saison programmés depuis le back-office. L'historique est conservé (aucune suppression) pour l'audit et le bandeau d'échec.

| Colonne | Type | Défaut / contrainte |
|---|---|---|
| `id` | INTEGER | PK auto-incrémentée |
| `statut` | STRING | NOT NULL, défaut `programmee` (`programmee`, `lancee`, `annulee`, `echouee` ; index `saisons_programmees_statut`) |
| `starts_at` | DATE | NOT NULL, instant UTC du lancement (saisi en heure de Paris, à la minute) |
| `game_mode` / `game_variant` / `game_map` | STRING | NOT NULL, identifiants du registre, revalidés au lancement |
| `season_config` | JSON | NOT NULL, `SeasonConfig` complète (validée à l'écriture ; pas à la lecture, pour qu'une ligne corrompue échoue en `INVALID_CONFIG` sans bloquer le minuteur) |
| `created_by` / `updated_by` | STRING | NOT NULL, Discord ID du MJ |
| `announced_at` | DATE | nullable : annonce publique publiée (réclamée dans la transaction, libérée si l'envoi échoue) |
| `reminder_sent_at` | DATE | nullable : rappel J-1 envoyé, ou marqué non applicable si le lancement est à moins de 24 h |
| `launched_at` | DATE | nullable, instant du lancement effectif |
| `failure_reason` | STRING | nullable (`SEASON_ACTIVE`, `OVERDUE`, `INVALID_CONFIG`, `ERROR`) |
| `acknowledged_at` | DATE | nullable, échec acquitté par le MJ |
| `created_at` / `updated_at` | DATE | NOT NULL, heure du jeu (`gameNow()`) ; `updated_at` sert de jeton de concurrence optimiste et croît strictement à chaque écriture |

Invariants : au plus une ligne `programmee` (index unique partiel `saisons_programmees_unique_active … WHERE statut = 'programmee'`) ; le passage `programmee → lancee` est commité dans la même transaction que le reset de saison ; aucune colonne n'est ajoutée à `plateau`.

### `tour_snapshots`

| Colonne | Type | Défaut / contrainte |
|---|---|---|
| `id` | INTEGER | PK, auto-incrément |
| `discord_id` | STRING | NOT NULL |
| `tour` | INTEGER | NOT NULL |
| `timestamp` | DATE | date courante à la création du modèle |
| `position` | INTEGER | — |
| `pieces` | INTEGER | — |
| `etoiles` | INTEGER | — |
| `inventaire` | JSON | — |
| `a_le_droit_de_jouer` | BOOLEAN | — |
| `a_joue_ce_tour` | BOOLEAN | — |
| `cases_restantes` | INTEGER | — |
| `jours_inactifs` | INTEGER | — |
| `est_fantome` | BOOLEAN | — |
| `fantome_unblock_used` | BOOLEAN | — |
| `bonus_prochain_lancer` | INTEGER | — |
| `de_limite` | BOOLEAN | — |
| `type_de` | STRING | — |
| `de_pipe_valeur` | INTEGER | — |
| `de_bonus_enigme` | STRING | nullable, défaut `null`, migration 011 |
| `plateau_position_etoile` | INTEGER | — |
| `plateau_pieges_actifs` | JSON | — |
| `plateau_blocs_caches` | JSON | — |
| `autres_joueurs_snapshot` | JSON | — |
| `temp_choix_direction` | INTEGER | nullable, défaut `null`, migration 002 |

### `season_archives` (migration 006)

| Colonne | Type | Défaut / contrainte |
|---|---|---|
| `id` | INTEGER | PK, auto-incrément |
| `season_number` | INTEGER | NOT NULL, UNIQUE (`season_archives_season_number`) |
| `started_at` | DATE | nullable, défaut `null` |
| `ended_at` | DATE | NOT NULL |
| `game_mode` | STRING | NOT NULL |
| `game_variant` | STRING | NOT NULL |
| `game_map` | STRING | NOT NULL |
| `tours_played` | INTEGER | NOT NULL |
| `winner_discord_id` | STRING | nullable, défaut `null` (`null` si aucun joueur actif) |
| `podium` | JSON | NOT NULL, défaut `[]` |
| `rankings` | JSON | NOT NULL, défaut `[]` |
| `bonus_stars` | JSON | NOT NULL, défaut `[]` |
| `config_summary` | JSON | NOT NULL (requis à la création) |

## Formats JSON et invariants

- `inventaire` : tableau de **noms affichés** d’objets, ex. `["🍄 Champignon"]`. La taille max est pilotée par `SeasonConfig.economy.inventoryLimit` (3 par défaut, borné à 1..5) ; cette limite n’est pas un CHECK SQL.
- `boutique_du_jour` : tableau d’identifiants du catalogue, ex. `["champignon", "cle"]`.
- `pieges_actifs` : objets `{ position, type, poseur }`, où `type` vaut `pieces` ou `etoile` et `poseur` est un identifiant Discord.
- `blocs_caches` : positions par récompense (`etoile`, `pieces_20`, `pieces_10`, `pieces_5`), `-1` indique une récompense consommée (`{}` si `events.hiddenBlocks` est désactivé).
- `enigme_gagnants` : entrées contenant `discord_id`, `tranche` et, pour Mario Party, `pieces` (plus `bonus_de` optionnel si `events.enigmaBonusDice` actif).
- `action_en_attente` : choix bloquant le déplacement, mini-jeu ou remplacement d’objet en cours, `{ type, case, token }` et, selon le type, `target` (Portail), `chests` (permutation de `['tresor', 'modeste', 'malus']` pour `coffres`), `stage` / `pot` (`1 → 3`, `2 → 6` pour `stop_ou_encore`) ou `itemKey` (clé `dropOnly` pour `drop_item`). Types Mario Party : `etoile`, `boutique`, `boo`, `intersection`, `coffres`, `stop_ou_encore`, `drop_item`, et les choix de duel `duel_pick_target` (`origin`, `candidates` : 1 à 25 Discord IDs), `duel_pick_game` (`origin: 'duel_space'`, `opponentId`, `games` : 1 à 3) et `duel_pick_stake` (`origin: 'same_space'`, `opponentId`) ; île : `intersection`, `portail`, `cascade`, `liane`, `dragon`. `null` hors attente. Une résolution exige le même `type` sur la même `case` (hors post-atterrissage) ; une expiration exige le même `token`.
- `joueurs.mode_data` : Mario Party `{}` ; île `{ bonus_de: 'none' | 'gold' | 'silver' | 'bronze' | 'chocolat', double_lancer: boolean }` (`double_lancer` est recalculé à chaque lancer).
- `plateau.mode_data` : Mario Party `{ paris_ouverts?: boolean }` (paris du samedi) ; île `{ portails_ouverts: number[], cascade_desactivee: boolean, gagnants_dragon: string[] }`. Remis à `{}` par `/admin start`. Lu via `boardData()` côté île, qui ignore les valeurs mal typées.
- `plateau.season_config` : contrat `SeasonConfig` (`src/domain/season-config.ts`) validé au chargement (`afterFind`) et à l’écriture (`validateSeasonConfig`). Sections : `preset`, `season` (`maxTours`, `ghostAfterDays`, `bonusStarsCount`, `enabledBonusStars`), `economy` (`starPrice`, `booStarPrice`, `blueCoins`, `redCoins`, `inventoryLimit`, `enigmaRewards`), `items` (map `itemKey -> { enabled, price?, sundayOnly? }`), `events` (`hiddenBlocks`, `saturdayBets`, `sundayBlackMarket`, `bowser`, `coupDuSort`, `miniGames`, `specialDice`, `enigmaBonusDice`), `homestretch` (`turns`, `doubleBlueRed`, `lastPlaceBonus`, `blackMarketShop`, `sameSpaceDuel`), `duel` (`defaultStake`, `homestretchStake`, `quizQuestionCount`). Les sections absentes des JSON historiques prennent leurs valeurs par défaut. `null` retombe sur `DEFAULT_SEASON_CONFIG` (`standard`).
- `plateau.planning` : contrat `GamePlanning` (`src/domain/schedule.ts`) validé au chargement (`afterFind`, `TypeError` si corrompu) et à l’écriture (`validatePlanning`). Sections : `enigma` (`days`, `reminderHour`, `publishHour`, `hintOffsets`, `closeHour`), `bets` (`day`, `reminderHour`, `openHour`, `closeHour`), `blackMarket` (`day`, `openHour`). `null` retombe sur `DEFAULT_PLANNING` ; préservé entre les saisons lors de `/admin start`.
- `enigmes.payload`, `synonymes_acceptes`, `config_override`, `date_programmee`, `statut` : validés par les hooks `beforeCreate` / `beforeUpdate` / `afterFind` et le setter de `date_programmee` (`YYYY-MM-DD` calendaire strict). Pour `type = 'texte'`, `payload` suit `{ enonce: string, indices: [string | null, string | null, string | null], autoValidate: boolean }`. `config_override` n’accepte que les clés connues (`enigmaRewards` : 4 entiers `0..1000`). Préservée entre les saisons lors de `/admin start`.
- `autres_joueurs_snapshot` : copies partielles des autres joueurs (`discord_id`, pièces, étoiles, inventaire, position). Les statistiques et l’intégralité de `mode_data` ne sont pas restaurées par ce mécanisme historique.
- `season_archives.podium` & `season_archives.rankings` : tableaux d’entrées `ArchivedPlayerEntry` (`discord_id`, `username`, `rank`, `tied`, `etoiles`, `pieces`, `position`, `est_fantome`, `dragon_winner?`, `stats?`) validés à l’écriture (`beforeCreate`) et au chargement (`afterFind`, `src/domain/history.ts`). Invariant strict : `est_fantome === true ⇔ rank === null`, fantômes exclus de `podium`. Toute mise à jour ultérieure (`beforeUpdate` / `beforeBulkUpdate`) est rejetée (immutabilité).
- `season_archives.bonus_stars` : tableau `ArchivedBonusStar[]` (`id?`, `name`, `desc`, `winners`).
- `season_archives.config_summary` : résumé immuable de la configuration active (`preset`, `maxTours`, `ghostAfterDays`, `bonusStarsCount`, `starPrice`, `inventoryLimit`).

Réassigner les tableaux/objets JSON lors des modifications ou signaler explicitement `.changed(champ, true)`. Un type compilé ne valide pas automatiquement le JSON déjà stocké. Muter un objet puis le réassigner à lui-même ne suffit pas : Sequelize compare les références (cause historique des portails et victoires au Dragon jamais sauvegardés, voir DB-04).

`enigme_status` utilise `season_ended`, `programmee`, `active`, `finished`. `tour = 0` attend le lancement. Le champ accepte actuellement une chaîne SQL quelconque ; les transitions doivent donc être validées dans le domaine.

## Migrations

- `001-baseline` : crée une base vide ou adopte une base contenant les colonnes attendues, sans effacer de données.
- `002-persist-direction` : ajoute la direction persistante aux joueurs et snapshots, puis l’index des snapshots.
- `003-pending-action` : ajoute `joueurs.action_en_attente` (choix en attente persistant).
- `004-complete-snapshots` : ajoute les colonnes de snapshot complètes (`mode_data`, `boutique_du_jour`, `stat_*`, `plateau_mode_data`).
- `005-season-config` : ajoute `plateau.season_config` (configuration JSON de saison et catalogue d’objets).
- `006-season-archives` : ajoute `plateau.season_started_at` et crée la table `season_archives` (historique immuable des saisons et Hall of Fame).
- `007-planning` : ajoute `plateau.planning` (planning JSON configurable des énigmes, indices, paris, Marché Noir et rappels).
- `008-enigma-bank` : ajoute `plateau.active_enigme_id` et crée la table `enigmes` (banque polymorphique d’énigmes + index `enigmes_statut_date`).
- `009-saturday-events` : ajoute `plateau.saturday_state` (état persistant des événements du samedi).
- `010-remind-plateau-open` : ajoute `joueurs.auto_remind_plateau_open` (préférence d’alerte MP à l’ouverture du plateau).
- `011-enigma-bonus-die` : ajoute `joueurs.de_bonus_enigme` et `tour_snapshots.de_bonus_enigme` (dé bonus d’énigme Mario Party + restauration snapshot).
- `012-magic-link-tokens` à `015-enigma-attempts` : liens magiques, Grand Quiz et essais d'énigmes web (voir `src/db/migrations.ts`).
- `016-enigma-media` : crée la table `enigma_media` (registre des images d'énigmes, #66).
- `017-board-duels` : crée la table `board_duels` (duels 1v1 du plateau, index `board_duels_status` et `board_duels_tour`, #74).
- `018-enigma-media-duration` : ajoute `enigma_media.duration_ms` (durée réelle des extraits du Blind Test, contrôlée contre la durée de leur palier, #51).
- `019-season-schedules` : crée la table `saisons_programmees` (lancements de saison programmés, index `saisons_programmees_statut` et index unique partiel `saisons_programmees_unique_active`, #85).
- `schema_migrations` : mémorise les migrations validées dans la même transaction que les opérations de schéma. Une version de schéma inconnue est refusée.

Avant une évolution, tester une base neuve **et** une copie du schéma précédent. Voir [OPERATIONS.md](OPERATIONS.md).
