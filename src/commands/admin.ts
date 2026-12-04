import { editReply } from '../discord/replies';
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, ChatInputCommandInteraction, EmbedBuilder, ModalBuilder, PermissionFlagsBits, SlashCommandBuilder, SlashCommandIntegerOption, SlashCommandStringOption, StringSelectMenuBuilder, TextInputBuilder, TextInputStyle } from 'discord.js';
import { Joueur, Plateau } from '../db/models';
import {
  DEFAULT_PLANNING,
  GamePlanning,
  GamePlanningInput,
  formatHour,
  formatWeekday,
  formatWeekdayCapitalized,
  formatWeekdays,
  hintHours,
  isBlackMarketDay,
  nextPublication,
  parseHintOffsetsInput,
  parseWeekdaysInput,
  resolvePlanning,
  rewardBrackets,
} from '../domain/schedule';
import {
  BONUS_STAR_LABELS,
  EventRules,
  SEASON_PRESET_LIST,
  SeasonConfig,
  isBuiltinPreset,
  resolveAllItems,
  resolveSeasonConfig,
} from '../domain/season-config';
import { GameRuleError, JsonObject } from '../domain/types';
import { MAX_TEXTE_ENONCE_LENGTH } from '../enigmas/formats/texte';
import { endSeason } from '../game/endgame';
import { announceHomestretch, applyPlanningUpdate, handleSaturday10hBets, handleSunday11hBlackMarket } from '../game/cron';
import { getActiveMode, getAllModes } from '../gamemodes/registry';
import { validateYoshiRaceConfig } from '../saturday/events/yoshi-race';
import { getSaturdayEvent, listSaturdayEvents } from '../saturday/registry';
import * as adminService from '../services/admin';
import * as enigmaService from '../services/enigma';
import * as saturdayService from '../services/saturday';
import { isSaturdayBeforeBetsEnd } from '../services/season';
import { announce } from '../discord/channels';
import { withStartForce } from '../discord/custom-ids';
import { clearPendingTimer } from '../discord/pending-timers';
import { gameNow } from '../utils/clock';
import { formatParisDateTime } from '../utils/time';
import { ScheduledSeasonView, getScheduledSeason } from '../services/season-schedule';
import { announceDuelResolutions } from '../gamemodes/mario_party/duel-discord';
import config = require('../config');

const WEEKDAY_CHOICES = [0, 1, 2, 3, 4, 5, 6].map(value => ({ name: formatWeekdayCapitalized(value), value }));
const dayOption = (option: SlashCommandIntegerOption, name: string, description: string) =>
  option.setName(name).setDescription(description).addChoices(...WEEKDAY_CHOICES);
const hourOption = (option: SlashCommandIntegerOption, name: string, description: string) =>
  option.setName(name).setDescription(description).setMinValue(0).setMaxValue(23);

const resourceOption = (option: SlashCommandStringOption) => option.setName('ressource').setDescription('Type de ressource').setRequired(true)
  .addChoices({ name: 'Pièces', value: 'pieces' }, { name: 'Étoiles', value: 'etoiles' }, { name: 'Objet', value: 'objet' });

export function buildAdminCommandData(devMode = config.devMode) {
  return new SlashCommandBuilder()
    .setName('admin')
    .setDescription("Commandes d'administration pour le Maître du Jeu.")
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .addSubcommand(s => {
      s.setName('start').setDescription('Reset total et lance la saison.');
      if (devMode) {
        s.addBooleanOption(o => o.setName('force').setDescription('[Dev] Forcer le relancement malgré une saison en cours'));
      }
      return s;
    })
    .addSubcommand(s => s.setName('stop').setDescription('Bloque le jeu et annonce le podium final.'))
    .addSubcommand(s => s.setName('programmer_enigme').setDescription("Programmer la prochaine énigme selon le planning actif.")
      .addStringOption(o => o.setName('reponse').setDescription("La réponse attendue à l'énigme").setRequired(true))
      .addBooleanOption(o => o.setName('auto_valider').setDescription('Activer la validation automatique par réponse normalisée')))
    .addSubcommand(s => s.setName('lancer_enigme').setDescription("Incrémente le tour sans programmer d'énigme (usage exceptionnel)."))
    .addSubcommand(s => s.setName('give').setDescription('Donner une ressource à un joueur.')
      .addUserOption(o => o.setName('joueur').setDescription('Le joueur cible').setRequired(true)).addStringOption(resourceOption)
      .addIntegerOption(o => o.setName('quantite').setDescription('Quantité (pour pièces/étoiles)').setMinValue(1)))
    .addSubcommand(s => s.setName('remove').setDescription('Retirer une ressource à un joueur.')
      .addUserOption(o => o.setName('joueur').setDescription('Le joueur cible').setRequired(true)).addStringOption(resourceOption)
      .addIntegerOption(o => o.setName('quantite').setDescription('Quantité (pour pièces/étoiles)').setMinValue(1)))
    .addSubcommand(s => s.setName('set_position').setDescription('Téléporter manuellement un joueur.')
      .addUserOption(o => o.setName('joueur').setDescription('Le joueur cible').setRequired(true))
      .addIntegerOption(o => o.setName('case').setDescription('Numéro de la case sur la map active').setRequired(true).setMinValue(1)))
    .addSubcommand(s => s.setName('kick').setDescription('Exclure un joueur et supprimer ses données.')
      .addUserOption(o => o.setName('joueur').setDescription('Le joueur cible').setRequired(true)))
    .addSubcommand(s => s.setName('reset_cooldown').setDescription("Remet à zéro le temps d'attente d'un joueur.")
      .addUserOption(o => o.setName('joueur').setDescription('Le joueur cible').setRequired(true)))
    .addSubcommand(s => s.setName('tour').setDescription('Définit le numéro du tour actuel.')
      .addIntegerOption(o => o.setName('numero').setDescription('Le numéro du tour (0 à maxTours)').setRequired(true).setMinValue(0).setMaxValue(365)))
    .addSubcommand(s => s.setName('open_black_market').setDescription("Force l'ouverture du Marché Noir (utile si le cron a planté ce jour-là)."))
    .addSubcommand(s => s.setName('open_bets').setDescription("Force l'ouverture des paris (utile si le cron d'ouverture a été manqué)."))
    .addSubcommand(s => s.setName('annuler_tour').setDescription("Annule le tour en cours d'un joueur et le remet à son état initial.")
      .addUserOption(o => o.setName('joueur').setDescription('Le joueur concerné').setRequired(true)))
    .addSubcommandGroup(g => g.setName('config').setDescription('Consulter ou modifier la configuration de la saison.')
      .addSubcommand(s => s.setName('voir').setDescription('Affiche la configuration active de la saison.'))
      .addSubcommand(s => s.setName('preset').setDescription('Applique un preset de règles sur la saison en cours.')
        .addStringOption(o => o.setName('nom').setDescription('Preset à appliquer').setRequired(true)
          .addChoices(...SEASON_PRESET_LIST.map(p => ({ name: `${p.name} (${p.id})`, value: p.id })))))
      .addSubcommand(s => s.setName('events').setDescription('Active ou désactive les mécaniques optionnelles de la saison.')
        .addBooleanOption(o => o.setName('de_bonus_enigme').setDescription("2e dé bonus d'énigme (Or 1-10 / Argent 1-6 / Bronze 1-3)"))
        .addBooleanOption(o => o.setName('des_speciaux').setDescription('Drop 15 % de Dés Spéciaux MP10 sur cases Bleues'))
        .addBooleanOption(o => o.setName('mini_jeux').setDescription('Mini-jeux interactifs (3 Coffres / Stop-ou-Encore)'))
        .addBooleanOption(o => o.setName('blocs_caches').setDescription('Blocs cachés sur le plateau'))
        .addBooleanOption(o => o.setName('bowser').setDescription('Cases Bowser et TP Bowser'))
        .addBooleanOption(o => o.setName('coup_du_sort').setDescription('Cases Coup du Sort'))
        .addBooleanOption(o => o.setName('paris_samedi').setDescription('Événements du samedi'))
        .addBooleanOption(o => o.setName('marche_noir').setDescription('Marché Noir du dimanche'))))
    .addSubcommandGroup(g => g.setName('banque').setDescription("Gérer la banque d'énigmes (stock, planification, suppression).")
      .addSubcommand(s => s.setName('voir').setDescription("Affiche l'état du stock et les prochaines énigmes de la banque."))
      .addSubcommand(s => s.setName('ajouter').setDescription("Ajoute une énigme texte en stock ou planifiée dans la banque.")
        .addStringOption(o => o.setName('titre').setDescription("Titre court de l'énigme").setRequired(true).setMaxLength(120))
        .addStringOption(o => o.setName('enonce').setDescription("Énoncé complet de l'énigme").setRequired(true).setMaxLength(MAX_TEXTE_ENONCE_LENGTH))
        .addStringOption(o => o.setName('reponse').setDescription('Réponse principale attendue').setRequired(true))
        .addStringOption(o => o.setName('indice_1').setDescription('Indice 1 (optionnel)'))
        .addStringOption(o => o.setName('indice_2').setDescription('Indice 2 (optionnel)'))
        .addStringOption(o => o.setName('indice_3').setDescription('Indice 3 (optionnel)'))
        .addStringOption(o => o.setName('synonymes').setDescription('Synonymes acceptés séparés par ; ou ,'))
        .addBooleanOption(o => o.setName('auto_valider').setDescription('Activer la validation automatique (défaut : non)'))
        .addStringOption(o => o.setName('date').setDescription('Date planifiée YYYY-MM-DD (vide = en_stock)'))
        .addBooleanOption(o => o.setName('brouillon').setDescription('Enregistrer en brouillon (non piochée automatiquement)')))
      .addSubcommand(s => s.setName('supprimer').setDescription("Supprime une énigme inactive de la banque par son identifiant.")
        .addIntegerOption(o => o.setName('id').setDescription("Identifiant de l'énigme").setRequired(true).setMinValue(1))))
    .addSubcommandGroup(g => g.setName('planning').setDescription('Consulter ou modifier le planning (heures et jours du jeu).')
      .addSubcommand(s => s.setName('voir').setDescription('Affiche le planning actif du bot (heure de Paris).'))
      .addSubcommand(s => s.setName('modifier').setDescription('Modifie le planning et réarme immédiatement les crons.')
        .addStringOption(o => o.setName('jours_enigme').setDescription("Jours d'énigme (ex: lun-ven ou 1,2,3,4,5)"))
        .addIntegerOption(o => hourOption(o, 'rappel_enigme', "Heure du rappel avant l'énigme (0-23)"))
        .addIntegerOption(o => hourOption(o, 'publication', "Heure de publication de l'énigme (0-23)"))
        .addStringOption(o => o.setName('indices').setDescription('Décalages des 3 indices en heures (ex: 1,2,3)'))
        .addIntegerOption(o => hourOption(o, 'cloture', "Heure de clôture de l'énigme (0-23)"))
        .addIntegerOption(o => dayOption(o, 'jour_paris', 'Jour des paris (course de Yoshis)'))
        .addIntegerOption(o => hourOption(o, 'rappel_paris', 'Heure du rappel avant les paris (0-23)'))
        .addIntegerOption(o => hourOption(o, 'debut_paris', "Heure d'ouverture des paris (0-23)"))
        .addIntegerOption(o => hourOption(o, 'fin_paris', 'Heure de clôture des paris (0-23)'))
        .addIntegerOption(o => dayOption(o, 'jour_marche_noir', 'Jour du Marché Noir'))
        .addIntegerOption(o => hourOption(o, 'heure_marche_noir', "Heure d'ouverture du Marché Noir (0-23)")))
      .addSubcommand(s => s.setName('reinitialiser').setDescription('Restaure le planning par défaut et réarme les crons.')))
    .addSubcommandGroup(g => g.setName('saturday').setDescription('Piloter les événements du samedi (rotation, override, récompenses, ouverture).')
      .addSubcommand(s => s.setName('voir').setDescription("Affiche l'événement actif, le prochain samedi prévu et la rotation."))
      .addSubcommand(s => s.setName('rotation').setDescription('Définit la rotation automatique des événements du samedi.')
        .addStringOption(o => o.setName('ordre').setDescription('Liste des IDs séparés par des virgules (ex: yoshi_race)').setRequired(true)))
      .addSubcommand(s => s.setName('override').setDescription('Force un événement ponctuel (et ses récompenses) pour le prochain samedi.')
        .addStringOption(o => o.setName('evenement').setDescription("Identifiant de l'événement (ex: yoshi_race)").setRequired(true)
          .addChoices(...listSaturdayEvents().map(e => ({ name: `${e.emoji} ${e.name} (${e.id})`, value: e.id }))))
        .addStringOption(o => o.setName('mode').setDescription('Mode Course de Yoshis')
          .addChoices({ name: 'Paris classiques (bets)', value: 'bets' }, { name: 'Classement gratuit (event_ranking)', value: 'event_ranking' }))
        .addIntegerOption(o => o.setName('mise_gratuite').setDescription('Ticket offert en mode bets (0-100)').setMinValue(0).setMaxValue(100))
        .addIntegerOption(o => o.setName('mise_max').setDescription('Mise maximale en mode bets (1-1000)').setMinValue(1).setMaxValue(1000))
        .addStringOption(o => o.setName('pieces_top3').setDescription('Pièces [1er,2e,3e] en mode classement (ex: 15,8,4)'))
        .addBooleanOption(o => o.setName('etoile_1er').setDescription('Attribuer 1 Étoile ⭐ au 1er en mode classement (Super Samedi)')))
      .addSubcommand(s => s.setName('annuler_override').setDescription("Annule l'override ponctuel du prochain samedi (retour à la rotation)."))
      .addSubcommand(s => s.setName('ouvrir').setDescription("Force l'ouverture de l'événement du samedi (si le cron a été manqué).")));
}

export const data = buildAdminCommandData();

function enigmaModal(answer: string, hours: [number, number, number], autoValidate = false): ModalBuilder {
  const input = (id: string, label: string, style: TextInputStyle, required: boolean, value?: string) => {
    const field = new TextInputBuilder().setCustomId(id).setLabel(label).setStyle(style).setRequired(required);
    if (value) field.setValue(value);
    return new ActionRowBuilder<TextInputBuilder>().addComponents(field);
  };
  // The answer travels in a field, not in the customId (limited to 100 characters).
  return new ModalBuilder().setCustomId(autoValidate ? 'modal_programmer_enigme:auto' : 'modal_programmer_enigme').setTitle("Programmer l'énigme du jour").addComponents(
    input('reponse', 'Réponse attendue', TextInputStyle.Short, true, answer.slice(0, 4000)),
    input('enigme_text', 'Énigme du jour', TextInputStyle.Paragraph, true),
    input('indice_1', `Indice ${formatHour(hours[0])} (optionnel)`, TextInputStyle.Paragraph, false),
    input('indice_2', `Indice ${formatHour(hours[1])} (optionnel)`, TextInputStyle.Paragraph, false),
    input('indice_3', `Indice ${formatHour(hours[2])} (optionnel)`, TextInputStyle.Paragraph, false));
}

function planningSummaryLines(planning: GamePlanning): string {
  const [h1, h2, h3] = hintHours(planning);
  const brackets = rewardBrackets(planning).map(b => b.tranche).join(' · ');
  return `• **Énigmes (${formatWeekdays(planning.enigma.days)}) :** rappel ${formatHour(planning.enigma.reminderHour)} · publication **${formatHour(planning.enigma.publishHour)}** · indices **${formatHour(h1)} / ${formatHour(h2)} / ${formatHour(h3)}** · clôture **${formatHour(planning.enigma.closeHour)}**\n`
    + `  *Tranches :* ${brackets}\n`
    + `• **Paris (${formatWeekdayCapitalized(planning.bets.day)}) :** rappel ${formatHour(planning.bets.reminderHour)} · **${formatHour(planning.bets.openHour)} – ${formatHour(planning.bets.closeHour)}**\n`
    + `• **Marché Noir (${formatWeekdayCapitalized(planning.blackMarket.day)}) :** ouverture à **${formatHour(planning.blackMarket.openHour)}**`;
}

function planningEmbed(planning: GamePlanning, title = '🗓️ Planning du Jeu (heure de Paris)'): EmbedBuilder {
  const [h1, h2, h3] = hintHours(planning);
  const brackets = rewardBrackets(planning).map(b => b.tranche).join(' | ');
  const { nextPublicationLabel } = nextPublication(gameNow(), planning);
  return new EmbedBuilder()
    .setTitle(title)
    .setColor('#5865F2')
    .setDescription(`Prochaine publication d'énigme : **${nextPublicationLabel}**`)
    .addFields(
      {
        name: `🧩 Énigmes (${formatWeekdays(planning.enigma.days)})`,
        value: `• **Rappel fin de tour :** ${formatHour(planning.enigma.reminderHour)}\n`
          + `• **Publication :** ${formatHour(planning.enigma.publishHour)}\n`
          + `• **Indices :** ${formatHour(h1)}, ${formatHour(h2)}, ${formatHour(h3)} *(décalages +${planning.enigma.hintOffsets.join('h, +')}h)*\n`
          + `• **Clôture :** ${formatHour(planning.enigma.closeHour)}\n`
          + `• **Tranches :** ${brackets}`,
      },
      {
        name: `🏇 Paris (${formatWeekdayCapitalized(planning.bets.day)})`,
        value: `• **Rappel :** ${formatHour(planning.bets.reminderHour)}\n`
          + `• **Ouverture :** ${formatHour(planning.bets.openHour, true)}\n`
          + `• **Clôture & course :** ${formatHour(planning.bets.closeHour, true)}`,
      },
      {
        name: `🛍️ Marché Noir (${formatWeekdayCapitalized(planning.blackMarket.day)})`,
        value: `• **Ouverture :** ${formatHour(planning.blackMarket.openHour, true)}`,
      },
    );
}

function seasonConfigEmbed(
  cfg: SeasonConfig,
  title = '⚙️ Configuration de la Saison',
  hasStars = true,
  planning: GamePlanning = DEFAULT_PLANNING,
): EmbedBuilder {
  const embed = new EmbedBuilder()
    .setTitle(title)
    .setColor('#5865F2')
    .setDescription(`Preset actif : **${cfg.preset}**`);

  if (!hasStars) {
    return embed.addFields({
      name: '📅 Saison (mode course)',
      value: `• **Durée :** ${cfg.season.maxTours} tours\n`
        + `• **Fantôme :** après ${cfg.season.ghostAfterDays} tour(s) inactif(s)\n`
        + '• *Économie, boutiques et événements Mario Party non applicables à ce mode.*',
    });
  }

  const allItems = resolveAllItems(cfg);
  const normalItems = allItems.filter(i => i.enabled && !i.sundayOnly && !i.dropOnly);
  const sundayItems = allItems.filter(i => i.enabled && i.sundayOnly && !i.dropOnly);
  const specialDiceItems = allItems.filter(i => i.enabled && i.dropOnly);
  const disabledItems = allItems.filter(i => !i.enabled);
  const flag = (v: boolean) => (v ? '✅' : '❌');
  const bracketStarts = rewardBrackets(planning).map(b => formatHour(b.startHour)).join('/');

  return embed.addFields(
    {
      name: '📅 Saison',
      value: `• **Durée :** ${cfg.season.maxTours} tours\n`
        + `• **Fantôme :** après ${cfg.season.ghostAfterDays} tour(s) inactif(s)\n`
        + `• **Étoiles bonus :** ${cfg.season.bonusStarsCount} parmi ${cfg.season.enabledBonusStars.length} (${cfg.season.enabledBonusStars.map(id => BONUS_STAR_LABELS[id]).join(', ') || 'aucune'})`,
    },
    {
      name: '💰 Économie',
      value: `• **Étoile :** ${cfg.economy.starPrice}p | **Boo Étoile :** ${cfg.economy.booStarPrice}p\n`
        + `• **Cases Bleue / Rouge :** +${cfg.economy.blueCoins}p / -${cfg.economy.redCoins}p *(x2 fin de partie)*\n`
        + `• **Inventaire max :** ${cfg.economy.inventoryLimit} objets\n`
        + `• **Énigme (${bracketStarts}) :** ${cfg.economy.enigmaRewards.join(' / ')} pièces`,
    },
    {
      name: '🛒 Objets actifs',
      value: `**Boutique normale (${normalItems.length}) :** ${normalItems.map(i => `${i.name} (${i.price}p)`).join(', ') || 'Aucun'}\n`
        + `**Marché Noir (${sundayItems.length}) :** ${sundayItems.map(i => `${i.name} (${i.price}p)`).join(', ') || 'Aucun'}`
        + (specialDiceItems.length ? `\n**Dés Spéciaux (${specialDiceItems.length}) :** ${specialDiceItems.map(i => i.name).join(', ')}` : '')
        + (disabledItems.length ? `\n**Désactivés (${disabledItems.length}) :** ${disabledItems.map(i => i.name).join(', ')}` : ''),
    },
    {
      name: '🎲 Événements',
      value: `${flag(cfg.events.hiddenBlocks)} Blocs cachés · ${flag(cfg.events.saturdayBets)} Samedi (${formatWeekday(planning.bets.day)} : \`${cfg.saturday.rotation.join(' → ')}\`) · ${flag(cfg.events.sundayBlackMarket)} Marché Noir (${formatWeekday(planning.blackMarket.day)}) · ${flag(cfg.events.bowser)} Bowser · ${flag(cfg.events.coupDuSort)} Coup du Sort · ${flag(cfg.events.miniGames)} Mini-jeux · ${flag(cfg.events.specialDice)} Dés spéciaux · ${flag(cfg.events.enigmaBonusDice)} Dé bonus énigme`,
    },
  );
}

/** Read-only view of the scheduled season (#85): managed from the back-office only. */
export function describeScheduledSeason(schedule: ScheduledSeasonView | null): string | null {
  if (!schedule) return null;
  const when = formatParisDateTime(schedule.startsAt);
  const target = `${schedule.modeId}/${schedule.variantId}/${schedule.mapId}`;
  if (schedule.statut === 'programmee') {
    const rules = schedule.seasonConfig ? (schedule.seasonConfig.preset === 'custom' ? 'règles personnalisées' : `preset ${schedule.seasonConfig.preset}`) : 'règles illisibles';
    return `📅 **Saison programmée** le ${when} (${target}, ${rules}). Modification ou annulation depuis le back-office.`;
  }
  return `⚠️ **Lancement programmé en échec** (${schedule.failureReason ?? '?'}, prévu le ${when}). À reprogrammer depuis le back-office.`;
}

async function startMenu(interaction: ChatInputCommandInteraction): Promise<void> {
  const requestedForce = interaction.options.getBoolean('force') ?? false;
  const force = await adminService.assertCanStartSeason({ force: requestedForce });
  const modes = getAllModes();
  const forceNote = force ? '\n\n🧪 **[DEV — MODE FORCÉ]** La saison en cours sera écrasée sans archivage.' : '';
  const embed = new EmbedBuilder().setTitle('🎮 Initialisation du Plateau - Étape 1/4').setColor('#5865F2').setFooter({ text: 'Étape 1 sur 4 — Sélection du Mode' })
    .setDescription(`Sélectionnez le **mode de jeu** à lancer pour cette nouvelle partie. Chaque mode propose ses propres règles et sa propre logique d'événements.${forceNote}`)
    .addFields(modes.map(mode => ({ name: `${mode.emoji} ${mode.name}`, value: `${mode.description}\n*(Nombre de tours par défaut : ${mode.maxTours})*` })));
  const select = new StringSelectMenuBuilder().setCustomId(withStartForce('admin_start_mode', force)).setPlaceholder('Sélectionnez le mode de jeu...')
    .addOptions(modes.map(mode => ({ label: mode.name, value: mode.id, description: mode.description.slice(0, 100), emoji: mode.emoji })));
  await editReply(interaction, { embeds: [embed], components: [new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(select)] });
}

async function resourceCommand(interaction: ChatInputCommandInteraction, give: boolean): Promise<void> {
  const target = interaction.options.getUser('joueur', true);
  const resource = interaction.options.getString('ressource', true);
  if (resource === 'pieces' || resource === 'etoiles') {
    const quantity = interaction.options.getInteger('quantite');
    if (!quantity || quantity <= 0) throw new GameRuleError('QUANTITY', 'Veuillez entrer une quantité valide et positive.');
    await adminService.adjustResource(target.id, resource, give ? quantity : -quantity);
    console.log(`[ADMIN] ${give ? 'Ajout' : 'Retrait'} de ${quantity} ${resource} pour ${target.id}.`);
    await editReply(interaction, `✅ ${give ? 'Ajout' : 'Retrait'} de ${quantity} ${resource} à <@${target.id}>.`);
    return;
  }
  const plateau = await Plateau.findByPk(1);
  if (!plateau) throw new GameRuleError('NO_BOARD', 'Plateau introuvable.');
  let options: { label: string; value: string }[];
  if (give) options = Object.values(getActiveMode(plateau).getItems(plateau.game_variant)).slice(0, 25).map(item => ({ label: item.name, value: item.name }));
  else {
    const joueur = await Joueur.findByPk(target.id);
    if (!joueur) throw new GameRuleError('PLAYER_MISSING', "Ce joueur n'existe pas dans la base de données.");
    options = [...new Set(joueur.inventaire)].slice(0, 25).map((name, index) => ({ label: `${index + 1}. ${name}`, value: name }));
  }
  if (!options.length) throw new GameRuleError('EMPTY', give ? "Ce mode de jeu n'a pas d'objets." : `<@${target.id}> n'a aucun objet dans son inventaire.`);
  const select = new StringSelectMenuBuilder().setCustomId(`admin_${give ? 'give' : 'remove'}_objet_${target.id}`)
    .setPlaceholder(give ? 'Choisis un objet à donner' : 'Choisis un objet à retirer').addOptions(options);
  await editReply(interaction, { content: `Quel objet veux-tu ${give ? 'donner à' : 'retirer à'} <@${target.id}> ?`, components: [new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(select)] });
}

function buildPlanningPatch(interaction: ChatInputCommandInteraction): GamePlanningInput {
  const joursEnigme = interaction.options.getString('jours_enigme');
  const rappelEnigme = interaction.options.getInteger('rappel_enigme');
  const publication = interaction.options.getInteger('publication');
  const indices = interaction.options.getString('indices');
  const cloture = interaction.options.getInteger('cloture');
  const jourParis = interaction.options.getInteger('jour_paris');
  const rappelParis = interaction.options.getInteger('rappel_paris');
  const debutParis = interaction.options.getInteger('debut_paris');
  const finParis = interaction.options.getInteger('fin_paris');
  const jourMarcheNoir = interaction.options.getInteger('jour_marche_noir');
  const heureMarcheNoir = interaction.options.getInteger('heure_marche_noir');

  const patch: GamePlanningInput = {};
  const enigmaPatch: NonNullable<GamePlanningInput['enigma']> = {};
  if (joursEnigme !== null) enigmaPatch.days = parseWeekdaysInput(joursEnigme);
  if (rappelEnigme !== null) enigmaPatch.reminderHour = rappelEnigme;
  if (publication !== null) enigmaPatch.publishHour = publication;
  if (indices !== null) enigmaPatch.hintOffsets = parseHintOffsetsInput(indices);
  if (cloture !== null) enigmaPatch.closeHour = cloture;
  if (Object.keys(enigmaPatch).length) patch.enigma = enigmaPatch;

  const betsPatch: NonNullable<GamePlanningInput['bets']> = {};
  if (jourParis !== null) betsPatch.day = jourParis;
  if (rappelParis !== null) betsPatch.reminderHour = rappelParis;
  if (debutParis !== null) betsPatch.openHour = debutParis;
  if (finParis !== null) betsPatch.closeHour = finParis;
  if (Object.keys(betsPatch).length) patch.bets = betsPatch;

  const bmPatch: NonNullable<GamePlanningInput['blackMarket']> = {};
  if (jourMarcheNoir !== null) bmPatch.day = jourMarcheNoir;
  if (heureMarcheNoir !== null) bmPatch.openHour = heureMarcheNoir;
  if (Object.keys(bmPatch).length) patch.blackMarket = bmPatch;

  if (!patch.enigma && !patch.bets && !patch.blackMarket) {
    throw new GameRuleError('PLANNING', 'Indique au moins un paramètre à modifier.');
  }
  return patch;
}

async function handlePlanningCommand(interaction: ChatInputCommandInteraction, subcommand: string): Promise<void> {
  if (subcommand === 'voir') {
    const plateau = await Plateau.findByPk(1);
    const planning = resolvePlanning(plateau);
    await editReply(interaction, { embeds: [planningEmbed(planning)] });
    return;
  }
  if (subcommand === 'modifier') {
    const patch = buildPlanningPatch(interaction);
    const updated = await applyPlanningUpdate(interaction.client, () => adminService.updatePlanning(patch));
    console.log(`[ADMIN] Planning mis à jour par ${interaction.user.id}.`);
    await editReply(interaction, {
      content: '✅ Planning mis à jour et crons réarmés sans redémarrage.',
      embeds: [planningEmbed(updated, '🗓️ Nouveau Planning Actif (heure de Paris)')],
    });
    await announce(interaction.client, `🗓️ **MISE À JOUR DU PLANNING** *(heure de Paris)*\n\n${planningSummaryLines(updated)}`);
    return;
  }
  if (subcommand === 'reinitialiser') {
    const updated = await applyPlanningUpdate(interaction.client, () => adminService.resetPlanning());
    console.log(`[ADMIN] Planning réinitialisé par défaut par ${interaction.user.id}.`);
    await editReply(interaction, {
      content: '✅ Planning réinitialisé aux valeurs par défaut et crons réarmés.',
      embeds: [planningEmbed(updated, '🗓️ Planning par Défaut Restauré (heure de Paris)')],
    });
    await announce(interaction.client, `🗓️ **PLANNING RÉINITIALISÉ** *(heure de Paris)*\n\n${planningSummaryLines(updated)}`);
    return;
  }
  throw new GameRuleError('UNKNOWN', `Sous-commande inconnue : planning ${subcommand}`);
}

async function handleBankCommand(interaction: ChatInputCommandInteraction, subcommand: string): Promise<void> {
  if (subcommand === 'voir') {
    const summary = await enigmaService.getEnigmaBankSummary();
    const lines = summary.upcoming.length
      ? summary.upcoming.map(item => {
          const badge = item.statut === 'planifiee' ? `📅 ${item.date_programmee ?? '?'}` : '📦 en_stock';
          return `• **#${item.id}** [${item.type}] ${item.titre} — *${badge}*`;
        }).join('\n').slice(0, 1024)
      : '*Aucune énigme disponible en stock ou planifiée.*';
    const embed = new EmbedBuilder()
      .setTitle("🧩 Banque d'Énigmes")
      .setColor(summary.isLow ? '#e74c3c' : '#2ecc71')
      .setDescription(summary.isLow
        ? `⚠️ **Stock bas :** ${summary.available} disponible(s) (seuil d'alerte : ${summary.threshold}).`
        : `✅ **Stock sain :** ${summary.available} disponible(s) (seuil d'alerte : ${summary.threshold}).`)
      .addFields(
        {
          name: '📊 Compteurs',
          value: `• **Planifiées :** ${summary.planifiees}${summary.expiredPlanifiees ? ` *(+ ${summary.expiredPlanifiees} expirée(s))*` : ''}\n• **En stock :** ${summary.enStock}\n• **Brouillons :** ${summary.brouillons}\n• **Active :** ${summary.actives} | **Terminées :** ${summary.terminees}`,
        },
        { name: '📋 Prochaines énigmes disponibles', value: lines },
      );
    await editReply(interaction, { embeds: [embed] });
    return;
  }
  if (subcommand === 'ajouter') {
    const titre = interaction.options.getString('titre', true);
    const enonce = interaction.options.getString('enonce', true);
    const reponse = interaction.options.getString('reponse', true);
    const hint = (name: string) => {
      const value = interaction.options.getString(name);
      return value && value.trim() ? value.trim() : null;
    };
    const rawSynonyms = interaction.options.getString('synonymes') ?? '';
    const synonyms = rawSynonyms.split(/[;,]/).map(s => s.trim()).filter(Boolean);
    const autoValidate = interaction.options.getBoolean('auto_valider') ?? false;
    const rawDate = interaction.options.getString('date');
    const dateProgrammee = rawDate && rawDate.trim() ? rawDate.trim() : null;
    const isDraft = interaction.options.getBoolean('brouillon') ?? false;
    const statut = isDraft ? 'brouillon' : (dateProgrammee ? 'planifiee' : 'en_stock');

    const created = await enigmaService.addEnigmaToBank({
      titre,
      type: 'texte',
      payload: {
        enonce,
        indices: [hint('indice_1'), hint('indice_2'), hint('indice_3')],
        autoValidate,
      },
      reponse_principale: reponse,
      synonymes_acceptes: synonyms,
      date_programmee: dateProgrammee,
      statut,
      auteur_id: interaction.user.id,
    });
    console.log(`[ADMIN] Énigme #${created.id} ajoutée à la banque par ${interaction.user.id} (statut=${created.statut}, type=${created.type}, autoValidate=${autoValidate}).`);
    const scheduleInfo = created.date_programmee ? ` pour le **${created.date_programmee}**` : '';
    await editReply(interaction, `✅ Énigme **#${created.id}** (**${created.titre}**) enregistrée en statut **${created.statut}**${scheduleInfo} *(auto-validation : ${autoValidate ? 'oui' : 'non'})*.`);
    return;
  }
  if (subcommand === 'supprimer') {
    const id = interaction.options.getInteger('id', true);
    await enigmaService.deleteEnigmaFromBank(id);
    console.log(`[ADMIN] Énigme #${id} supprimée de la banque par ${interaction.user.id}.`);
    await editReply(interaction, `🗑️ Énigme **#${id}** supprimée de la banque.`);
    return;
  }
  throw new GameRuleError('UNKNOWN', `Sous-commande inconnue : banque ${subcommand}`);
}

function parseTop3CoinsInput(raw: string): [number, number, number] {
  const parts = raw.split(',').map(p => p.trim());
  if (parts.length !== 3 || parts.some(p => !/^\d+$/.test(p))) {
    throw new GameRuleError('CONFIG', 'pieces_top3 doit contenir 3 entiers séparés par des virgules (ex: 15,8,4).');
  }
  const nums = parts.map(Number) as [number, number, number];
  if (nums.some(n => !Number.isSafeInteger(n) || n < 0 || n > 1000)) {
    throw new GameRuleError('CONFIG', 'Chaque récompense de pieces_top3 doit être entre 0 et 1000.');
  }
  return nums;
}

function describeSaturdayConfig(eventId: string, cfg: JsonObject): string {
  const event = getSaturdayEvent(eventId);
  if (event?.formatConfigSummary) return event.formatConfigSummary(event.validateConfig(cfg));
  return JSON.stringify(cfg);
}

async function openSaturdayManual(interaction: ChatInputCommandInteraction, legacyLabel: boolean): Promise<void> {
  const planning = resolvePlanning(await Plateau.findByPk(1));
  if (!isSaturdayBeforeBetsEnd(gameNow(), planning)) {
    throw new GameRuleError('NOT_SATURDAY', `Cette commande ne peut être utilisée que le ${formatWeekday(planning.bets.day)} avant ${formatHour(planning.bets.closeHour)} !`);
  }
  if (!await handleSaturday10hBets(interaction.client, true)) {
    throw new GameRuleError('CLOSED', "L'événement du samedi n'est pas disponible (déjà ouvert ou déjà clôturé aujourd'hui, énigme en cours, saison inactive, mode sans boutique ou désactivé par la configuration).");
  }
  const day = formatWeekday(planning.bets.day);
  console.log(`[ADMIN] Événement du samedi ouvert manuellement par ${interaction.user.id}.`);
  await editReply(
    interaction,
    legacyLabel
      ? `✅ Les paris du ${day} ont été ouverts manuellement avec succès.`
      : `✅ L'événement du ${day} a été ouvert manuellement avec succès.`,
  );
}

async function handleSaturdayCommand(interaction: ChatInputCommandInteraction, subcommand: string): Promise<void> {
  if (subcommand === 'voir') {
    const overview = await saturdayService.getSaturdayOverview();
    const { planning, nextPlan, active, registeredEvents } = overview;
    const statusLine = !overview.enabled
      ? '❌ Désactivé par la configuration de saison (`events.saturdayBets = false`).'
      : !overview.modeSupportsSaturday
        ? '❌ Non applicable sur ce mode de jeu.'
        : overview.isOpen
          ? `🟢 **Ouvert** — ${active ? `\`${active.eventId}\` (${active.saturdayKey})` : '`yoshi_race` (legacy)'}`
          : '⏸️ Fermé (en attente de la prochaine ouverture).';
    const nextLabel = `${nextPlan.event.emoji} **${nextPlan.event.name}** (\`${nextPlan.event.id}\`) — *${nextPlan.source === 'override' ? 'Override ponctuel MJ' : `Rotation #${nextPlan.rotationIndex + 1}`}*`;
    const embed = new EmbedBuilder()
      .setTitle(`🏇 Événements du ${formatWeekdayCapitalized(planning.bets.day)} (${formatHour(planning.bets.openHour)}–${formatHour(planning.bets.closeHour)})`)
      .setColor(overview.isOpen ? '#2ecc71' : '#5865F2')
      .setDescription(statusLine)
      .addFields(
        {
          name: '📅 Prochain événement prévu',
          value: `${nextLabel}\n${describeSaturdayConfig(nextPlan.event.id, nextPlan.config)}`,
        },
        {
          name: '🔁 Rotation automatique',
          value: `\`${nextPlan.rotation.join(' → ')}\` *(index courant : ${nextPlan.rotationIndex})*`,
        },
        {
          name: '📚 Catalogue enregistré',
          value: registeredEvents.map(e => `• ${e.emoji} \`${e.id}\` (${e.uiMode}) — ${e.name}`).join('\n') || '*Aucun*',
        },
      );
    if (active) {
      embed.addFields({
        name: '🔒 Snapshot figé en cours',
        value: describeSaturdayConfig(active.eventId, active.configSnapshot),
      });
    }
    await editReply(interaction, { embeds: [embed] });
    return;
  }

  if (subcommand === 'rotation') {
    const rawOrder = interaction.options.getString('ordre', true);
    const rotation = rawOrder.split(/[;,]/).map(s => s.trim()).filter(Boolean);
    const updated = await saturdayService.setSaturdayRotation(rotation);
    console.log(`[ADMIN] Rotation du samedi mise à jour (${updated.rotation.join(',')}) par ${interaction.user.id}.`);
    await editReply(interaction, `✅ Rotation du samedi mise à jour : \`${updated.rotation.join(' → ')}\` *(s'applique dès le prochain samedi)*.`);
    return;
  }

  if (subcommand === 'override') {
    const eventId = interaction.options.getString('evenement', true);
    const mode = interaction.options.getString('mode');
    const freeBet = interaction.options.getInteger('mise_gratuite');
    const maxBet = interaction.options.getInteger('mise_max');
    const piecesTop3 = interaction.options.getString('pieces_top3');
    const etoile1er = interaction.options.getBoolean('etoile_1er');
    const hasYoshiOptions = mode !== null || freeBet !== null || maxBet !== null || piecesTop3 !== null || etoile1er !== null;

    const patch: JsonObject = {};
    if (eventId !== 'yoshi_race') {
      if (hasYoshiOptions) {
        throw new GameRuleError('CONFIG', `Les options de Course de Yoshis ne s'appliquent pas à l'événement "${eventId}".`);
      }
    } else {
      const hasRankingOptions = piecesTop3 !== null || etoile1er !== null;
      const hasBetOptions = freeBet !== null || maxBet !== null;
      if (mode === 'bets' && hasRankingOptions) {
        throw new GameRuleError('CONFIG', 'pieces_top3 et etoile_1er ne sont utilisables qu\'en mode classement (`event_ranking`).');
      }
      if (mode === 'event_ranking' && hasBetOptions) {
        throw new GameRuleError('CONFIG', 'mise_gratuite et mise_max ne sont utilisables qu\'en mode paris (`bets`).');
      }
      if (mode !== null) patch.mode = mode;
      if (freeBet !== null) patch.freeBet = freeBet;
      if (maxBet !== null) patch.maxBet = maxBet;
      if (hasRankingOptions) {
        const plateau = await Plateau.findByPk(1, { attributes: ['id', 'season_config'] });
        const currentYoshi = validateYoshiRaceConfig(saturdayService.resolveEffectiveEventConfig(plateau, 'yoshi_race'));
        const existingRewards = currentYoshi.rankingRewards;
        const coins = piecesTop3 !== null
          ? parseTop3CoinsInput(piecesTop3)
          : [existingRewards[0].pieces, existingRewards[1].pieces, existingRewards[2].pieces] as [number, number, number];
        patch.rankingRewards = [
          { pieces: coins[0], etoiles: etoile1er !== null ? (etoile1er ? 1 : 0) : existingRewards[0].etoiles },
          { pieces: coins[1], etoiles: existingRewards[1].etoiles },
          { pieces: coins[2], etoiles: existingRewards[2].etoiles },
        ];
        if (mode === null) patch.mode = 'event_ranking';
      }
    }

    const result = await saturdayService.setSaturdayOverride(eventId, Object.keys(patch).length ? patch : undefined);
    console.log(`[ADMIN] Override samedi programmé (${result.eventId}) par ${interaction.user.id}.`);
    await editReply(
      interaction,
      `✅ **Override ponctuel programmé** pour le prochain samedi : \`${result.eventId}\`\n${describeSaturdayConfig(result.eventId, result.config)}\n*(Si un événement est déjà ouvert aujourd'hui, l'override s'appliquera au samedi suivant.)*`,
    );
    return;
  }

  if (subcommand === 'annuler_override') {
    await saturdayService.clearSaturdayOverride();
    console.log(`[ADMIN] Override samedi annulé par ${interaction.user.id}.`);
    await editReply(interaction, '✅ Override ponctuel annulé : la rotation automatique reprendra au prochain samedi.');
    return;
  }

  if (subcommand === 'ouvrir') {
    return openSaturdayManual(interaction, false);
  }

  throw new GameRuleError('UNKNOWN', `Sous-commande inconnue : saturday ${subcommand}`);
}

export async function execute(interaction: ChatInputCommandInteraction): Promise<void> {
  const group = interaction.options.getSubcommandGroup(false);
  const subcommand = interaction.options.getSubcommand();
  if (group === 'planning') return handlePlanningCommand(interaction, subcommand);
  if (group === 'banque') return handleBankCommand(interaction, subcommand);
  if (group === 'saturday') return handleSaturdayCommand(interaction, subcommand);
  if (group === 'config') {
    if (subcommand === 'voir') {
      const plateau = await Plateau.findByPk(1);
      const cfg = resolveSeasonConfig(plateau);
      const planning = resolvePlanning(plateau);
      const hasStars = plateau ? getActiveMode(plateau).hasStars : true;
      const content = describeScheduledSeason(await getScheduledSeason());
      await editReply(interaction, { ...(content ? { content } : {}), embeds: [seasonConfigEmbed(cfg, '⚙️ Configuration de la Saison', hasStars, planning)] });
      return;
    }
    if (subcommand === 'preset') {
      const name = interaction.options.getString('nom', true);
      if (!isBuiltinPreset(name)) throw new GameRuleError('CONFIG', `Preset inconnu : ${name}`);
      const updated = await adminService.updateSeasonConfig(name);
      const plateau = await Plateau.findByPk(1, { attributes: ['game_mode', 'planning'] });
      const hasStars = plateau ? getActiveMode(plateau).hasStars : true;
      const planning = resolvePlanning(plateau);
      console.log(`[ADMIN] Preset de saison mis à jour (${updated.preset}) par ${interaction.user.id}.`);
      await editReply(interaction, {
        content: `✅ Preset **${updated.preset}** appliqué à la saison en cours.`,
        embeds: [seasonConfigEmbed(updated, '⚙️ Nouvelle Configuration Active', hasStars, planning)],
      });
      return;
    }
    if (subcommand === 'events') {
      const patch: Partial<EventRules> = {};
      const map: Array<[string, keyof EventRules]> = [
        ['de_bonus_enigme', 'enigmaBonusDice'],
        ['des_speciaux', 'specialDice'],
        ['mini_jeux', 'miniGames'],
        ['blocs_caches', 'hiddenBlocks'],
        ['bowser', 'bowser'],
        ['coup_du_sort', 'coupDuSort'],
        ['paris_samedi', 'saturdayBets'],
        ['marche_noir', 'sundayBlackMarket'],
      ];
      for (const [opt, key] of map) {
        const val = interaction.options.getBoolean(opt);
        if (val !== null) patch[key] = val;
      }
      if (!Object.keys(patch).length) {
        throw new GameRuleError('EMPTY', 'Indique au moins une option booléenne à modifier.');
      }
      const { config: updated, hasStars, planning } = await adminService.updateSeasonEventsWithContext(patch);
      console.log(`[ADMIN] Événements de saison mis à jour (${JSON.stringify(patch)}) par ${interaction.user.id}.`);
      await editReply(interaction, {
        content: `✅ Options d'événements mises à jour (preset : **${updated.preset}**).`,
        embeds: [seasonConfigEmbed(updated, '⚙️ Nouvelle Configuration Active', hasStars, planning)],
      });
      return;
    }
    throw new GameRuleError('UNKNOWN', `Sous-commande inconnue : config ${subcommand}`);
  }
  const target = () => interaction.options.getUser('joueur', true);
  switch (subcommand) {
    case 'start': return startMenu(interaction);
    case 'programmer_enigme': {
      const planning = resolvePlanning(await Plateau.findByPk(1));
      const autoValidate = interaction.options.getBoolean('auto_valider') ?? false;
      await interaction.showModal(enigmaModal(interaction.options.getString('reponse', true), hintHours(planning), autoValidate));
      return;
    }
    case 'lancer_enigme': {
      const { tour, maxTours, homestretch, duels } = await adminService.skipEnigma();
      console.log(`[ADMIN] Tour incrémenté sans énigme (${tour}/${maxTours}) par ${interaction.user.id}.`);
      await editReply(interaction, `📣 **Tour ${tour}/${maxTours}** : Le tour a été incrémenté exceptionnellement sans énigme. Le plateau est ouvert.`);
      await announceDuelResolutions(interaction.client, duels);
      await announceHomestretch(interaction.client, homestretch);
      return;
    }
    case 'stop': {
      const result = await endSeason(interaction.client);
      console.log(`[ADMIN] Clôture manuelle de la saison par ${interaction.user.id} (alreadyEnded=${result.alreadyEnded}).`);
      await editReply(interaction, result.alreadyEnded
        ? "ℹ️ Aucune saison n'est actuellement en cours (la saison était déjà terminée ou clôturée)."
        : result.playerCount === 0
          ? "🏁 La saison a été clôturée manuellement. Aucun joueur n'a participé, le plateau est désormais verrouillé."
          : "🏁 La saison a été arrêtée manuellement. L'annonce finale a été postée sur le canal du plateau.");
      return;
    }
    case 'give': return resourceCommand(interaction, true);
    case 'remove': return resourceCommand(interaction, false);
    case 'set_position': {
      const caseId = interaction.options.getInteger('case', true);
      const userId = target().id;
      await adminService.setPosition(userId, caseId);
      clearPendingTimer(userId);
      console.log(`[ADMIN] Joueur ${userId} téléporté case ${caseId} par ${interaction.user.id}.`);
      await editReply(interaction, `📍 <@${userId}> a été téléporté sur la case ${caseId}.`);
      return;
    }
    case 'kick':
      await editReply(interaction, {
        content: `⚠️ **Êtes-vous sûr de vouloir supprimer définitivement <@${target().id}> de cette saison ?** Toutes ses données seront perdues.`,
        components: [new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder().setCustomId(`admin_kick_confirm_${target().id}`).setLabel('Oui, exclure définitivement').setStyle(ButtonStyle.Danger),
          new ButtonBuilder().setCustomId('admin_kick_cancel').setLabel('Annuler').setStyle(ButtonStyle.Secondary))],
      });
      return;
    case 'reset_cooldown': {
      const userId = target().id;
      await adminService.resetCooldown(userId);
      console.log(`[ADMIN] Cooldown réinitialisé pour ${userId} par ${interaction.user.id}.`);
      await editReply(interaction, `⏳ Le cooldown de <@${userId}> a été réinitialisé. Il peut rejouer immédiatement.`);
      return;
    }
    case 'tour': {
      const numero = interaction.options.getInteger('numero', true);
      await adminService.setTour(numero);
      console.log(`[ADMIN] Tour défini à ${numero} par ${interaction.user.id}.`);
      await editReply(interaction, `Le tour a été défini sur **${numero}**.`);
      return;
    }
    case 'open_black_market': {
      const planning = resolvePlanning(await Plateau.findByPk(1));
      if (!isBlackMarketDay(gameNow(), planning)) {
        throw new GameRuleError('NOT_SUNDAY', `Cette commande ne peut être utilisée que le ${formatWeekday(planning.blackMarket.day)} !`);
      }
      if (!await handleSunday11hBlackMarket(interaction.client, true)) {
        throw new GameRuleError('CLOSED', "Le Marché Noir n'est pas disponible (déjà ouvert aujourd'hui, saison inactive, mode sans boutique ou désactivé par la configuration de saison).");
      }
      console.log(`[ADMIN] Marché Noir ouvert manuellement par ${interaction.user.id}.`);
      await editReply(interaction, '✅ Le Marché Noir a été ouvert manuellement avec succès et tous les joueurs ont été débloqués.');
      return;
    }
    case 'open_bets':
      return openSaturdayManual(interaction, true);
    case 'annuler_tour': {
      const userId = target().id;
      const { tour } = await adminService.undoTurn(userId);
      clearPendingTimer(userId);
      console.log(`[ADMIN] Tour ${tour} annulé pour ${userId} par ${interaction.user.id}.`);
      await editReply(interaction, `🔄 **Tour annulé !** <@${userId}> a été remis dans son état initial du tour ${tour}. Il peut maintenant rejouer.`);
      await announce(interaction.client, `🔄 **ANNULATION DE TOUR** : Le tour de <@${userId}> a été annulé par un admin. Il a été remis dans son état initial.`);
      return;
    }
    default: throw new GameRuleError('UNKNOWN', `Sous-commande inconnue : ${subcommand}`);
  }
}
