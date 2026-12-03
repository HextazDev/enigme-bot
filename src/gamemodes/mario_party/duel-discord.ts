import { ActionRowBuilder, ButtonBuilder, ButtonStyle, Client, MessageFlags, ModalBuilder, ModalSubmitInteraction, StringSelectMenuBuilder, TextInputBuilder, TextInputStyle } from 'discord.js';
import { ids, numericChoice, selectedValue } from '../../discord/custom-ids';
import { ChannelHost, alertChannel, announce, sendDirectMessages } from '../../discord/channels';
import { ReplyTarget, editGameReply } from '../../discord/game-view';
import { armPendingTimer, clearPendingTimer } from '../../discord/pending-timers';
import { GameRuleError, MarioDuelPending } from '../../domain/types';
import { afterGameAction } from '../../game/transaction';
import * as boardDuel from '../../services/board-duel';
import { GameComponent, Prompt } from '../mode-interface';
import { DUEL_MINIGAMES } from './duels';
import config = require('../../config');

/** Discord presentation of the 1v1 board duels (#74). Rules live in duels.ts, transactions in services/board-duel.ts. */

export interface DuelActor { id: string; username: string }
type DuelClient = ChannelHost & Pick<Client, 'users'>;

const button = (id: string, label: string, style: ButtonStyle) => new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style);
const mention = (id: string) => `<@${id}>`;
const coins = (n: number) => `${n} pièce${n > 1 ? 's' : ''}`;
/** A stake never exceeds a balance: the input is sized on the cap, and the submit accepts that many digits at most. */
const STAKE_MAX_DIGITS = String(Number.MAX_SAFE_INTEGER).length;
export const stakeMaxLength = (cap: number) => Math.min(String(cap).length, STAKE_MAX_DIGITS);

export const DUEL_PLAY_BUTTON_LABEL = '⚔️ Jouer mon Duel';
export function duelPlayRow(): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(button(ids.duelPlay.encode(null), DUEL_PLAY_BUTTON_LABEL, ButtonStyle.Danger));
}

/** Private prompt of a duel set-up. `names` maps discord ids to usernames when known (select labels cannot render mentions). */
export function duelPrompt(pending: MarioDuelPending, names: ReadonlyMap<string, string> = new Map()): Prompt {
  if (pending.type === 'duel_pick_target') {
    const label = (id: string, index: number) => (names.get(id) ?? `Adversaire ${index + 1}`).slice(0, 100);
    return {
      content: `⚔️ **Duel !** Choisis ton adversaire *(60 s, sinon tirage au hasard)* :\n${pending.candidates.map((id, index) => `${index + 1}. ${mention(id)}`).join('\n')}`,
      components: [new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder().setCustomId(ids.duelTarget.encode(pending.token)).setPlaceholder('Choisis ton adversaire')
          .addOptions(pending.candidates.map((id, index) => ({ label: label(id, index), value: id })))),
      ],
    };
  }
  if (pending.type === 'duel_pick_game') {
    const row = new ActionRowBuilder<ButtonBuilder>();
    for (const id of pending.games) {
      const game = DUEL_MINIGAMES.get(id);
      if (game) row.addComponents(button(ids.duelGame.encode({ token: pending.token, gameId: id }), `${game.emoji} ${game.name}`, ButtonStyle.Primary));
    }
    return { content: `⚔️ **Duel contre ${mention(pending.opponentId)} !** Choisis le mini-jeu *(60 s, sinon le premier)* :`, components: [row] };
  }
  return {
    content: `⚔️ **Duel contre ${mention(pending.opponentId)} !** Fixe ta mise : entre 1 pièce et le solde du moins riche de vous deux *(60 s, sinon mise par défaut)*.`,
    components: [new ActionRowBuilder<ButtonBuilder>().addComponents(
      button(ids.duelStakeModal.encode(pending.token), '✍️ Choisir ma mise', ButtonStyle.Primary),
      button(ids.duelStakeDefault.encode(pending.token), 'Mise par défaut', ButtonStyle.Secondary))],
  };
}

async function usernames(client: DuelClient, idsToResolve: readonly string[]): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  for (const id of idsToResolve) {
    try { names.set(id, (await client.users.fetch(id)).username); }
    catch (error) { console.warn(`[WARN] Nom indisponible pour ${id} :`, error); }
  }
  return names;
}

function verdictLine(resolution: boardDuel.DuelResolution): string {
  const { duel, payout } = resolution;
  if (payout.winner === 'challenger') return `🏆 ${mention(duel.challengerId)} remporte le pot de **${coins(duel.pot)}** !`;
  if (payout.winner === 'opponent') return `🏆 ${mention(duel.opponentId)} remporte le pot de **${coins(duel.pot)}** !`;
  return `🤝 Égalité : chacun récupère sa mise de **${coins(duel.stake)}**.`;
}

/** Public text of a settled duel (verdict, forfeit, double forfeit). */
export function formatDuelResolution(resolution: boardDuel.DuelResolution): string {
  const { duel, verdict, reason, runs } = resolution;
  const title = `⚔️ **Duel ${mention(duel.challengerId)} vs ${mention(duel.opponentId)}**`;
  if (reason === 'deadline' && verdict === 'refund') return `${title} : personne n'a joué sa manche avant la fin du tour. Chacun récupère sa mise de **${coins(duel.stake)}**.`;
  const score = runs?.challenger && runs.opponent && reason !== 'deadline'
    ? ` (${runs.challenger.score} vs ${runs.opponent.score} bonne(s) réponse(s))`
    : '';
  const forfeit = reason === 'deadline' && (!runs?.challenger || !runs.opponent || runs.challenger.answeredCount === 0 || runs.opponent.answeredCount === 0)
    ? ' *(victoire par forfait : son adversaire n’a pas joué avant la fin du tour)*'
    : '';
  return `${title}${score} : ${verdictLine(resolution)}${forfeit}`;
}

export async function announceDuelResolutions(client: ChannelHost | null | undefined, resolutions: readonly boardDuel.DuelResolution[]): Promise<void> {
  for (const resolution of resolutions) await announce(client, formatDuelResolution(resolution));
}

/** Show the result of a duel set-up step (new choice, started duel, nothing to do) after the private text `prefix`. */
export async function presentDuelStep(client: DuelClient, actor: DuelActor, step: boardDuel.DuelStep, target: ReplyTarget | null, prefix = ''): Promise<void> {
  const head = prefix ? `${prefix}\n\n` : '';
  if (step.kind === 'pending') {
    const names = step.pending.type === 'duel_pick_target' ? await usernames(client, step.pending.candidates) : new Map<string, string>();
    const prompt = duelPrompt(step.pending, names);
    await editGameReply(target, { content: `${head}${prompt.content}`, components: prompt.components });
    const token = step.pending.token;
    await armPendingTimer(actor.id, () => expireDuel(client, actor, token, target));
    return;
  }
  clearPendingTimer(actor.id);
  if (step.kind === 'skipped') {
    const why: Record<boardDuel.DuelSkipReason, string> = {
      no_coins: "tu n'as plus de pièce à miser",
      busy: 'tu as déjà un duel en cours ce tour-ci',
      no_opponent: "aucun adversaire n'est disponible (actif, avec des pièces et sans duel en cours)",
    };
    // Only a real lack of opponent is public news; a broke or busy challenger is told privately.
    if (step.reason === 'no_opponent') await announce(client, `⚔️ Case Duel : ${mention(actor.id)} ne trouve personne à défier, le duel est annulé.`);
    await editGameReply(target, { content: `${head}⚔️ Pas de duel : ${why[step.reason]}.` });
    return;
  }
  const { start } = step;
  const { duel } = start;
  const stakeText = `mise **${coins(duel.stake)}** chacun (pot **${coins(duel.pot)}**)`;
  if (start.mode === 'dice') {
    await announce(client, `⚔️ **DUEL !** ${mention(duel.challengerId)} défie ${mention(duel.opponentId)} — ${stakeText}.\n🎲 Duel de dés : ${mention(duel.challengerId)} **${start.dice.challengerRoll}** vs ${mention(duel.opponentId)} **${start.dice.opponentRoll}** !\n${verdictLine(start.resolution)}`);
    const { available, required, reserved, alert } = start.fallback;
    if (alert) {
      const reserve = reserved > 0 ? ` dont ${reserved} réservées au Grand Quiz de samedi` : '';
      await alertMj(client, `⚠️ **Banque QCM insuffisante pour un Duel 1v1** (${available} questions en stock${reserve}, ${required} nécessaires par duel) : repli automatique sur des duels de dés jusqu'à la fin du tour. Pensez à alimenter la banque QCM.`);
    }
    await editGameReply(target, { content: `${head}🎲 Pas assez de questions en stock : duel de dés instantané !\n${verdictLine(start.resolution)}` });
    return;
  }
  await announce(client, `⚔️ **DUEL !** ${mention(duel.challengerId)} défie ${mention(duel.opponentId)} — ${stakeText}.\n🧠 Quiz 1v1 (${start.questionCount} questions) sur la WebApp : chacun joue sa manche avec \`/jouer\` → « ${DUEL_PLAY_BUTTON_LABEL} ». Verdict dès que les deux ont joué, sinon à la fin du tour (forfait).`);
  await afterGameAction(async () => {
    await sendDirectMessages(client, [duel.opponentId],
      `⚔️ ${actor.username} t'a défié en **Duel 1v1** (mise ${coins(duel.stake)}, déjà prélevée) ! Ouvre \`/jouer\` puis « ${DUEL_PLAY_BUTTON_LABEL} » pour recevoir ton lien. Tant que ta manche n'est pas jouée, ton lancer de dé est bloqué.`,
      { logPrefix: '[GAME]', warnLabel: 'MP de duel' });
  }, { ordered: false });
  await editGameReply(target, { content: `${head}⚔️ **Duel lancé contre ${mention(duel.opponentId)} !** Ta mise de ${coins(duel.stake)} est en séquestre. Joue ta manche quand tu veux avant la fin du tour :`, components: [duelPlayRow()] });
}

async function alertMj(client: ChannelHost, text: string): Promise<void> {
  await afterGameAction(async () => {
    try {
      const channel = await alertChannel(client);
      if (!channel) { console.warn('[WARN] Alerte duel : salon d’alerte indisponible ou non configuré.'); return; }
      await channel.send(`${config.mjUserId ? `<@${config.mjUserId}> ` : ''}${text}`);
    } catch (error) { console.warn('[WARN] Alerte duel non délivrée :', error); }
  }, { ordered: false });
}

/** Timer expiry (also re-armed after a restart with `target = null`). */
export async function expireDuel(client: DuelClient, actor: DuelActor, token: string, target: ReplyTarget | null): Promise<void> {
  const step = await boardDuel.expireDuelPending(actor.id, token);
  if (!step) return;
  await announce(client, `⏰ **${actor.username}** a trop hésité : le duel se règle automatiquement.`);
  await presentDuelStep(client, actor, step, target, '⏰ Temps écoulé : le choix par défaut a été appliqué.');
}

async function playDuel(i: GameComponent): Promise<void> {
  const issued = await boardDuel.issueBoardDuelMagicLink(i.user.id);
  if (issued.alreadyCompleted) {
    await afterGameAction(() => i.followUp({ content: '✅ Tu as déjà joué ta manche : le verdict tombe dès que ton adversaire a joué (ou à la fin du tour).', flags: MessageFlags.Ephemeral }));
    return;
  }
  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(new ButtonBuilder().setLabel('🧠 Ouvrir mon Quiz 1v1').setStyle(ButtonStyle.Link).setURL(issued.url));
  await afterGameAction(() => i.followUp({
    content: `🔐 Voici ton **lien personnel** pour ta manche de duel (mise ${coins(issued.duel.stake)}, ne le partage pas). Les questions sont chronométrées dès que tu commences.`,
    components: [row],
    flags: MessageFlags.Ephemeral,
  }));
}

/** Handle `duel_*` components. False when the customId is not a duel one. */
export async function handleDuelComponent(i: GameComponent): Promise<boolean> {
  const id = i.customId;
  const actor = { id: i.user.id, username: i.user.username };
  if (id === 'duel_play') {
    await playDuel(i);
    return true;
  }
  if (i.isStringSelectMenu() && id.startsWith('duel_target_')) {
    const step = await boardDuel.chooseDuelTarget(actor.id, ids.duelTarget.decode(id), selectedValue(i.values));
    await presentDuelStep(i.client, actor, step, i);
    return true;
  }
  if (id.startsWith('duel_game_')) {
    const { token, gameId } = ids.duelGame.decode(id);
    await presentDuelStep(i.client, actor, await boardDuel.chooseDuelGame(actor.id, token, gameId), i);
    return true;
  }
  if (id.startsWith('duel_stake_default_')) {
    await presentDuelStep(i.client, actor, await boardDuel.chooseDuelStake(actor.id, ids.duelStakeDefault.decode(id), null), i);
    return true;
  }
  if (i.isButton() && id.startsWith('duel_stake_modal_')) {
    // Declared in opensModal: showModal is the initial response, so only a quick read happens before it.
    const token = ids.duelStakeModal.decode(id);
    const bounds = await boardDuel.duelStakeBounds(actor.id, token);
    const input = new TextInputBuilder().setCustomId('stake').setLabel(`Mise (1 à ${bounds.cap} pièces)`.slice(0, 45))
      .setStyle(TextInputStyle.Short).setRequired(true).setMinLength(1).setMaxLength(stakeMaxLength(bounds.cap)).setValue(String(bounds.defaultStake));
    await i.showModal(new ModalBuilder().setCustomId(ids.duelStakeSubmit.encode(token)).setTitle('Mise du duel')
      .addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(input)));
    return true;
  }
  return false;
}

/** Stake modal submit (acknowledged by the boundary with an ephemeral deferred reply). */
export async function handleDuelStakeModal(i: ModalSubmitInteraction): Promise<void> {
  const token = ids.duelStakeSubmit.decode(i.customId);
  const raw = i.fields.getTextInputValue('stake').trim();
  // Digits only, as long as the modal allows; the escrow re-checks 1..cap against the balances re-read in its transaction.
  if (!/^\d+$/.test(raw) || raw.length > STAKE_MAX_DIGITS) throw new GameRuleError('STAKE', 'La mise doit être un nombre entier de pièces.');
  const actor = { id: i.user.id, username: i.user.username };
  await presentDuelStep(i.client, actor, await boardDuel.chooseDuelStake(actor.id, token, numericChoice(raw)), i);
}
