import { editReply } from '../discord/replies';
import { ChatInputCommandInteraction, EmbedBuilder, SlashCommandBuilder } from 'discord.js';
import { Plateau } from '../db/models';
import {
  BONUS_STAR_LABELS,
  lastTurnsThreshold,
  resolveAllItems,
  resolveSeasonConfig,
} from '../domain/season-config';

export const data = new SlashCommandBuilder()
  .setName('documentation')
  .setDescription('Affiche les règles complètes et le fonctionnement du jeu.');

export async function execute(interaction: ChatInputCommandInteraction): Promise<void> {
  const plateau = await Plateau.findByPk(1);
  const cfg = resolveSeasonConfig(plateau);
  const [r1, r2, r3, r4] = cfg.economy.enigmaRewards;
  const rewardsSlash = `${r1}/${r2}/${r3}/${r4}`;
  const threshold = lastTurnsThreshold(cfg.season.maxTours);
  const bonusNames = cfg.season.enabledBonusStars.map(id => BONUS_STAR_LABELS[id]).join(', ');

  const allItems = resolveAllItems(cfg).filter(i => i.enabled);
  const normalItems = allItems.filter(i => !i.sundayOnly);
  const sundayItems = allItems.filter(i => i.sundayOnly);

  const embedRegles = new EmbedBuilder()
    .setTitle(`📖 Concept & Règles de base (Preset : ${cfg.preset})`)
    .setColor('#3498db')
    .setDescription(
      `Le but du jeu est de récolter le plus d'**Étoiles ⭐** (les pièces 🪙 servent à départager en cas d'égalité).\n\n`
      + `**1. L'Énigme du jour (17h-21h)**\n`
      + `En semaine, l'énigme est publiée à **17h** et reste ouverte jusqu'à **21h**. Des indices sont publiés automatiquement à **18h**, **19h** et **20h**. Utilise \`/deviner [mot]\` pour proposer une réponse au MJ. Chaque participation rapporte **1 pièce** (max 3/jour), toutes les 30 minutes. Les récompenses sont dégressives : **${r1} pièces** (17h-18h), **${r2} pièces** (18h-19h), **${r3} pièces** (19h-20h), **${r4} pièces** (20h-21h). Le plateau est verrouillé pendant l'énigme et rouvre à 21h jusqu'à 17h le lendemain. Un joueur qui a trouvé ne peut plus deviner.\n\n`
      + `**2. Jouer sur le plateau**\n`
      + `Tu as le droit à **1 lancer de dé par jour**. Le plateau est ouvert de **21h à 16h59** le lendemain. Tu pourras lancer un dé (1 à 10) et avancer sur le plateau. Garde l'œil ouvert, certaines intersections demandent de choisir son chemin !\n\n`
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

  const embedCases = new EmbedBuilder()
    .setTitle('🗺️ Les Cases du Plateau')
    .setColor('#2ecc71')
    .setDescription(
      `🟩 **Verte / Départ** : Case neutre.\n`
      + `🟦 **Bleue** : +${cfg.economy.blueCoins} pièces (passe à **+${cfg.economy.blueCoins * 2} pièces** dès le tour ${threshold}).\n`
      + `🟥 **Rouge** : -${cfg.economy.redCoins} pièces (passe à **-${cfg.economy.redCoins * 2} pièces** dès le tour ${threshold}).\n`
      + `🍀 **Chance** : Bonus aléatoire (pièces, objet, vol, sac plein).\n`
      + `🌩️ **Malchance** : Malus aléatoire (perte de pièces, objet, dé limité${cfg.events.bowser ? ', TP Bowser' : ''}).\n`
      + `👻 **Boo** : Permet de voler des pièces (gratuit) ou une Étoile (coûte **${cfg.economy.booStarPrice} pièces**) à un autre joueur. *(Il suffit de passer devant)*\n`
      + `🔥 **Bowser** : ${cfg.events.bowser ? 'Événement catastrophique (perte de moitié des pièces, perte d\'étoile, révolution communiste, etc.). *(Il faut atterrir pile dessus)*' : '*Désactivé pour cette saison.*'}\n`
      + `🎭 **Coup du Sort** : ${cfg.events.coupDuSort ? 'Événement global aléatoire (échange de places, loterie, duel de dés, etc.).' : '*Désactivé pour cette saison.*'}\n`
      + `🛒 **Boutique** : Permet d'acheter des objets avec tes pièces. *(Fermée lors du tour ${cfg.season.maxTours})*`,
    );

  const normalLines = normalItems.map(i => `${i.name} (**${i.price}p**) : ${i.description}`).join('\n') || '*Aucun objet en boutique normale.*';
  const sundayLines = sundayItems.map(i => `${i.name} (**${i.price}p**) : ${i.description}`).join('\n') || '*Aucun objet au Marché Noir.*';

  const embedObjets = new EmbedBuilder()
    .setTitle('🎒 Les Objets actifs')
    .setColor('#e67e22')
    .setDescription(
      `Tu peux avoir maximum **${cfg.economy.inventoryLimit} objet(s)** dans ton inventaire. Tu peux en utiliser un avant de lancer ton dé.\n\n`
      + `${normalLines}\n\n`
      + (cfg.events.sundayBlackMarket
        ? `*Objets exclusifs du Marché Noir (Dimanche) :*\n${sundayLines}`
        : '*Le Marché Noir du dimanche est désactivé pour cette saison.*'),
    );

  const embedEvents = new EmbedBuilder()
    .setTitle('📅 Événements Spéciaux')
    .setColor('#9b59b6')
    .setDescription(
      `🧩 **En semaine (Lun-Ven) — Énigme**\n`
      + `L'énigme est publiée à **17h** avec des indices à **18h**, **19h** et **20h**. Le plateau est verrouillé de 17h à 21h. À **21h**, l'énigme se clôture et le plateau rouvre jusqu'à 17h le lendemain. Les récompenses dépendent de l'heure de la bonne réponse (${rewardsSlash} pièces).\n\n`
      + `🎰 **Samedi (Les Paris)**\n`
      + (cfg.events.saturdayBets
        ? `Le samedi, il n'y a pas d'énigme ni de lancer de dé. À la place, tu peux parier tes pièces sur une course de Yoshis ! Le système fonctionne comme les prédictions Twitch : tu mises sur un Yoshi, et si ton Yoshi gagne, tu remportes une part du pot total proportionnelle à ta mise. (Mise max : 30 pièces. Un ticket gratuit de 3 pièces est offert à tous !)\n\n`
        : `*Les paris du samedi sont désactivés pour cette saison.*\n\n`)
      + `🏴‍☠️ **Dimanche (Marché Noir)**\n`
      + (cfg.events.sundayBlackMarket
        ? `Le dimanche, il n'y a pas d'énigme. La boutique classique est remplacée par le Marché Noir avec des objets exclusifs.`
        : `*Le Marché Noir du dimanche est désactivé pour cette saison.*`),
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
      + `Active ou désactive tes rappels automatiques en MP.\n\n`
      + `**\`/documentation\`**\n`
      + `Affiche ce message avec toutes les règles effectives de la saison en cours !`,
    );

  await editReply(interaction, { embeds: [embedRegles, embedCases, embedObjets, embedEvents, embedCommands] });
}
