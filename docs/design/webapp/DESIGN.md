# 🎨 Design de la WebApp compagnon — « Salle des scores »

Référence visuelle validée pour la WebApp de l'issue #7 (portail joueurs, back-office MJ / Concepteurs, mini-jeux par lien magique) et pour les issues qui en dépendent (#25 Motus, #50 Duel de Quiz, #51 Blind Test, #66 énigmes en images, #67 quiz tous contre tous, #69 écran Nouvelle saison).

> **Pour un agent qui implémente** : ce document fait foi. Les captures (`captures/`) montrent le rendu attendu ; les sources (`screens/*.dc.html`) donnent les valeurs exactes (couleurs, tailles, espacements) en HTML à styles en ligne. Les données affichées (pseudos, scores, dates) sont des **exemples** : elles viennent de l'API interne du bot en production.

---

## 1. Direction artistique

Une salle des scores la nuit : la lisibilité d'un scoreboard e-sport (gros chiffres condensés, classement vivant) avec le calme d'un observatoire (fond nuit bleutée, traits fins). **Une seule identité**, indépendante des maps ; chaque mode de jeu n'apporte qu'une couleur d'accent.

- **Le classement est la star** de chaque écran joueur.
- **L'or est réservé aux Étoiles** (et au podium). Jamais pour un bouton ou une décoration.
- **Le cyan signale ce qui est vivant ou cliquable** (actions principales, comptes à rebours, éléments en cours).
- **Ton** : complice, tutoiement (« Ton tour, ton dé », « Bien joué, Lumen. »).
- **Pas de mascotte**. Logo : un dé dont l'unique point forme celui du point d'interrogation, en or.
- **Pas d'emoji** dans l'interface : icônes SVG au trait.

## 2. Tokens

### Couleurs

| Rôle | Nom | Hex |
|---|---|---|
| Fond | Nuit | `#0A0D14` |
| Surface (cartes) | Tableau | `#11161F` |
| Surface relevée / barres | — | `#0D1119`, `#171D29` |
| Traits | Trait | `#232B3A` (séparateurs internes `#1A202C`, bordures de champs `#2E3849`) |
| Texte | Craie | `#E8ECF4` |
| Texte secondaire | — | `#A3ADBF` |
| Texte tertiaire / labels | — | `#8A94A8` |
| Accent action / live | Signal | `#45C8FF` (texte posé dessus : `#04121A`) |
| Étoiles, podium | Étoile | `#F4C152` (2e : `#D5DBE6`, 3e : `#E0A273`) |
| Succès | — | `#3DD68C` |
| Vigilance | — | `#FFB547` |
| Alerte / en direct | — | `#FF6B6B` (texte : `#FF8A8A`) |
| Accent mode Mario Party | — | `#B48CFF` |
| Accent mode Île aux défis | — | `#4FE0B0` |

Fonds teintés récurrents : carte « or » `#16130C` + bordure `#4A3B1A` ; carte « vigilance » `#17130B` + `#5A4318` ; carte « live » `#0E1B25` + `#1F4A5E` ; carte « danger » `#160E10` + `#6A3030`. Puces de statut : fond de la couleur à 12 % d'opacité.

**Nouveau mode de jeu** : ajouter une seule couleur d'accent (badge du mode, barre des tours). Ne jamais créer un thème par mode ou par map.

### Typographie

Polices Google Fonts (OFL-1.1) **auto-hébergées** dans la WebApp via les paquets `@fontsource/*` et `next/font/local` (`web/src/app/layout.tsx`) : le build ne contacte jamais Google Fonts. Les maquettes HTML de `screens/` les chargent encore depuis Google, ce qui est sans incidence sur l'application.

| Usage | Police | Graisses |
|---|---|---|
| Chiffres, rangs, titres (capitales) | **Barlow Condensed** | 600–700 |
| Texte courant, interface | **Inter** | 400–600 |
| Comptes à rebours, horaires, codes | **JetBrains Mono** | 500–700 |

Labels : 11 px, 600, capitales, interlettrage `.14em`, couleur `#8A94A8`.

### Formes

- Rayons : cartes 14–18 px, boutons et champs 10–12 px, puces 999 px.
- Cibles tactiles ≥ 44 px (boutons principaux 44–52 px de haut).
- Contraste texte ≥ 4.5:1 sur les fonds ci-dessus.

## 3. Composants clés

- **Ligne de classement** : rang en Barlow (or / argent / bronze pour le top 3), avatar Discord rond (anneau or pour le 1er ; anneau en pointillés pour un fantôme), pseudo, statut du jour, évolution « ▲ 2 depuis hier », Étoiles en or, pièces en blanc. Le 1er a un léger dégradé or en fond. Les **fantômes** sont regroupés sous « Fantômes · hors podium ».
- **Statuts** : « A joué » (vert), « À jouer » (cyan), « Fantôme » (pointillés gris), « En direct » (rouge).
- **Compte à rebours** : JetBrains Mono, cyan, très grand.
- **Barre des tours** : 30 segments, couleur d'accent du mode pour les tours passés, blanc pour le tour courant.
- **Back-office desktop** : menu latéral (Supervision, Banque d'énigmes, Configuration de saison, Événements du samedi, Nouvelle saison), qui passe au-dessus du contenu sur petit écran.
- **Back-office mobile** : barre d'onglets en bas (Supervision, Énigmes, Saison, Samedi) ; vue Concepteur : Propositions, Nouvelle, Portail.

## 4. Règles de mise en page

- **Mobile d'abord** pour le portail et les mini-jeux (390 px de large) ; le back-office est d'abord desktop mais a une version mobile complète.
- **Back-office mobile et mini-jeux : pas de scroll vertical**. Tout tient dans un écran de téléphone (390×844) ; ce qui déborde passe en **carrousel horizontal**, en **onglets** ou en **étapes**.
- Pages joueurs mobiles (portail, Hall of Fame, fiche) : pages de lecture, le scroll vertical y est normal.
- Desktop : contenu centré, largeur max 1200–1280 px ; écrans de mini-jeux et de résultat en 1440×900 sans scroll.

## 5. Règles produit visibles dans les maquettes

- **Île aux défis** : l'objectif affiché en premier est la **distance au Dragon** ; la limite de tours n'est qu'un filet (« arrêt au tour 30 si le Dragon tient encore »).
- **Liens magiques** : un lien expiré affiche « Lien expiré · 410 » et explique comment en obtenir un nouveau ; le texte dépend du jeu.
- **Duel de Quiz** : le score de l'adversaire reste caché jusqu'au verdict de 21:00. **Quiz tous contre tous** : rang provisoire visible seulement après sa propre manche.
- **Blind Test** : énigme du jour à paliers 1 s / 3 s / 5 s (10 / 7 / 4 pièces), chaque erreur débloque le palier suivant.
- **Énigmes en images** (#66) : silhouette fournie par le MJ + image originale révélée à 21:00 ; 4 images révélées une par indice dans une grille 2×2.
- **Nouvelle saison** (#69) : lancement **verrouillé** tant qu'une saison est en cours (#68).
- **Concepteurs** : ils ne voient pas les écrans réservés au MJ (masqués, pas grisés) et ne programment pas de date.
- **Zéro spoil** : aucune réponse, aucun indice futur, aucun nom de fichier média côté joueur.

## 6. Inventaire des écrans

Chaque écran existe dans son état par défaut ; certains déclarent des **variantes** (capturées aussi) : `moment` (énigme en cours / plateau ouvert / samedi) sur le portail mobile, `etat` sur les états d'erreur et la connexion, `jeu` sur le lien expiré, `saisonEnCours` sur Nouvelle saison.
Les écrans marqués « interactif » ont d'autres états accessibles en cliquant (étapes de l'éditeur, de la Nouvelle saison, onglets de la configuration, parties de Motus / Blind Test / Quiz) : seul leur état initial est capturé, le reste se lit dans la source.

### Identité

| Écran | Taille | Source | Captures |
|---|---|---|---|
| Identité — Salle des scores | 1440×1780 | [`Main.dc.html`](screens/Main.dc.html) | [défaut](captures/Main.png) |

### Portail joueurs

| Écran | Taille | Source | Captures |
|---|---|---|---|
| Portail — Saison en cours (mobile) | 390×2160 · interactif | [`Portail-mobile.dc.html`](screens/Portail-mobile.dc.html) | [plateau](captures/Portail-mobile--plateau.png) · [samedi](captures/Portail-mobile--samedi.png) · [défaut](captures/Portail-mobile.png) |
| Portail — Saison en cours (desktop) | 1440×1560 (page fluide) | [`Portail-desktop.dc.html`](screens/Portail-desktop.dc.html) | [défaut](captures/Portail-desktop.png) |
| Hall of Fame (mobile) | 390×2000 | [`HallOfFame-mobile.dc.html`](screens/HallOfFame-mobile.dc.html) | [défaut](captures/HallOfFame-mobile.png) |
| Hall of Fame (desktop) | 1440×1640 (page fluide) | [`HallOfFame-desktop.dc.html`](screens/HallOfFame-desktop.dc.html) | [défaut](captures/HallOfFame-desktop.png) |
| Fiche joueur (mobile) | 390×1720 | [`FicheJoueur-mobile.dc.html`](screens/FicheJoueur-mobile.dc.html) | [défaut](captures/FicheJoueur-mobile.png) |
| Fiche joueur (desktop) | 1440×1500 (page fluide) | [`FicheJoueur-desktop.dc.html`](screens/FicheJoueur-desktop.dc.html) | [défaut](captures/FicheJoueur-desktop.png) |
| Portail — variante Île aux défis (mobile) | 390×2000 | [`Portail-ile-mobile.dc.html`](screens/Portail-ile-mobile.dc.html) | [défaut](captures/Portail-ile-mobile.png) |
| Portail — variante Île aux défis (desktop) | 1440×1500 (page fluide) | [`Portail-ile-desktop.dc.html`](screens/Portail-ile-desktop.dc.html) | [défaut](captures/Portail-ile-desktop.png) |

### Mini-jeu (lien magique)

| Écran | Taille | Source | Captures |
|---|---|---|---|
| Motus — partie en cours | 390×844 · interactif | [`Motus-mobile.dc.html`](screens/Motus-mobile.dc.html) | [défaut](captures/Motus-mobile.png) |
| Motus — résultat | 390×844 | [`Motus-resultat.dc.html`](screens/Motus-resultat.dc.html) | [défaut](captures/Motus-resultat.png) |
| Lien magique expiré | 390×844 | [`Lien-expire.dc.html`](screens/Lien-expire.dc.html) | [blind_test](captures/Lien-expire--blind_test.png) · [défaut](captures/Lien-expire.png) |
| Motus (desktop) | 1440×900 (page fluide) · interactif | [`Motus-desktop.dc.html`](screens/Motus-desktop.dc.html) | [défaut](captures/Motus-desktop.png) |
| Motus — résultat (desktop) | 1440×900 (page fluide) | [`Motus-resultat-desktop.dc.html`](screens/Motus-resultat-desktop.dc.html) | [défaut](captures/Motus-resultat-desktop.png) |
| Lien magique expiré (desktop) | 1440×900 (page fluide) | [`Lien-expire-desktop.dc.html`](screens/Lien-expire-desktop.dc.html) | [défaut](captures/Lien-expire-desktop.png) |
| Blind Test — paliers 1 s / 3 s / 5 s | 390×844 · interactif | [`BlindTest-mobile.dc.html`](screens/BlindTest-mobile.dc.html) | [défaut](captures/BlindTest-mobile.png) |
| Blind Test — résultat | 390×844 | [`BlindTest-resultat.dc.html`](screens/BlindTest-resultat.dc.html) | [défaut](captures/BlindTest-resultat.png) |
| Blind Test (desktop) | 1440×900 (page fluide) · interactif | [`BlindTest-desktop.dc.html`](screens/BlindTest-desktop.dc.html) | [défaut](captures/BlindTest-desktop.png) |
| Blind Test — résultat (desktop) | 1440×900 (page fluide) | [`BlindTest-resultat-desktop.dc.html`](screens/BlindTest-resultat-desktop.dc.html) | [défaut](captures/BlindTest-resultat-desktop.png) |
| Duel de Quiz — question en cours | 390×844 · interactif | [`QuizDuel-mobile.dc.html`](screens/QuizDuel-mobile.dc.html) | [défaut](captures/QuizDuel-mobile.png) |
| Duel de Quiz — fin de manche | 390×844 | [`QuizDuel-fin.dc.html`](screens/QuizDuel-fin.dc.html) | [défaut](captures/QuizDuel-fin.png) |
| Quiz tous contre tous — fin de manche | 390×844 | [`QuizArene-fin.dc.html`](screens/QuizArene-fin.dc.html) | [défaut](captures/QuizArene-fin.png) |
| Duel de Quiz (desktop) | 1440×900 (page fluide) · interactif | [`QuizDuel-desktop.dc.html`](screens/QuizDuel-desktop.dc.html) | [défaut](captures/QuizDuel-desktop.png) |
| Duel de Quiz — fin de manche (desktop) | 1440×900 (page fluide) | [`QuizDuel-fin-desktop.dc.html`](screens/QuizDuel-fin-desktop.dc.html) | [défaut](captures/QuizDuel-fin-desktop.png) |
| Quiz tous contre tous — fin (desktop) | 1440×900 (page fluide) | [`QuizArene-fin-desktop.dc.html`](screens/QuizArene-fin-desktop.dc.html) | [défaut](captures/QuizArene-fin-desktop.png) |

### Back-office MJ

| Écran | Taille | Source | Captures |
|---|---|---|---|
| Back-office — Supervision | 1440×1180 (page fluide) | [`BO-Accueil.dc.html`](screens/BO-Accueil.dc.html) | [défaut](captures/BO-Accueil.png) |
| Back-office — Banque d'énigmes | 1440×1260 (page fluide) | [`BO-Enigmes.dc.html`](screens/BO-Enigmes.dc.html) | [défaut](captures/BO-Enigmes.png) |
| Back-office — Éditeur d'énigme | 1440×1220 (page fluide) · interactif | [`BO-EnigmeEditeur.dc.html`](screens/BO-EnigmeEditeur.dc.html) | [défaut](captures/BO-EnigmeEditeur.png) |
| Back-office — Configuration de saison | 1440×1560 (page fluide) · interactif | [`BO-SeasonConfig.dc.html`](screens/BO-SeasonConfig.dc.html) | [défaut](captures/BO-SeasonConfig.png) |
| Back-office — Événements du samedi | 1440×1180 (page fluide) | [`BO-Samedi.dc.html`](screens/BO-Samedi.dc.html) | [défaut](captures/BO-Samedi.png) |
| Back-office — Connexion Discord | 1440×900 (page fluide) | [`BO-Connexion.dc.html`](screens/BO-Connexion.dc.html) | [acces_refuse](captures/BO-Connexion--acces_refuse.png) · [défaut](captures/BO-Connexion.png) |
| Back-office — Vue Concepteur | 1440×1200 (page fluide) | [`BO-Concepteur.dc.html`](screens/BO-Concepteur.dc.html) | [défaut](captures/BO-Concepteur.png) |
| Back-office — Nouvelle saison (mode, map, règles) | 1440×900 (page fluide) · interactif | [`BO-NouvelleSaison.dc.html`](screens/BO-NouvelleSaison.dc.html) | [false](captures/BO-NouvelleSaison--false.png) · [défaut](captures/BO-NouvelleSaison.png) |
| Back-office — Connexion (mobile) | 390×844 | [`BO-Connexion-mobile.dc.html`](screens/BO-Connexion-mobile.dc.html) | [défaut](captures/BO-Connexion-mobile.png) |
| Back-office — Supervision (mobile) | 390×844 | [`BO-Accueil-mobile.dc.html`](screens/BO-Accueil-mobile.dc.html) | [défaut](captures/BO-Accueil-mobile.png) |
| Back-office — Banque d'énigmes (mobile) | 390×844 · interactif | [`BO-Enigmes-mobile.dc.html`](screens/BO-Enigmes-mobile.dc.html) | [défaut](captures/BO-Enigmes-mobile.png) |
| Back-office — Éditeur d'énigme (mobile) | 390×844 · interactif | [`BO-EnigmeEditeur-mobile.dc.html`](screens/BO-EnigmeEditeur-mobile.dc.html) | [défaut](captures/BO-EnigmeEditeur-mobile.png) |
| Back-office — Configuration de saison (mobile) | 390×844 · interactif | [`BO-SeasonConfig-mobile.dc.html`](screens/BO-SeasonConfig-mobile.dc.html) | [défaut](captures/BO-SeasonConfig-mobile.png) |
| Back-office — Événements du samedi (mobile) | 390×844 | [`BO-Samedi-mobile.dc.html`](screens/BO-Samedi-mobile.dc.html) | [défaut](captures/BO-Samedi-mobile.png) |
| Back-office — Vue Concepteur (mobile) | 390×844 | [`BO-Concepteur-mobile.dc.html`](screens/BO-Concepteur-mobile.dc.html) | [défaut](captures/BO-Concepteur-mobile.png) |
| Back-office — Nouvelle saison (mobile) | 390×844 · interactif | [`BO-NouvelleSaison-mobile.dc.html`](screens/BO-NouvelleSaison-mobile.dc.html) | [défaut](captures/BO-NouvelleSaison-mobile.png) |

### États & erreurs

| Écran | Taille | Source | Captures |
|---|---|---|---|
| États — pas de saison, bot hors ligne, introuvable (mobile) | 390×844 | [`Etats-mobile.dc.html`](screens/Etats-mobile.dc.html) | [hors_ligne](captures/Etats-mobile--hors_ligne.png) · [introuvable](captures/Etats-mobile--introuvable.png) · [défaut](captures/Etats-mobile.png) |
| États — pas de saison, bot hors ligne, introuvable (desktop) | 1440×900 (page fluide) | [`Etats-desktop.dc.html`](screens/Etats-desktop.dc.html) | [hors_ligne](captures/Etats-desktop--hors_ligne.png) · [introuvable](captures/Etats-desktop--introuvable.png) · [défaut](captures/Etats-desktop.png) |

## 7. Lire les sources `.dc.html`

- Chaque fichier est un écran autonome : le balisage est dans `<x-dc>`, les styles sont **en ligne** (valeurs exactes à reprendre en Tailwind), les polices sont chargées dans `<helmet>`.
- `{{ nom }}` est une valeur calculée par la classe `Component` en bas du fichier (`renderVals()`), qui contient aussi les données d'exemple et la logique d'état des écrans interactifs.
- `<sc-for list="…" as="…">` répète un bloc, `<sc-if value="…">` l'affiche sous condition.
- Les images `/_blob/e2e8cf060ac55990d4556557d4cb9fb5` correspondent à `src/gamemodes/mario_party/maps/night_sky/plateau.png` (aperçu du plateau Night Sky). La map de l'Île est dessinée en schéma (Plage / Volcan / Sommet), car ses images actuelles sont des copies de Night Sky.
- Ces fichiers ne s'ouvrent pas seuls dans un navigateur (ils dépendent du moteur de l'outil de design) : utiliser les captures pour le rendu.
- `screens/canvas.json` donne le titre, la taille et la page de chaque écran.
