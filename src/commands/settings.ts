import { ActionRowBuilder, ButtonBuilder, ButtonInteraction, ButtonStyle, ChatInputCommandInteraction, EmbedBuilder, InteractionEditReplyOptions, SlashCommandBuilder } from 'discord.js';
import { Joueur } from '../db/models';
import { ids } from '../discord/custom-ids';
import { editReply } from '../discord/replies';
import { GamePlanning, formatHour, formatHoursDelta } from '../domain/schedule';
import { ReminderSettingKey, loadSettings, toggleSetting } from '../services/player';

export const data = new SlashCommandBuilder()
  .setName('settings')
  .setDescription('Ouvre le panneau interactif de tes préférences et notifications.');

function toggleButton(key: ReminderSettingKey, label: string, enabled: boolean): ButtonBuilder {
  return new ButtonBuilder()
    .setCustomId(ids.settingsToggle.encode(key))
    .setLabel(`${enabled ? '✅' : '❌'} ${label}`)
    .setStyle(enabled ? ButtonStyle.Success : ButtonStyle.Secondary);
}

function buildSettingsPanel(joueur: Joueur, planning: GamePlanning): InteractionEditReplyOptions {
  const deltaLabel = formatHoursDelta(planning.enigma.publishHour - planning.enigma.reminderHour);
  const closeLabel = formatHour(planning.enigma.closeHour);
  const embed = new EmbedBuilder()
    .setTitle('⚙️ Tes Paramètres de Rappel')
    .setColor('#3498db')
    .addFields(
      { name: '⏳ Rappel Énigme (30 min)', value: joueur.auto_remind_guess ? '✅ Activé' : '❌ Désactivé', inline: true },
      { name: `⏰ Rappel Fin de Tour (${deltaLabel} avant)`, value: joueur.auto_remind_turn ? '✅ Activé' : '❌ Désactivé', inline: true },
      { name: `🎲 Ouverture du Plateau (${closeLabel})`, value: joueur.auto_remind_plateau_open ? '✅ Activé' : '❌ Désactivé', inline: true },
    )
    .setFooter({ text: 'Clique sur les boutons ci-dessous pour activer ou désactiver chaque notification en 1 clic.' });

  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    toggleButton('guess', 'Rappel Énigme (30 min)', joueur.auto_remind_guess),
    toggleButton('turn', 'Rappel Fin de Tour', joueur.auto_remind_turn),
    toggleButton('plateau', `Ouverture Plateau (${closeLabel})`, joueur.auto_remind_plateau_open),
  );
  return { embeds: [embed], components: [row] };
}

export async function execute(interaction: ChatInputCommandInteraction): Promise<void> {
  const { joueur, planning } = await loadSettings(interaction.user.id);
  await editReply(interaction, buildSettingsPanel(joueur, planning));
}

export async function handleSettingsToggle(interaction: ButtonInteraction): Promise<void> {
  const key = ids.settingsToggle.decode(interaction.customId);
  const { joueur, planning } = await toggleSetting(interaction.user.id, key);
  await editReply(interaction, buildSettingsPanel(joueur, planning));
}
