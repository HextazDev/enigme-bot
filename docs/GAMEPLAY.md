# 🎲 Règles de Jeu & Game Design — Enigme Bot

Référence des mécaniques **telles qu'implémentées** (source : `src/gamemodes/`, `src/services/`). Toute évolution de règle met à jour ce document, la commande `/documentation` et `docs/EDGE_CASES.md`.

---

## 🌟 Le concept

1. Une énigme quotidienne rapporte des pièces (ou un dé bonus sur l'Île aux défis).
2. Les joueurs lancent leur dé une fois par jour et avancent sur un plateau rendu en image.
3. Mario Party : le plus d'**Étoiles** (puis de pièces) au tour 30 l'emporte. Île aux défis : course jusqu'au Dragon.

Deux modes sont disponibles au lancement d'une saison (`/admin start`) : **Mario Party** (map Night Sky) et **L'Île aux défis** (map Board Game Island).

> **Configuration de saison (`SeasonConfig`)** : Les valeurs indiquées ci-dessous correspondent au preset **`standard`** (par défaut). Lors de `/admin start` ou en cours de saison (`/admin config voir`, `/admin config preset`), le MJ peut choisir un preset (**`standard`**, **`turbo`**, **`chaos`**) ou une configuration personnalisée **`custom`** (durée, seuil fantôme, prix de l'Étoile et de Boo, gains/pertes Bleue/Rouge, limite d'inventaire, récompenses d'énigme, catégories d'étoiles bonus, activation/prix/canal de chaque objet et événements optionnels). La commande `/documentation` reflète automatiquement les règles effectives de la saison en cours.

---

## ⏰ Cycle quotidien (heure de Paris — configurable via `/admin planning`)

> **Planning configurable (`GamePlanning`)** : Les jours et horaires ci-dessous sont ceux par défaut (`DEFAULT_PLANNING`). Le Maître du Jeu peut les consulter (`/admin planning voir`), les adapter à tout moment hors énigme active ou paris ouverts (`/admin planning modifier`, avec réarmement immédiat des crons et annonce) ou restaurer le planning par défaut (`/admin planning reinitialiser`). La commande `/documentation` reflète automatiquement les horaires effectifs.

| Heure (par défaut) | Événement |
| :--- | :--- |
| **17h** (lun-ven) | Publication de l'énigme programmée : le plateau se verrouille, le tour avance (+1). Sans énigme programmée, le tour avance et le plateau reste ouvert. Les joueurs n'ayant pas joué gagnent un jour d'inactivité. |
| **18h, 19h, 20h** | Indices 1, 2 et 3. |
| **21h** | Clôture : réponse et gagnants annoncés, les joueurs non fantômes peuvent jouer jusqu'à l'heure de publication suivante ; alerte MP envoyée aux joueurs abonnés via `/settings`. |
| **15h** | Rappel MP aux joueurs ayant activé le rappel de fin de tour via `/settings` et n'ayant pas joué. |

### Énigme (`/deviner`)

- Une proposition toutes les **30 minutes**, envoyée au MJ en MP. Chacune rapporte **1 pièce** de participation (3 maximum par jour).
- Récompense selon l'heure de la proposition : **10 / 7 / 4 / 2 pièces** (17h-18h, 18h-19h, 19h-20h, 20h-21h). En Mario Party (si `events.enigmaBonusDice` est actif, réglable via `/admin config events`), s'ajoute un **2e dé bonus** pour le tour suivant : **Dé d'Or (1–10)** sur la 1re tranche, **Dé d'Argent (1–6)** sur la 2e, **Dé de Bronze (1–3)** sur la 3e, aucun sur la 4e (expiré à la prochaine transition 17h ou au Marché Noir s'il n'est pas utilisé). Sur l'île : **Dé d'Or / d'Argent / de Bronze / en Chocolat**.
- Une réponse validée l'est une seule fois. Une réponse non conforme coûte 1 pièce. Le MJ peut valider après 21h (récompense seule, pas de tour supplémentaire).

### Énigmes en images (format Texte, #66)

Une énigme Texte peut joindre **un** média, préparé depuis le back-office (bloc « Média joint ») ; on y répond toujours avec `/deviner` et les récompenses restent celles des tranches horaires.

| Disposition | 17h | Indices 1-3 | 21h |
| :--- | :--- | :--- | :--- |
| **Image** | l'image est jointe à l'énoncé | inchangés | inchangée |
| **Silhouette** | la silhouette fournie par le MJ est jointe | inchangés | l'image originale est jointe à la réponse si « Révéler l'image originale à la clôture » est active (par défaut), sinon elle n'est jamais publiée |
| **4 images** (2 à 4) | grille 2×2 : image 1 visible, autres cases masquées | **Révélation progressive** (par défaut) : chaque indice republie la grille avec une image de plus ; le texte d'indice devient facultatif. Les indices au-delà du nombre d'images ne révèlent rien | inchangée |

- Option « Révélation progressive » désactivée : la grille complète est publiée à 17h, les indices redeviennent du texte seul.
- Les cases masquées sont des aplats numérotés (aucun flou de l'image cachée) ; les fichiers joints portent des noms neutres (`enigme.png`, `grille-indice-2.png`, `reponse.png`).
- Formats : PNG, JPEG ou WebP (5 Mo max par défaut, `MEDIA_MAX_IMAGE_BYTES`) ; les PNG/JPEG sont limités à 24 MP en entrée, réduits à 2048 px sur leur plus grand côté et tout fichier nettoyé de plus de 8 Mo est refusé (limite des pièces jointes Discord) ; la grille « 4 images » accepte PNG et JPEG uniquement (elle est dessinée par le bot).

### Blind Test (WebApp, #51)

L'énigme du jour peut être un **Blind Test** : le message de 17h affiche le barème et un bouton **« 🎵 Jouer au Blind Test »** qui envoie au joueur son lien magique personnel (éphémère). `/deviner` est désactivé.

- Trois paliers, préparés par le MJ ou un Concepteur dans le back-office (un extrait par palier, pré-écoute sur place) : **1 s → 10 pièces, 3 s → 7 pièces, 5 s → 4 pièces** par défaut (durées et barème réglables par énigme).
- **Une réponse par palier** : une réponse fausse ou « Je sèche » débloque l'extrait suivant. L'extrait d'un palier non débloqué est refusé par le serveur.
- Réponse validée automatiquement : accents, majuscules, ponctuation et article initial ignorés, synonymes acceptés, et quelques fautes de frappe tolérées (aucune sous 5 lettres, 1 jusqu'à 9, 2 au-delà).
- Trouver crédite les pièces du palier (et le dé bonus de la tranche horaire si `events.enigmaBonusDice`) ; sur l'Île, seul le dé de la tranche est gagné. Une **participation** (0 par défaut) est versée à qui finit sans trouver, ou est encore en cours à 21h, à condition d'avoir tenté au moins une réponse.
- 21h : la réponse et les gagnants groupés par palier sont annoncés ; les réponses proposées ne sont jamais publiées.
- Formats acceptés : **MP3 ou WAV** (10 Mo max par défaut, `MEDIA_MAX_AUDIO_BYTES`). Les tags (titre, artiste) sont retirés à l'envoi ; un OGG doit être converti en MP3.

---

## 🎲 Mario Party

### Tour de jeu (`/jouer`)

- Avant de lancer, on peut utiliser **un objet** de l'inventaire (3 maximum).
- Dé normal : **1 à 10** (ou dé spécial activé). Le dé limité (Malchance) plafonne le dé de base à 3 ; le **Dé bonus d'énigme** (Or 1–10, Argent 1–6, Bronze 1–3) et le **Champignon** (+3) s'additionnent par-dessus (`Dé Base + Dé Bonus + 3`), puis tous les modificateurs sont consommés.
- Le joueur avance case par case. Le déplacement **se met en pause** pour un choix (60 secondes, sinon choix par défaut ; le choix reste accessible via `/jouer`, même après un redémarrage) :
  - **Étoile** (passage ou arrêt) : achat pour **20 pièces** ; elle réapparaît ensuite sur une case libre de la boucle principale.
  - **Boutique** (passage ou arrêt) : 3 objets proposés, la même offre toute la journée. Fermée au dernier tour (tour 30).
  - **Boo** (passage ou arrêt) : voler **3 à 12 pièces** gratuitement ou **1 Étoile pour 50 pièces** à un joueur non fantôme.
  - **Intersection** : choix du chemin. Les zones bonus (cases 46 et 55) exigent une **Clé**, consommée à l'entrée. Par défaut : premier chemin.
- Après le choix, le déplacement reprend avec les pas restants. L'effet de la case d'arrivée s'applique ensuite.

### Cases

| Case | Effet à l'arrivée |
| :--- | :--- |
| Bleue | +3 pièces (+6 pendant la Dernière Ligne Droite) + **15 % de chance** de trouver un **Dé Spécial MP10** (si `events.specialDice` est actif ; si l'inventaire est plein, menu privé 60 s pour choisir lequel des 4 objets supprimer, sinon le dé trouvé reste sur la case). |
| Rouge | -3 pièces (-6 pendant la Dernière Ligne Droite), jamais sous 0. |
| Verte | Déclenche un **mini-jeu interactif** (Les 3 Coffres ou Stop-ou-Encore, si `events.miniGames` est actif ; sinon neutre). |
| Chance | 50 % bonus aléatoire (+5/+10/+15 pièces, objet, vol de 5 pièces, sac plein) ou 50 % **mini-jeu interactif** (si `events.miniGames` est actif). |
| Malchance | Au hasard : -5/-10 pièces, perte d'un objet, dé limité à 3, ou roulette de Bowser. |
| Bowser | Au hasard : moitié des pièces perdue, -1 étoile, redistribution équitable de toutes les pièces, inventaire détruit, ou don de la moitié des pièces au dernier. |
| Coup du Sort | Au hasard : échange de position, loterie (+20 à un joueur), l'Étoile se déplace, roulette de vol, duel de dés, don de 20 pièces, échange de pièces ou d'étoiles. |
| Boo, Boutique, Étoile | Choix décrits ci-dessus. |
| Blocs cachés | 4 cases secrètes tirées au lancement : 1 Étoile, 20, 10 et 5 pièces, gagnés par le premier qui s'y arrête. |
| Pièges | Posés par objet : vol de 10 pièces ou d'1 Étoile au prochain joueur qui s'y arrête. |
| Duel | *(Plateaux futurs, absente de `night_sky`.)* Défi en **Duel 1v1** contre un joueur actif : voir ci-dessous. |
| Événement | *(Plateaux futurs, absente de `night_sky`.)* **Roulette mixte** (`SeasonConfig.eventSpace`) : un effet tiré parmi ceux cochés par le MJ. **Pool standard** (coché par défaut) : +5/+10/+15 pièces, objet aléatoire, vol de 5 pièces, -5/-10 pièces, perte d'un objet, dé limité, échange de positions, étoile filante, loterie. **Pool Dernière Ligne Droite** (opt-in, décoché par défaut, tiré seulement pendant la Dernière Ligne Droite) : jackpot +30, révolution des pièces, don de la moitié de ses pièces au dernier, échange de pièces ou d'Étoiles, perte d'1 Étoile. Effets multi-joueurs limités aux joueurs actifs ; aucun effet actif → case neutre. |

#### Mini-jeux interactifs de plateau (60 s, persistés et accessibles via `/jouer`)
- **Les 3 Coffres** : 3 coffres mélangés (🥇 Trésor : +15 pièces ou 1 objet standard aléatoire, repli +15 pièces si inventaire plein ; 🥈 Modeste : +5 pièces ; 💣 Piège : -10 pièces si solde ≥ 10 sinon -5 pièces, plancher à 0). Timeout 60 s : ouverture d'un coffre au hasard.
- **Stop-ou-Encore (3 paliers max)** : mise offerte de **3 pièces** (Palier 1, 100 %). À chaque palier : sécuriser la cagnotte ou tenter le palier suivant (**Palier 2 : 6 pièces à 70 %**, **Palier 3 : 15 pièces à 40 %** ; échec = 0 pièce). Timeout 60 s : sécurisation automatique du palier actuel.

#### ⚔️ Duels 1v1 asynchrones (`SeasonConfig.duel`, #74)
- **Déclencheurs** (une fois l'arrivée réglée, mini-jeu ou dé trouvé compris) : case **Duel** (mise par défaut `duel.defaultStake`, 10 pièces ; `duel.homestretchStake`, 20, en Dernière Ligne Droite) ou, en Dernière Ligne Droite avec `homestretch.sameSpaceDuel`, arrivée sur une case occupée par un autre joueur actif (**mise libre** saisie dans une modale).
- **Adversaires éligibles** : joueurs non fantômes, avec au moins 1 pièce et sans duel ouvert ; un lanceur sans pièce ou déjà en duel ne défie personne (il en est prévenu en privé ; seule l'absence d'adversaire est annoncée publiquement). Plusieurs adversaires → menu de choix ; case Duel → choix du mini-jeu parmi 3 max (seul `quiz_1v1` existe pour l'instant, sélectionné d'office). Chaque choix expire en 60 s (adversaire au hasard, premier mini-jeu, mise par défaut).
- **Séquestre** : la mise `M` (1 à `min(pièces des deux)`) est prélevée chez les deux joueurs dans la même transaction (pot `2M`). Annonce publique et MP à l'adversaire.
- **Quiz 1v1** (WebApp, lien magique via `/jouer` → « ⚔️ Jouer mon Duel ») : `duel.quizQuestionCount` questions (5), chrono du Grand Quiz, questions archivées. Verdict : bonnes réponses, puis temps cumulé ; égalité parfaite → chacun récupère sa mise. Les questions du prochain samedi, s'il s'agit d'un Grand Quiz, restent réservées : un duel ne se joue en quiz que si le stock couvre `quizQuestionCount` **plus** cette réserve. Sinon → **duel de dés** instantané (1d6 chacun, égalité remboursée) ; le MJ est alerté une seule fois par tour.
- **Anti-esquive** : tant que sa manche n'est pas terminée, un duelliste ne peut pas lancer le dé.
- **Résolution** : dès que les deux manches sont terminées ; sinon à la fin du tour (17h, ouverture du samedi, Marché Noir, `/admin lancer_enigme`) : un seul a joué → il gagne le pot par forfait ; personne → remboursement. Fin de saison : remboursement avant le classement. `/admin annuler_tour` restaure tout le plateau au moment du lancer : tout duel ouvert depuis (quels que soient les duellistes) est annulé, chaque duelliste retrouvant son solde d'avant le séquestre ; l'annulation est refusée si un duel a été réglé depuis (`DUEL_RESOLVED`).

### Objets

| Objet | Prix | Effet |
| :--- | :--- | :--- |
| 🍄 Champignon | 5 | +3 au prochain lancer. |
| 💰 Piège à pièces | 5 | Piège sur la case actuelle (vol de 10 pièces). |
| 🧪 Tuyau | 8 | Téléportation aléatoire sur la boucle principale. |
| 🎲 Dé pipé | 10 | Choix exact du prochain dé (1 à 10). |
| 🎲🎲 Double Dé | 12 | Prochain lancer de 2 à 20. |
| 🔑 Clé | 5 | Ouvre une zone bonus (utilisée automatiquement à l'intersection). |
| 🪞 Miroir | 15 | Échange de position avec un joueur non fantôme au hasard. |
| 🎺 Sifflet | 15 | Déplace l'Étoile. |
| **Dés Spéciaux (drop 15 % cases Bleues)** | | |
| 🎯 Dé 0-1-2 | Drop | Prochain lancer parmi `{0, 1, 2}`. |
| 🎯 Dé 4-5-6 | Drop | Prochain lancer parmi `{4, 5, 6}`. |
| ⚖️ Dé Pair | Drop | Prochain lancer parmi `{2, 4, 6, 8, 10}`. |
| ⚡ Dé Impair | Drop | Prochain lancer parmi `{1, 3, 5, 7, 9}`. |
| **Marché Noir (dimanche)** | | |
| 🎲🎲🎲 Dé Triple | 20 | Prochain lancer de 3 à 30. |
| 🏆 Tuyau Doré | 25 | Téléportation juste avant l'Étoile. |
| 🌟 Piège à Étoile | 30 | Piège qui vole 1 Étoile. |
| 🎁 Packs Promo 1 / 2 | 15 / 25 | Champignon + Tuyau / Dé pipé + Miroir (2 places libres requises). |

Les joueurs de la moitié basse du classement voient plus souvent les objets rares en boutique.

### 🏁 Dernière Ligne Droite (`SeasonConfig.homestretch`)

Les **`turns` derniers tours** de la saison (5 par défaut, réglable de 0 à 10 ; `0` la désactive ; plafonnée à la durée de la saison) : du tour 26 au tour 30 pour une saison de 30 tours. Les effets sont opt-in :

- **Annonce solennelle** dans le salon du plateau au premier tour de la Dernière Ligne Droite (transition de 17h, ouverture du Marché Noir ou `/admin lancer_enigme`), une seule fois par saison. Elle ne liste que les effets activés. Si le seuil a été sauté (`/admin tour`), elle a lieu à la transition suivante et annonce les tours réellement restants. Une transition qui clôt la saison (sans énigme ou Marché Noir au dernier tour) n'ouvre jamais la Dernière Ligne Droite : aucun coup de pouce n'est versé.
- `doubleBlueRed` (défaut : oui) : cases Bleues et Rouges doublées (+6 / -6 par défaut).
- `lastPlaceBonus` (défaut : oui, 10 pièces + objet aléatoire) : coup de pouce **unique**, attribué à l'annonce au(x) joueur(s) actif(s) dernier(s) du classement (Étoiles puis pièces ; tous les ex æquo). Les fantômes en sont exclus et il n'y a pas de « dernier » avec moins de 2 joueurs actifs. L'objet standard aléatoire n'est donné que s'il reste une place dans l'inventaire.
- `blackMarketShop` (défaut : oui) : les objets activés du Marché Noir rejoignent le palier rare des boutiques quotidiennes jusqu'à la fin de la saison. Le dimanche, le Marché Noir reste exclusif.
- `sameSpaceDuel` (défaut : oui, y compris pour une saison en cours dont la config ne contient pas la clé : à désactiver dans le back-office avant le déploiement si le MJ n'en veut pas) : atterrir sur la case d'un autre joueur actif déclenche un **Duel 1v1** à mise libre (voir « Duels 1v1 »). Les cases Duel passent à la mise `duel.homestretchStake`.

Réglable depuis le back-office (Configuration de saison) ; consultable dans `/documentation`.

### Week-end

- **Samedi** (configurable via `SeasonConfig.saturday` et `/admin saturday`) : pas de lancer de dé dès l'ouverture (10h–21h par défaut). Un événement du registre `SaturdayEventRegistry` est sélectionné automatiquement selon la rotation configurée ou un override ponctuel du MJ :
  - **Course de Yoshis (`yoshi_race`) — mode `bets`** (défaut) : paris sur 5 Yoshis (mise de 3 à 30 pièces par défaut, 3 offertes, bornes configurables). À 21h, le pot est partagé entre les parieurs du gagnant au prorata de leur mise ; sinon il est perdu.
  - **Course de Yoshis (`yoshi_race`) — mode `event_ranking`** : participation gratuite (1 Yoshi par joueur actif) ; à 21h, le classement complet des 5 Yoshis est tiré et récompense le podium `[1er, 2e, 3e]` en pièces (15 / 8 / 4 par défaut) et optionnellement une **Étoile ⭐** pour un « Super Samedi ».
  - **Grand Quiz (`quiz_duel`, WebApp lien magique)** : épreuve collective **tous contre tous (FFA)** jouée sur la WebApp entre l'ouverture et la clôture (3 à 15 questions chronométrées par question côté serveur, mêmes questions dans le même ordre pour tous mais choix de réponse mélangés pour chaque joueur, thème libre ou aléatoire ; une question tirée sort du stock et ne revient pas les samedis suivants). Fin de manche : le joueur voit son score, son temps et son rang provisoire (uniquement après avoir terminé). À 21h, classement par bonnes réponses puis temps cumulé le plus court, récompenses du podium `[1er, 2e, 3e]` (+ bonus par bonne réponse et Étoile « Super Samedi » optionnels) ; si la banque QCM est insuffisante à l'ouverture, repli automatique vers la Course de Yoshis avec alerte MJ.
- **Dimanche 11h** : pas d'énigme, plateau ouvert, tour +1, la boutique devient le **Marché Noir**.

### 📅 Saison programmée (#85)

Le MJ peut programmer la prochaine saison (mode, map, variante, règles complètes, date et heure de Paris à la minute), hors saison comme pendant une saison en cours. Une seule programmation est active à la fois.

* **À la programmation** : annonce publique « 📅 La prochaine saison commence le … », sans mention du rôle. Un changement de date ou de mode/map publie un rectificatif, une annulation publie « lancement annulé » ; un changement de règles seul reste silencieux.
* **La veille** (24 h avant) : rappel public avec mention du rôle énigme, une seule fois. Pas de rappel si la programmation est faite moins de 24 h avant.
* **À l'heure dite** : la saison démarre seule, avec le même reset et la même annonce qu'un `/admin start`. Elle reste au tour 0 jusqu'à la prochaine publication d'énigme.
* **Saison encore en cours à l'heure dite** : rien n'est lancé ni arrêté. La programmation passe en échec, le MJ est alerté et les joueurs voient « lancement reporté ».
* **Bot hors ligne à l'heure dite** : lancement au redémarrage si le retard est d'au plus 6 h, sinon échec et alerte MJ.
* Tant qu'une saison est programmée, `/admin start` et le lancement immédiat du back-office sont refusés : la modifier ou l'annuler depuis le back-office.
* **Portail public** : la date, le mode, la map et le nom du preset (ou « Règles personnalisées ») de la prochaine saison sont visibles, jamais le détail des règles.

### Fin de saison (tour 30 ou `/admin stop`)

2 **étoiles bonus** sont tirées parmi 6 catégories (Chance, Malchance, Grand Voyageur, Paresseux, Génie, Acheteur Compulsif) et révélées **une par une** avec suspense avant le podium. Seuls les joueurs **actifs** (non fantômes) ayant un score strictement positif (`> 0`, y compris pour l'Étoile du Paresseux) sont éligibles ; les ex-æquo actifs partagent l'étoile (+1 ⭐ chacun). Podium des joueurs actifs par étoiles puis pièces ; le premier reçoit le rôle Vainqueur.

---

## 🏝️ L'Île aux défis

Course linéaire de 73 cases en 3 zones (Plage, Volcan, Sommet). Pas de pièces, d'étoiles, d'objets ni de week-end spécial.

- **Dé** : 1d6, plus le dé bonus gagné à l'énigme (Or 1-8, Argent 1-3, Bronze/Chocolat 1-2), consommé au lancer. Si le dé bonus égale le dé standard : **double**, un lancer standard gratuit immédiat.
- **Obstacles** (pause de 60 s, accessibles via `/jouer`) :
  - **Portail** (cases 20 et 48) : 4+ sur 1d6 pour l'ouvrir **pour tout le monde** ; sinon le tour s'arrête devant. Expiration = échec.
  - **Cascade** (case 38) : 3+ pour la désactiver pour tous ; sinon chute en case 31 et fin du tour. Expiration = arrêt.
  - **Liane** (cases 12 et 52) : le déplacement repart avec un nouveau jet de 1d6 (les pas restants sont remplacés).
  - **Intersection** (cases 14 et 44) : une chance sur deux de tomber à l'eau (case 10 ou 31, fin du tour). Expiration = chemin de gauche sans risque.
  - **Dragon** (case 73) : arrêt obligatoire ; 1d6 + dé bonus ≥ 6 pour le vaincre. Une attaque par tour ; en cas d'échec, nouvelle attaque au tour suivant.
- **Cases d'arrivée** : Élan (+2 ou +3 cases), Glissade (-2 ou -3), Rocher (tous les joueurs de la zone reculent de 5), Échange (1d6 : échange avec le joueur devant, derrière, le premier ou le dernier).
- **Fin** : la saison se clôture au 17h qui suit la première victoire contre le Dragon (ou au tour 30, ou par `/admin stop`). Les vainqueurs du Dragon et le classement par position sont annoncés.

---

## 👻 Inactivité & fantômes

- Trois tours consécutifs sans jouer : le joueur devient **fantôme** (bloqué, ne regagne plus le droit de jouer, ne peut ni deviner, ni parier, ni être ciblé par Boo ou le Miroir).
- Un déblocage unique par saison via `/jouer` ; le MJ peut aussi réinitialiser un joueur (`/admin reset_cooldown`).
