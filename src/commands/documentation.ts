import { editReply } from '../discord/replies';
import { ChatInputCommandInteraction, EmbedBuilder, SlashCommandBuilder } from 'discord.js';
import { Plateau } from '../db/models';
import {
  formatHour,
  formatMinuteBefore,
  formatWeekday,
  formatWeekdayCapitalized,
  formatWeekdays,
  hintHours,
  resolvePlanning,
  rewardBrackets,
} from '../domain/schedule';
import {
  BONUS_STAR_LABELS,
  EVENT_SPACE_EFFECTS,
  homestretchThreshold,
  resolveAllItems,
  resolveSeasonConfig,
} from '../domain/season-config';

export const data = new SlashCommandBuilder()
  .setName('documentation')
  .setDescription('Affiche les règles complètes et le fonctionnement du jeu.');

export async function execute(interaction: ChatInputCommandInteraction): Promise<void> {
  const plateau = await Plateau.findByPk(1);
  const cfg = resolveSeasonConfig(plateau);
  const planning = resolvePlanning(plateau);
  const rewards = cfg.economy.enigmaRewards;
  const rewardsSlash = rewards.join('/');
  const threshold = homestretchThreshold(cfg);
  const doubledFrom = threshold !== null && cfg.homestretch.doubleBlueRed ? threshold : null;
  const enabledEventEffects = EVENT_SPACE_EFFECTS.filter(e => cfg.eventSpace.enabledEffects.includes(e.id));
  const standardEventLabels = enabledEventEffects.filter(e => e.tier === 'always').map(e => e.label);
  const homestretchEventLabels = threshold === null ? [] : enabledEventEffects.filter(e => e.tier === 'homestretch').map(e => e.label);
  const eventSpaceDoc = standardEventLabels.length + homestretchEventLabels.length === 0
    ? 'aucun effet actif cette saison, la case est neutre.'
    : `roulette tirant un effet parmi : ${standardEventLabels.length ? standardEventLabels.join(', ') : '*aucun effet standard*'}`
      + `${homestretchEventLabels.length ? ` ; dès le tour ${threshold} s'ajoutent : ${homestretchEventLabels.join(', ')}` : ''}.`;
  const bonusNames = cfg.season.enabledBonusStars.map(id => BONUS_STAR_LABELS[id]).join(', ');

  const publishLabel = formatHour(planning.enigma.publishHour);
  const closeLabel = formatHour(planning.enigma.closeHour);
  const [h1, h2, h3] = hintHours(planning);
  const brackets = rewardBrackets(planning);
  const rewardsByBracket = brackets.map(b => `**${rewards[b.index]} pièces** (${b.tranche})`).join(', ');
  const enigmaDaysLabel = formatWeekdays(planning.enigma.days);
  const betDayLabel = formatWeekday(planning.bets.day);
  const betDayCap = formatWeekdayCapitalized(planning.bets.day);
  const betOpenLabel = formatHour(planning.bets.openHour);
  const betCloseLabel = formatHour(planning.bets.closeHour);
  const bmDayLabel = formatWeekday(planning.blackMarket.day);
  const bmDayCap = formatWeekdayCapitalized(planning.blackMarket.day);
  const bmOpenLabel = formatHour(planning.blackMarket.openHour);
  const beforePublishLabel = formatMinuteBefore(planning.enigma.publishHour);

  const allItems = resolveAllItems(cfg).filter(i => i.enabled);
  const normalItems = allItems.filter(i => !i.sundayOnly && !i.dropOnly);
  const sundayItems = allItems.filter(i => i.sundayOnly && !i.dropOnly);
  const specialDiceItems = allItems.filter(i => i.dropOnly);

  const bonusDiceDoc = cfg.events.enigmaBonusDice
    ? ` En plus des pièces, un **2e dé bonus** est offert pour le tour suivant selon ta rapidité : **Dé d'Or (1–10)** (${brackets[0].tranche}), **Dé d'Argent (1–6)** (${brackets[1].tranche}), **Dé de Bronze (1–3)** (${brackets[2].tranche}), aucun sur la dernière tranche (${brackets[3].tranche}) — expiré à ${publishLabel} s'il n'est pas utilisé.`
    : '';

  const embedRegles = new EmbedBuilder()
    .setTitle(`📖 Concept & Règles de base (Preset : ${cfg.preset})`)
    .setColor('#3498db')
    .setDescription(
      `Le but du jeu est de récolter le plus d'**Étoiles ⭐** (les pièces 🪙 servent à départager en cas d'égalité).\n\n`
      + `**1. L'Énigme du jour (${publishLabel}-${closeLabel})**\n`
      + `Les jours d'énigme (${enigmaDaysLabel}), l'énigme est publiée à **${publishLabel}** et reste ouverte jusqu'à **${closeLabel}**. Des indices sont publiés automatiquement à **${formatHour(h1)}**, **${formatHour(h2)}** et **${formatHour(h3)}**. Utilise \`/deviner [mot]\` pour proposer une réponse au MJ. Chaque participation rapporte **1 pièce** (max 3/jour), toutes les 30 minutes. Les récompenses sont dégressives : ${rewardsByBracket}.${bonusDiceDoc} Le plateau est verrouillé pendant l'énigme et rouvre à ${closeLabel} jusqu'à ${publishLabel} le lendemain. Un joueur qui a trouvé ne peut plus deviner.\n\n`
      + `**2. Jouer sur le plateau**\n`
      + `Tu as le droit à **1 lancer de dé par jour**. Le plateau est ouvert de **${closeLabel} à ${beforePublishLabel}** le lendemain. Tu pourras lancer un dé (1 à 10) et avancer sur le plateau. Garde l'œil ouvert, certaines intersections demandent de choisir son chemin !\n\n`
      + `**3. L'Étoile, la Boutique et Boo (Passer devant)**\n`
      + `L'Étoile se trouve sur une case du plateau. Si tu **passes devant** ou t'arrêtes dessus, ton déplacement se met en pause. Tu peux l'acheter pour **${cfg.economy.starPrice} pièces**. Ensuite, tu continues d'avancer. Même chose pour la Boutique ou le fantôme Boo ! Mieux encore : Certaines Zones Bonus sont verrouillées derrière un portail doré (case 46, 55), il te faudra posséder la Clé !\n\n`
      + `**4. Mode Fantôme 👻**\n`
      + `Si tu es inactif pendant **${cfg.season.ghostAfterDays} tours**, tu passes en *Mode Fantôme*. Tu deviens immunisé aux interactions aléatoires et tu es bloqué sur ta case. Tu as un unique Joker pour te réveiller lors de ta prochaine connexion, mais au sommeil suivant, c'est l'élimination définitive !\n\n`
      + `**5. Étoiles Bonus 🌟**\n`
      + `À la fin de la partie (tour ${cfg.season.maxTours}), juste avant l'annonce du podium, **${cfg.season.bonusStarsCount} étoile(s) bonus** sont décernées aléatoirement et révélées une par une parmi ${cfg.season.enabledBonusStars.length} catégorie(s) : ${bonusNames || 'aucune'}. Seuls les joueurs actifs (non fantômes) ayant un score > 0 sont éligibles aux étoiles bonus et au podium ; en cas d'égalité, les ex-æquo actifs partagent l'étoile (+1 ⭐ chacun) !\n\n`
      + `**6. Les Blocs Cachés 🤫**\n`
      + (cfg.events.hiddenBlocks
        ? `Dès le début de la partie, **4 Blocs Cachés** sont répartis furtivement et aléatoirement sur le plateau. Ils sont invisibles ! Si vous atterrissez par chance sur l'une de ces cases, vous révélerez son contenu ! Il y a un bloc avec **1 Étoile**, un bloc avec **20 pièces**, un avec **10 pièces**, et un avec **5 pièces**.`
        : `*Les Blocs Cachés sont désactivés pour cette saison.*`),
    );

  const blueSpecialDoc = cfg.events.specialDice
    ? ` + **15 % de chance** de trouver un **Dé Spécial** (si ton inventaire est plein, tu choisis lequel des ${cfg.economy.inventoryLimit + 1} objets supprimer).`
    : '.';

  const embedCases = new EmbedBuilder()
    .setTitle('🗺️ Les Cases du Plateau')
    .setColor('#2ecc71')
    .setDescription(
      `🟩 **Verte / Départ** : ${cfg.events.miniGames ? 'La case **Verte** déclenche un **mini-jeu interactif** (Les 3 Coffres ou Stop-ou-Encore) ; Départ est neutre.' : 'Case neutre.'}\n`
      + `🟦 **Bleue** : +${cfg.economy.blueCoins} pièces${doubledFrom !== null ? ` (passe à **+${cfg.economy.blueCoins * 2} pièces** dès le tour ${doubledFrom})` : ''}${blueSpecialDoc}\n`
      + `🟥 **Rouge** : -${cfg.economy.redCoins} pièces${doubledFrom !== null ? ` (passe à **-${cfg.economy.redCoins * 2} pièces** dès le tour ${doubledFrom})` : ''}.\n`
      + `🍀 **Chance** : ${cfg.events.miniGames ? '50 % bonus aléatoire (pièces, objet, vol, sac plein) ou 50 % **mini-jeu interactif** (🎁 3 Coffres ou 🎲 Stop-ou-Encore, 60 s).' : 'Bonus aléatoire (pièces, objet, vol, sac plein).'}\n`
      + `🌩️ **Malchance** : Malus aléatoire (perte de pièces, objet, dé limité${cfg.events.bowser ? ', TP Bowser' : ''}).\n`
      + `👻 **Boo** : Permet de voler des pièces (gratuit) ou une Étoile (coûte **${cfg.economy.booStarPrice} pièces**) à un autre joueur. *(Il suffit de passer devant)*\n`
      + `🔥 **Bowser** : ${cfg.events.bowser ? 'Événement catastrophique (perte de moitié des pièces, perte d\'étoile, révolution communiste, etc.). *(Il faut atterrir pile dessus)*' : '*Désactivé pour cette saison.*'}\n`
      + `🎭 **Coup du Sort** : ${cfg.events.coupDuSort ? 'Événement global aléatoire (échange de places, loterie, duel de dés, etc.).' : '*Désactivé pour cette saison.*'}\n`
      + `🎡 **Événement** *(sur certains plateaux)* : ${eventSpaceDoc}\n`
      + `🛒 **Boutique** : Permet d'acheter des objets avec tes pièces. *(Fermée lors du tour ${cfg.season.maxTours})*\n`
      + `⚔️ **Duel** *(sur certains plateaux)* : défie un joueur actif en **Duel 1v1** (Quiz sur la WebApp) ; mise de **${cfg.duel.defaultStake} pièces**${threshold !== null ? ` (**${cfg.duel.homestretchStake}** en Dernière Ligne Droite)` : ''} chacun, plafonnée au solde du moins riche. Les mises sont prélevées dès le défi ; le vainqueur rafle le pot, égalité = remboursement. Tant que ta manche n'est pas jouée, ton lancer de dé est bloqué ; à la fin du tour, celui qui n'a pas joué perd par forfait (personne n'a joué = remboursement).`,
    );

  const normalLines = normalItems.map(i => `${i.name} (**${i.price}p**) : ${i.description}`).join('\n') || '*Aucun objet en boutique normale.*';
  const sundayLines = sundayItems.map(i => `${i.name} (**${i.price}p**) : ${i.description}`).join('\n') || '*Aucun objet au Marché Noir.*';
  const specialDiceLines = specialDiceItems.map(i => `${i.name} : ${i.description}`).join('\n');

  const embedObjets = new EmbedBuilder()
    .setTitle('🎒 Les Objets actifs')
    .setColor('#e67e22')
    .setDescription(
      `Tu peux avoir maximum **${cfg.economy.inventoryLimit} objet(s)** dans ton inventaire. Tu peux en utiliser un avant de lancer ton dé.\n\n`
      + `${normalLines}\n\n`
      + (cfg.events.specialDice && specialDiceLines
        ? `*Dés Spéciaux (drop 15 % sur cases Bleues) :*\n${specialDiceLines}\n\n`
        : '')
      + (cfg.events.sundayBlackMarket
        ? `*Objets exclusifs du Marché Noir (${bmDayCap}) :*\n${sundayLines}`
        : '*Le Marché Noir est désactivé pour cette saison.*'),
    );

  const homestretchEffects = [
    cfg.homestretch.doubleBlueRed ? 'cases Bleues et Rouges doublées' : null,
    cfg.homestretch.blackMarketShop ? 'objets du Marché Noir ajoutés aux boutiques' : null,
    cfg.homestretch.sameSpaceDuel ? 'atterrir sur la case d’un autre joueur déclenche un Duel 1v1 à mise libre' : null,
    cfg.homestretch.lastPlaceBonus.enabled
      ? `coup de pouce unique pour le(s) dernier(s) du classement (+${cfg.homestretch.lastPlaceBonus.pieces} pièces${cfg.homestretch.lastPlaceBonus.giveRandomItem ? ' et un objet aléatoire' : ''})`
      : null,
  ].filter((effect): effect is string => effect !== null);
  const homestretchDoc = threshold === null
    ? '*Désactivée pour cette saison.*'
    : `Du tour **${threshold}** au tour **${cfg.season.maxTours}**, annoncée solennellement au premier tour : ${homestretchEffects.length ? homestretchEffects.join(', ') : 'aucun effet spécial'}.`;

  const embedEvents = new EmbedBuilder()
    .setTitle('📅 Événements Spéciaux')
    .setColor('#9b59b6')
    .setDescription(
      `🧩 **Jours d'énigme (${enigmaDaysLabel}) — Énigme**\n`
      + `L'énigme est publiée à **${publishLabel}** avec des indices à **${formatHour(h1)}**, **${formatHour(h2)}** et **${formatHour(h3)}**. Le plateau est verrouillé de ${publishLabel} à ${closeLabel}. À **${closeLabel}**, l'énigme se clôture et le plateau rouvre jusqu'à ${publishLabel} le lendemain. Les récompenses dépendent de l'heure de la bonne réponse (${rewardsSlash} pièces).\n\n`
      + `🎰 **${betDayCap} (Événement du Samedi : ${betOpenLabel}-${betCloseLabel})**\n`
      + (cfg.events.saturdayBets
        ? `Le ${betDayLabel}, il n'y a pas d'énigme ni de lancer de dé dès ${betOpenLabel}. À la place, un événement spécial est lancé jusqu'à ${betCloseLabel} (rotation active : \`${cfg.saturday.rotation.join(' → ')}\`). En mode Course de Yoshis, tu peux parier tes pièces sur un Yoshi (système prédictions Twitch) ou participer gratuitement en mode Classement (pièces et/ou Étoile en Super Samedi).\n\n`
        : `*Les événements du ${betDayLabel} sont désactivés pour cette saison.*\n\n`)
      + `🏴‍☠️ **${bmDayCap} (Marché Noir dès ${bmOpenLabel})**\n`
      + (cfg.events.sundayBlackMarket
        ? `Le ${bmDayLabel}, il n'y a pas d'énigme. La boutique classique est remplacée par le Marché Noir avec des objets exclusifs.`
        : `*Le Marché Noir du ${bmDayLabel} est désactivé pour cette saison.*`)
      + `\n\n🏁 **Dernière Ligne Droite**\n`
      + homestretchDoc,
    );

  const embedCommands = new EmbedBuilder()
    .setTitle('💻 Commandes Utilisateurs')
    .setColor('#f1c40f')
    .setDescription(
      `Voici la liste des commandes que tu peux utiliser pour jouer !\n\n`
      + `**\`/jouer\`**\n`
      + `Ouvre ton menu privé (éphémère). C'est depuis ce menu que tu peux lancer ton dé, voir ton inventaire, utiliser un objet, voir le plateau de près et ton classement ! C'est la commande principale du jeu.\n\n`
      + `**\`/deviner [réponse]\`**\n`
      + `Sers-toi de cette commande pour répondre à l'énigme du jour ! Chaque tentative te rapporte 1 pièce de participation (max **3 / jour**). Tu peux proposer un mot toutes les 30 minutes. Les récompenses diminuent au fil de la soirée (${rewardsSlash} pièces selon la tranche horaire).\n\n`
      + `**\`/stats\`**\n`
      + `Affiche le classement de la saison : pièces, étoiles, position sur le plateau et inventaire de chaque joueur.\n\n`
      + `**\`/plateau\`**\n`
      + `Affiche la carte complète du plateau (navigation par zone sur l'Île aux défis).\n\n`
      + `**\`/hall_of_fame [saison]\`**\n`
      + `Affiche le palmarès cumulé des saisons passées ou le classement détaillé d'une saison archivée.\n\n`
      + `**\`/settings\`**\n`
      + `Ouvre le panneau interactif pour activer ou désactiver tes rappels automatiques en MP (délai \`/deviner\`, fin de tour et ouverture du plateau à ${closeLabel}).\n\n`
      + `**\`/documentation\`**\n`
      + `Affiche ce message avec toutes les règles et le planning effectifs de la saison en cours !`,
    );

  await editReply(interaction, { embeds: [embedRegles, embedCases, embedObjets, embedEvents, embedCommands] });
}
