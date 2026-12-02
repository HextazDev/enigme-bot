import { editReply } from './replies';
import { ids, selectedValue } from './custom-ids';
import { ActionRowBuilder, ButtonBuilder, ButtonInteraction, ButtonStyle, EmbedBuilder, ModalSubmitInteraction, StringSelectMenuBuilder, StringSelectMenuInteraction } from 'discord.js';
import { SEASON_PRESET_LIST, getSeasonPreset, isBuiltinPreset } from '../domain/season-config';
import { GameRuleError } from '../domain/types';
import { catchUpSaturdayBets } from '../game/cron';
import { getMapsForMode, getMode, getVariantsForMode } from '../gamemodes/registry';
import * as adminService from '../services/admin';
import { programEnigma } from '../services/enigma';
import { invalidateBoardCache } from '../utils/canvas';
import { announce } from './channels';
import { clearAllPendingTimers, clearPendingTimer } from './pending-timers';
import config = require('../config');

const optional = (value: string) => (value.trim() ? value.trim() : null);

export async function handleProgrammerEnigmeModal(interaction: ModalSubmitInteraction): Promise<void> {
  const field = (id: string) => interaction.fields.getTextInputValue(id);
  const text = field('enigme_text');
  const answer = field('reponse');
  const hints: [string | null, string | null, string | null] = [optional(field('indice_1')), optional(field('indice_2')), optional(field('indice_3'))];
  const autoValidate = interaction.customId === 'modal_programmer_enigme:auto';
  const { nextPublicationLabel } = await programEnigma({ text, answer, hints, autoValidate, authorId: interaction.user.id });
  console.log(`[ADMIN] Énigme programmée par ${interaction.user.id} (${hints.filter(Boolean).length} indice(s), autoValidate=${autoValidate}).`);
  await editReply(interaction, { content: `✅ **Énigme programmée avec succès !**\n\n📝 **Titre :** ${text.split('\n')[0] || 'Énigme du jour'}\n🔑 **Réponse :** ${answer.trim()}\n`
    + `💡 **Indices :** ${hints.filter(Boolean).length} indice(s) programmé(s)\n`
    + `🤖 **Auto-validation :** ${autoValidate ? 'activée' : 'manuelle (MJ)'}\n\n📣 L'énigme sera publiée automatiquement **${nextPublicationLabel}** dans le salon énigme.` });
}

const START_FORCE_SUFFIX = '::force';
const withStartForce = (customId: string, force: boolean) => (force ? `${customId}${START_FORCE_SUFFIX}` : customId);

async function startWizard(i: StringSelectMenuInteraction | ButtonInteraction): Promise<void> {
  const rawId = i.customId;
  const wantsForce = rawId.endsWith(START_FORCE_SUFFIX);
  if (wantsForce && !config.devMode) {
    throw new GameRuleError('DEV_ONLY', "Le forçage de `/admin start` n'est disponible qu'en mode développement (`DEV_MODE=1`).");
  }
  const id = wantsForce ? rawId.slice(0, -START_FORCE_SUFFIX.length) : rawId;
  if (id === 'admin_start_cancel') {
    await editReply(i, { content: "❌ **Initialisation annulée.** Le plateau actuel n'a pas été modifié.", embeds: [], components: [] });
    return;
  }
  const force = config.devMode && wantsForce;
  if (!force && !id.startsWith('admin_start_confirm::')) {
    await adminService.assertCanStartSeason();
  }
  if (i.isStringSelectMenu() && id === 'admin_start_mode') {
    const mode = getMode(selectedValue(i.values));
    if (!mode) throw new GameRuleError('MODE', 'Mode de jeu introuvable !');
    const variants = getVariantsForMode(mode.id);
    const embed = new EmbedBuilder().setTitle('🎮 Initialisation du Plateau - Étape 2/4').setColor('#5865F2').setFooter({ text: 'Étape 2 sur 4 — Sélection de la Variante' })
      .setDescription(`Vous avez choisi le mode **${mode.name}**.\n\nSélectionnez maintenant la **variante de règles** à appliquer.`)
      .addFields(variants.map(v => ({ name: `📜 ${v.name}`, value: `Variante de jeu disponible pour le mode ${mode.name}.` })));
    const select = new StringSelectMenuBuilder().setCustomId(withStartForce(`admin_start_variant_${mode.id}`, force)).setPlaceholder('Sélectionnez la variante...')
      .addOptions(variants.map(v => ({ label: v.name, value: v.id, description: `Lancer la variante ${v.name}` })));
    await editReply(i, { embeds: [embed], components: [new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(select)] });
  } else if (i.isStringSelectMenu() && id.startsWith('admin_start_variant_')) {
    const mode = getMode(id.slice('admin_start_variant_'.length));
    const variant = mode && mode.variants[selectedValue(i.values)];
    if (!mode || !variant) throw new GameRuleError('VARIANT', 'Mode ou variante introuvable !');
    const maps = getMapsForMode(mode.id);
    const embed = new EmbedBuilder().setTitle('🎮 Initialisation du Plateau - Étape 3/4').setColor('#5865F2').setFooter({ text: 'Étape 3 sur 4 — Sélection de la Map' })
      .setDescription(`Mode : **${mode.name}** | Variante : **${variant.name}**\n\nSélectionnez maintenant la **map (plateau)** sur laquelle se déroulera la partie.`)
      .addFields(maps.map(m => ({ name: `🗺️ ${m.name}`, value: `Plateau de jeu "${m.name}" avec ses propres coordonnées de cases.` })));
    const select = new StringSelectMenuBuilder().setCustomId(withStartForce(ids.adminMap.encode({ modeId: mode.id, variantId: variant.id }), force)).setPlaceholder('Sélectionnez la map...')
      .addOptions(maps.map(m => ({ label: m.name, value: m.id, description: `Charger la map ${m.name}` })));
    await editReply(i, { embeds: [embed], components: [new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(select)] });
  } else if (i.isStringSelectMenu() && id.startsWith('admin_start_map::')) {
    const { modeId, variantId } = ids.adminMap.decode(id);
    const mode = getMode(modeId);
    const variant = mode?.variants[variantId];
    const map = mode?.maps[selectedValue(i.values)];
    if (!mode || !variant || !map) throw new GameRuleError('PARAMS', "Paramètres d'initialisation invalides !");
    const presetDesc = (presetId: typeof SEASON_PRESET_LIST[number]['id'], fallback: string) => {
      if (mode.hasStars) return fallback;
      const presetCfg = getSeasonPreset(presetId);
      return `${presetCfg.season.maxTours} tours, mode fantôme après ${presetCfg.season.ghostAfterDays} tour(s) inactif(s).`;
    };
    const embed = new EmbedBuilder().setTitle('🎮 Initialisation du Plateau - Étape 4/4').setColor('#5865F2').setFooter({ text: 'Étape 4 sur 4 — Sélection du Preset de Saison' })
      .setDescription(mode.hasStars
        ? `Mode : **${mode.name}** | Variante : **${variant.name}** | Map : **${map.name}**\n\nSélectionnez maintenant le **preset de règles** (durée, économie, catalogue d'objets).`
        : `Mode : **${mode.name}** | Variante : **${variant.name}** | Map : **${map.name}**\n\nSélectionnez maintenant le **preset de rythme** (durée de saison et seuil fantôme).`)
      .addFields(SEASON_PRESET_LIST.map(p => ({ name: `${p.emoji} ${p.name}`, value: presetDesc(p.id, p.description) })));
    const select = new StringSelectMenuBuilder().setCustomId(withStartForce(ids.adminPreset.encode({ modeId, variantId, mapId: map.id }), force)).setPlaceholder('Sélectionnez le preset...')
      .addOptions(SEASON_PRESET_LIST.map(p => ({ label: p.name, value: p.id, description: presetDesc(p.id, p.description).slice(0, 100), emoji: p.emoji })));
    await editReply(i, { embeds: [embed], components: [new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(select)] });
  } else if (i.isStringSelectMenu() && id.startsWith('admin_start_preset::')) {
    const { modeId, variantId, mapId } = ids.adminPreset.decode(id);
    const presetRaw = selectedValue(i.values);
    const mode = getMode(modeId);
    const variant = mode?.variants[variantId];
    const map = mode?.maps[mapId];
    if (!mode || !variant || !map || !isBuiltinPreset(presetRaw)) throw new GameRuleError('PARAMS', "Paramètres d'initialisation invalides !");
    const presetMeta = SEASON_PRESET_LIST.find(p => p.id === presetRaw);
    const cfg = getSeasonPreset(presetRaw);
    const presetSummary = mode.hasStars
      ? `max ${cfg.season.maxTours} tours, Étoile ${cfg.economy.starPrice}p, inventaire ${cfg.economy.inventoryLimit}`
      : `max ${cfg.season.maxTours} tours, fantôme ${cfg.season.ghostAfterDays} tour(s)`;
    const forceNote = force ? '\n\n🧪 **[DEV — MODE FORCÉ]** La saison en cours sera écrasée sans archivage au Hall of Fame.' : '';
    const embed = new EmbedBuilder().setTitle("⚠️ Confirmation de l'initialisation").setColor('#FF9900')
      .setDescription(`Veuillez confirmer le lancement de la saison avec les paramètres suivants :\n\n`
        + `• **Mode de jeu :** ${mode.emoji} **${mode.name}**\n`
        + `• **Variante :** 📜 **${variant.name}**\n`
        + `• **Map / Plateau :** 🗺️ **${map.name}**\n`
        + `• **Preset de saison :** ${presetMeta?.emoji ?? '⚙️'} **${presetMeta?.name ?? presetRaw}** *(${presetSummary})*\n\n`
        + `🚨 **ATTENTION :** Confirmer lancera une réinitialisation complète de la base de données. Tous les joueurs inscrits seront supprimés et les scores remis à zéro !${forceNote}`);
    await editReply(i, { embeds: [embed], components: [new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId(withStartForce(ids.adminConfirm.encode({ modeId, variantId, mapId, presetId: presetRaw }), force)).setLabel('Confirmer et lancer').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId('admin_start_cancel').setLabel('Annuler').setStyle(ButtonStyle.Danger))] });
  } else if (id.startsWith('admin_start_confirm::')) {
    const { modeId, variantId, mapId, presetId } = ids.adminConfirm.decode(id);
    const mode = getMode(modeId);
    if (!mode || !isBuiltinPreset(presetId)) throw new GameRuleError('PARAMS', 'Impossible de démarrer : paramètres introuvables !');
    const { star, seasonConfig } = await adminService.startSeason(modeId, variantId, mapId, undefined, presetId, undefined, { force });
    clearAllPendingTimers();
    invalidateBoardCache();
    console.log(`[ADMIN] Nouvelle saison initialisée (${modeId}/${variantId}/${mapId}/preset=${presetId}${force ? ', force=true' : ''}) par ${i.user.id}.`);
    const starConfirm = mode.hasStars ? `\nL'étoile a été placée sur la case **${star}**.` : '';
    await editReply(i, { embeds: [], components: [], content: `🎉 **La saison a été initialisée avec succès !**\n\n• **Mode :** ${mode.emoji} **${mode.name}**\n• **Variante :** 📜 **${variantId}**\n• **Map :** 🗺️ **${mapId}**\n• **Preset :** ⚙️ **${seasonConfig.preset}** (${seasonConfig.season.maxTours} tours)${starConfirm}\nLe plateau est prêt à accueillir les joueurs ! Utilisez \`/jouer\` pour rejoindre la partie.` });
    const ping = config.roleEnigmeId ? `<@&${config.roleEnigmeId}> ` : '';
    const starLine = mode.hasStars ? `\n🌟 L'étoile a atterri sur la case **${star}** !\n` : '';
    await announce(i.client, `🏁 ${ping}**UNE NOUVELLE SAISON COMMENCE !** 🏁\n\nLe plateau a été réinitialisé par un administrateur avec les configurations suivantes :\n• **Mode de jeu :** ${mode.emoji} **${mode.name}**\n• **Variante :** 📜 **${variantId}**\n• **Map / Plateau :** 🗺️ **${mapId}**\n• **Preset :** ⚙️ **${seasonConfig.preset}** (${seasonConfig.season.maxTours} tours)\n${starLine}\nTous les scores sont remis à zéro. Utilisez la commande \`/jouer\` pour rejoindre la partie et faire partie de l'aventure ! Bonne chance à tous ! 🎲✨`);
    await catchUpSaturdayBets(i.client);
  } else throw new GameRuleError('UNKNOWN', 'Action non disponible.');
}

export async function handleAdminComponent(i: StringSelectMenuInteraction | ButtonInteraction): Promise<void> {
  const id = i.customId;
  if (id.startsWith('admin_start_')) return startWizard(i);
  if (id.startsWith('admin_kick_confirm_')) {
    const userId = id.slice('admin_kick_confirm_'.length);
    await adminService.kickPlayer(userId);
    clearPendingTimer(userId);
    console.log(`[ADMIN] Joueur ${userId} exclu.`);
    await editReply(i, { content: `✅ Le joueur <@${userId}> a été définitivement supprimé de la base de données.`, components: [] });
  } else if (id === 'admin_kick_cancel') {
    await editReply(i, { content: "❌ L'exclusion a été annulée.", components: [] });
  } else if (i.isStringSelectMenu() && id.startsWith('admin_give_objet_')) {
    const userId = id.slice('admin_give_objet_'.length);
    const item = selectedValue(i.values);
    await adminService.giveItem(userId, item);
    console.log(`[ADMIN] Objet "${item}" donné à ${userId}.`);
    await editReply(i, { content: `✅ L'objet "${item}" a été donné à <@${userId}>.`, components: [] });
  } else if (i.isStringSelectMenu() && id.startsWith('admin_remove_objet_')) {
    const userId = id.slice('admin_remove_objet_'.length);
    const item = selectedValue(i.values);
    await adminService.removeItem(userId, item);
    console.log(`[ADMIN] Objet "${item}" retiré à ${userId}.`);
    await editReply(i, { content: `✅ L'objet "${item}" a été retiré à <@${userId}>.`, components: [] });
  } else throw new GameRuleError('UNKNOWN', 'Action non disponible.');
}
