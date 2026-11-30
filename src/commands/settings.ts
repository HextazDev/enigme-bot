import { editReply } from '../discord/replies';
import { ChatInputCommandInteraction, EmbedBuilder, SlashCommandBuilder } from 'discord.js';
import { Plateau } from '../db/models';
import { formatHoursDelta, resolvePlanning } from '../domain/schedule';
import { updateSettings } from '../services/player';

export const data = new SlashCommandBuilder()
  .setName('settings')
  .setDescription('Modifier tes paramètres pour recevoir des rappels automatiques.')
  .addBooleanOption(option => option.setName('rappel_enigme').setDescription('Recevoir un MP quand le délai de 30 min pour faire un nouveau /deviner est fini.').setRequired(false))
  .addBooleanOption(option => option.setName('rappel_tour').setDescription("Recevoir un MP avant la fin du tour si tu n'as pas encore joué.").setRequired(false));

export async function execute(interaction: ChatInputCommandInteraction): Promise<void> {
  const joueur = await updateSettings(interaction.user.id, {
    guess: interaction.options.getBoolean('rappel_enigme'),
    turn: interaction.options.getBoolean('rappel_tour'),
  });
  const planning = resolvePlanning(await Plateau.findByPk(1));
  const deltaLabel = formatHoursDelta(planning.enigma.publishHour - planning.enigma.reminderHour);
  const embed = new EmbedBuilder().setTitle('⚙️ Tes Paramètres de Rappel').setColor('#3498db')
    .addFields(
      { name: 'Rappel Énigme (30 min)', value: joueur.auto_remind_guess ? '✅ Activé' : '❌ Désactivé', inline: true },
      { name: `Rappel Fin de Tour (${deltaLabel} avant)`, value: joueur.auto_remind_turn ? '✅ Activé' : '❌ Désactivé', inline: true })
    .setFooter({ text: 'Utilise /settings en ajoutant les options pour modifier ces valeurs.' });
  await editReply(interaction, { embeds: [embed] });
}
