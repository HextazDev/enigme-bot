import { MARIO_BONUS_DIE_META, SPECIAL_DIE_LABELS, isSpecialDieType } from '../../domain/dice';
import { ChestKind } from '../../domain/types';
import { LandingEvent } from './events';
import type { ChestResolution, PushYourLuckResolution } from './minigames';
import type { TurnRollBreakdown } from './rules';
import type { DropItemResolution, ItemUse } from './turn';

const CHEST_ICONS: Record<ChestKind, string> = { tresor: '🥇 Trésor', modeste: '🥈 +5p', malus: '💣 Piège' };

export function formatRollHeader(actorId: string, roll: TurnRollBreakdown): string {
  const mention = `**<@${actorId}>**`;
  const capNote = roll.limited ? ' *(plafonné à 3)*' : '';
  const unit = roll.total > 1 ? 'cases' : 'case';
  if (roll.bonusDie) {
    const meta = MARIO_BONUS_DIE_META[roll.bonusDie];
    const baseLabel = isSpecialDieType(roll.baseDieType)
      ? `${SPECIAL_DIE_LABELS[roll.baseDieType]} : **${roll.baseRoll}**${capNote}`
      : `Lancer de base : **${roll.baseRoll}**${capNote}`;
    const mushPart = roll.mushroomBonus > 0 ? ` | 🍄 Champignon : **+${roll.mushroomBonus}**` : '';
    return `🎲 ${mention} — ${baseLabel} | ${meta.icon} ${meta.label} : **${roll.bonusRoll}**${mushPart} ➔ Déplacement : **${roll.total}** ${unit} !`;
  }
  if (isSpecialDieType(roll.baseDieType)) {
    const dieName = SPECIAL_DIE_LABELS[roll.baseDieType];
    if (roll.mushroomBonus > 0) {
      return `🎲 ${mention} utilise **${dieName}** (**${roll.baseRoll}**${capNote} + **${roll.mushroomBonus}** 🍄) et avance de **${roll.total}** ${unit}`;
    }
    return `🎲 ${mention} utilise **${dieName}** et fait un **${roll.total}**${capNote}`;
  }
  if (roll.limited) {
    const mushNote = roll.mushroomBonus > 0 ? `, +${roll.mushroomBonus} 🍄` : '';
    return `🎲 ${mention} a fait un **${roll.total}** *(dé plafonné à 3${mushNote})*`;
  }
  return `🎲 ${mention} a fait un **${roll.total}**`;
}

/** Combine a roll header (which may end with '!') with the arrival/stop clause without awkward '! et ...' punctuation. */
export function formatRollOutcome(header: string, actionClause: string): string {
  if (header.endsWith('!')) {
    const capitalized = actionClause.length > 0
      ? `${actionClause[0]!.toUpperCase()}${actionClause.slice(1)}`
      : actionClause;
    return `${header}\n➡️ ${capitalized}`;
  }
  return `${header} et ${actionClause}`;
}

export function formatDroppedItemMessages(
  actorId: string,
  resolution: DropItemResolution,
  timedOut: boolean,
): { privateText: string; publicText: string } {
  if (resolution.keptNew) {
    if (resolution.discardedName === null) {
      return {
        privateText: `🎒 Tu as récupéré **${resolution.receivedName}** dans ton inventaire !`,
        publicText: `🎁 **<@${actorId}>** a récupéré **${resolution.receivedName}** !`,
      };
    }
    return {
      privateText: `🎒 Tu as jeté **${resolution.discardedName}** et récupéré **${resolution.receivedName}** !`,
      publicText: `🎁 **<@${actorId}>** a remplacé **${resolution.discardedName}** par **${resolution.receivedName}** !`,
    };
  }
  if (timedOut) {
    return {
      privateText: `⏰ Temps écoulé ! Le dé spécial **${resolution.discardedName}** a été laissé sur la case ; ton inventaire reste intact.`,
      publicText: `⏰ **<@${actorId}>** n'a pas choisi à temps : **${resolution.discardedName}** reste sur le plateau.`,
    };
  }
  return {
    privateText: `🎒 Tu as laissé **${resolution.discardedName}** sur la case et conservé ton inventaire actuel.`,
    publicText: `🎒 **<@${actorId}>** a conservé son inventaire et laissé **${resolution.discardedName}** sur la case.`,
  };
}

export function formatChestReveal(chests: ChestResolution['chests']): string {
  return chests.map((kind, idx) => `Coffre ${idx + 1} : ${CHEST_ICONS[kind]}`).join(' · ');
}

export function formatChestMessages(
  actorId: string,
  outcome: ChestResolution,
  timedOut: boolean,
): { privateText: string; publicText: string } {
  const chestNum = outcome.choice + 1;
  const reveal = `*(${formatChestReveal(outcome.chests)})*`;
  let detail: string;
  if (outcome.kind === 'tresor_item') {
    detail = `🥇 **Trésor !** Objet remporté : **${outcome.itemName}** ! *(Solde : ${outcome.newCoins} 🪙)*`;
  } else if (outcome.kind === 'tresor_coins') {
    const fullNote = outcome.fallbackFromFull ? ' *(inventaire plein, converti en pièces)*' : '';
    detail = `🥇 **Trésor !** **+${outcome.coinsDelta} pièces**${fullNote} ! *(Total : ${outcome.newCoins} 🪙)*`;
  } else if (outcome.kind === 'modeste') {
    detail = `🥈 **Gain modeste !** **+${outcome.coinsDelta} pièces** ! *(Total : ${outcome.newCoins} 🪙)*`;
  } else {
    detail = outcome.loss > 0
      ? `💣 **Piège !** Perte de **${outcome.loss} pièce(s)** ! *(Reste : ${outcome.newCoins} 🪙)*`
      : `💣 **Piège !** Aucune pièce à perdre ! *(Reste : ${outcome.newCoins} 🪙)*`;
  }
  const prefix = timedOut ? `⏰ Temps écoulé ! Le bot ouvre le **Coffre ${chestNum}** au hasard : ` : `📦 **Coffre ${chestNum} ouvert !** `;
  const publicPrefix = timedOut
    ? `⏰ **<@${actorId}>** n'a pas choisi à temps aux **3 Coffres** ! Ouverture aléatoire du **Coffre ${chestNum}** : `
    : `🎁 **<@${actorId}>** ouvre le **Coffre ${chestNum}** aux **3 Coffres** : `;
  return {
    privateText: `${prefix}${detail}\n${reveal}`,
    publicText: `${publicPrefix}${detail}\n${reveal}`,
  };
}

export function formatPushMessages(
  actorId: string,
  resolution: Exclude<PushYourLuckResolution, { status: 'advanced' }>,
  newCoins: number,
  timedOut: boolean,
): { privateText: string; publicText: string } {
  if (resolution.status === 'secured') {
    const privateText = timedOut
      ? `⏰ Temps écoulé ! Ta cagnotte du Palier ${resolution.stage} est sécurisée automatiquement : **+${resolution.gained} pièces** ! *(Total : ${newCoins} 🪙)*`
      : `🛑 **Cagnotte sécurisée !** Tu remportes **+${resolution.gained} pièces** au Palier ${resolution.stage} ! *(Total : ${newCoins} 🪙)*`;
    const publicText = timedOut
      ? `⏰ **<@${actorId}>** n'a pas répondu à temps au **Stop-ou-Encore** : sa cagnotte du Palier ${resolution.stage} est sécurisée (**+${resolution.gained} pièces**). *(Total : ${newCoins} 🪙)*`
      : `🛑 **<@${actorId}>** sécurise sa cagnotte au **Stop-ou-Encore** (Palier ${resolution.stage}) et remporte **+${resolution.gained} pièces** ! *(Total : ${newCoins} 🪙)*`;
    return { privateText, publicText };
  }
  if (resolution.status === 'jackpot') {
    return {
      privateText: `🏆 **JACKPOT (Palier 3/3) !** Tu réussis le dernier palier et remportes **+${resolution.gained} pièces** ! *(Total : ${newCoins} 🪙)*`,
      publicText: `🏆 **JACKPOT !** <@${actorId}> réussit le **Palier 3** du **Stop-ou-Encore** et remporte **+${resolution.gained} pièces** ! *(Total : ${newCoins} 🪙)*`,
    };
  }
  return {
    privateText: `💥 **Perdu !** Le palier suivant échoue : ta cagnotte de ${resolution.lostPot} pièces retombe à **0 pièce**. *(Solde conservé : ${newCoins} 🪙)*`,
    publicText: `💥 **Perdu !** <@${actorId}> a tenté sa chance au **Stop-ou-Encore** et perd sa cagnotte de ${resolution.lostPot} pièces (**0 pièce** gagnée). *(Total : ${newCoins} 🪙)*`,
  };
}

export function formatItemUse(used: ItemUse): { privateText: string; publicText: string | null } {
  const effect = used.effect;
  const mention = `<@${used.actorId}>`;
  let detail: string;
  let publicText: string | null = null;
  switch (effect.kind) {
    case 'modifier':
      switch (effect.modifier) {
        case 'champignon': detail = 'Ton prochain lancer aura +3 !'; break;
        case 'double_de': detail = 'Ton prochain lancer sera entre 2 et 20 !'; break;
        case 'de_triple': detail = 'Ton prochain lancer sera entre 3 et 30 !'; break;
        case 'de_0_1_2': detail = 'Ton prochain lancer tirera parmi {0, 1, 2} !'; break;
        case 'de_4_5_6': detail = 'Ton prochain lancer tirera parmi {4, 5, 6} !'; break;
        case 'de_pair': detail = 'Ton prochain lancer tirera parmi {2, 4, 6, 8, 10} !'; break;
        case 'de_impair': detail = 'Ton prochain lancer tirera parmi {1, 3, 5, 7, 9} !'; break;
      }
      break;
    case 'trap': detail = `Un piège à ${effect.resource === 'pieces' ? 'pièces' : 'Étoile'} a été posé sur la case ${effect.position} !`; break;
    case 'loaded_die': detail = `Ton prochain lancer fera exactement ${effect.value} !`; break;
    case 'teleport':
      detail = effect.golden ? `Tu as été téléporté juste devant l'Étoile (case ${effect.position}) !` : `Tu as été téléporté sur la case ${effect.position} !`;
      publicText = effect.golden ? `🏆 ${mention} a utilisé un Tuyau Doré et atterrit devant l'Étoile !` : `🧪 ${mention} a utilisé un Tuyau et atterrit sur la case ${effect.position} !`; break;
    case 'mirror':
      detail = effect.targetId ? `Tu as échangé ta position avec <@${effect.targetId}> !` : "Mais il n'y a personne avec qui échanger !";
      if (effect.targetId) publicText = `🪞 ${mention} a utilisé un Miroir et échangé sa place avec <@${effect.targetId}> !`; break;
    case 'star_moved': detail = "L'Étoile s'est déplacée !";
      publicText = `🎺 ${mention} a utilisé un Sifflet ! L'Étoile se déplace sur la case ${effect.position} !`; break;
  }
  return { privateText: `Tu as utilisé **${used.item.name}** ! ${detail}`, publicText };
}

export function formatLandingEvent(event: LandingEvent): string {
  switch (event.kind) {
    case 'hidden_star': return `\n\n🤫✨ **INCROYABLE !** <@${event.actorId}> a découvert un **BLOC CACHÉ** sur cette case et obtient une **ÉTOILE** (+1 🌟) !`;
    case 'hidden_twenty': return `\n\n🤫💰 **GÉNIAL !** <@${event.actorId}> a découvert un **BLOC CACHÉ** riche en joyaux sur cette case et obtient **20 PIÈCES** (+20 🪙) !`;
    case 'hidden_ten': return `\n\n🤫🪙 **SUPER !** <@${event.actorId}> a découvert un **BLOC CACHÉ** sur cette case et y trouve **10 PIÈCES** (+10 🪙) !`;
    case 'hidden_five': return `\n\n🤫🪙 **CHANCEUX !** <@${event.actorId}> a découvert un petit **BLOC CACHÉ** sur cette case et obtient **5 PIÈCES** (+5 🪙) !`;
    case 'coin_trap_transfer': return `\n💥 **PIÈGE !** **${event.actorName}** tombe sur un piège à pièces et perd ${event.amount} pièces ! *(Reste: ${event.playerCoins} 🪙 | <@${event.ownerId}> a maintenant ${event.ownerCoins} 🪙)*`;
    case 'coin_trap_loss': return `\n💥 **PIÈGE !** **${event.actorName}** tombe sur un piège à pièces et perd ${event.amount} pièces ! *(Reste: ${event.playerCoins} 🪙)*`;
    case 'star_trap_transfer': return `\n💥 **PIÈGE !** **${event.actorName}** tombe sur un piège à Étoile et perd 1 Étoile ! *(Reste: ${event.playerStars} ⭐ | <@${event.ownerId}> a maintenant ${event.ownerStars} ⭐)*`;
    case 'star_trap_loss': return `\n💥 **PIÈGE !** **${event.actorName}** tombe sur un piège à Étoile et perd 1 Étoile ! *(Reste: ${event.playerStars} ⭐)*`;
    case 'star_trap_empty': return `\n💥 **PIÈGE !** **${event.actorName}** tombe sur un piège à Étoile mais n'a pas d'Étoile à voler !`;
    case 'blue_coins': return `\n**${event.actorName}** gagne ${event.amount} pièces ! 💰 *(Total: ${event.playerCoins} 🪙)*`;
    case 'blue_special_die': return `\n🎁 **Dé Spécial trouvé !** **${event.actorName}** récupère **${event.item}** dans son inventaire !`;
    case 'red_coins': return `\n**${event.actorName}** perd ${event.amount} pièces ! 💸 *(Reste: ${event.playerCoins} 🪙)*`;
    case 'chance_coins': return `\n🍀 **Chance !** **${event.actorName}** gagne +${event.amount} pièces ! *(Total: ${event.playerCoins} 🪙)*`;
    case 'chance_item': return `\n🍀 **Chance !** **${event.actorName}** obtient : ${event.item} !`;
    case 'chance_full': return `\n🍀 **Chance !** **${event.actorName}** devait obtenir un objet mais son inventaire est plein !`;
    case 'chance_steal': return `\n🍀 **Chance !** **${event.actorName}** vole ${event.amount} pièces à <@${event.targetId}> ! *(${event.actorName} a ${event.playerCoins} 🪙 | <@${event.targetId}> a ${event.targetCoins} 🪙)*`;
    case 'chance_no_target': return `\n🍀 **Chance !** **${event.actorName}** voulait voler des pièces mais personne n'en a !`;
    case 'chance_fill': return `\n🍀 **Chance !** Son inventaire a été rempli au maximum !`;
    case 'unlucky_coins': return `\n🌩️ **Malchance !** **${event.actorName}** perd ${event.amount} pièces ! *(Reste: ${event.playerCoins} 🪙)*`;
    case 'unlucky_item': return `\n🌩️ **Malchance !** **${event.actorName}** perd son objet : ${event.item} !`;
    case 'unlucky_empty': return `\n🌩️ **Malchance !** **${event.actorName}** devait perdre un objet mais son inventaire est vide !`;
    case 'unlucky_die': return `\n🌩️ **Malchance !** Son dé sera limité à 3 au prochain tour !`;
    case 'unlucky_bowser': return `\n🌩️ **Malchance !** Bowser apparaît devant **${event.actorName}** et lance sa roulette infernale !`;
    case 'bowser_half': return `\n🔥 **BOWSER !** **${event.actorName}** perd la moitié de ses pièces ! *(Reste: ${event.playerCoins} 🪙)* 🔥`;
    case 'bowser_star': return `\n🔥 **BOWSER !** **${event.actorName}** perd 1 étoile ! *(Reste: ${event.playerStars} ⭐)* 🔥`;
    case 'bowser_redistribute': return `\n🔥 **BOWSER !** Révolution communiste ! Toutes les pièces du serveur sont redistribuées équitablement (${event.share} pièces chacun) ! 🔥`;
    case 'bowser_inventory': return `\n🔥 **BOWSER !** Destruction totale de son inventaire ! 🔥`;
    case 'bowser_gift': return `\n🔥 **BOWSER !** Don forcé ! **${event.actorName}** donne la moitié de ses pièces (${event.amount}) au dernier du classement (<@${event.targetId}>) ! *(Reste: ${event.playerCoins} 🪙 | <@${event.targetId}> a ${event.targetCoins} 🪙)* 🔥`;
    case 'bowser_last': return `\n🔥 **BOWSER !** **${event.actorName}** est déjà le dernier, Bowser a pitié de lui ! 🔥`;
    case 'fate_positions': return `\n🎭 **Coup du Sort !** **${event.actorName}** échange sa position avec <@${event.targetId}> !`;
    case 'fate_no_positions': return `\n🎭 **Coup du Sort !** **${event.actorName}** devait échanger sa position mais personne d'autre n'est sur le plateau !`;
    case 'fate_lottery': return `\n🎭 **Coup du Sort !** Grande Loterie : <@${event.targetId}> gagne 20 pièces ! *(Total: ${event.targetCoins} 🪙)*`;
    case 'fate_star': return `\n🎭 **Coup du Sort !** Étoile Filante : L'Étoile se déplace sur la case ${event.position} !`;
    case 'fate_steal': return `\n🎭 **Coup du Sort !** Roulette de vol : <@${event.thiefId}> vole ${event.amount} pièces à <@${event.victimId}> ! *(<@${event.thiefId}>: ${event.thiefCoins} 🪙 | <@${event.victimId}>: ${event.victimCoins} 🪙)*`;
    case 'fate_no_steal': return `\n🎭 **Coup du Sort !** Roulette de vol annulée, pas assez de joueurs.`;
    case 'fate_duel': return `\n🎭 **Coup du Sort !** Duel de dés contre <@${event.targetId}> ! (**${event.actorName}**: ${event.playerRoll} 🎲 vs <@${event.targetId}>: ${event.targetRoll} 🎲)`;
    case 'duel_win': return `\n🏆 **${event.actorName}** gagne le duel et vole ${event.amount} pièces ! *(${event.actorName}: ${event.playerCoins} 🪙 | <@${event.targetId}>: ${event.targetCoins} 🪙)*`;
    case 'duel_loss': return `\n🏆 <@${event.targetId}> gagne le duel et vole ${event.amount} pièces ! *(<@${event.targetId}>: ${event.targetCoins} 🪙 | ${event.actorName}: ${event.playerCoins} 🪙)*`;
    case 'duel_tie': return `\n🤝 Égalité ! Rien ne se passe.`;
    case 'duel_space': return `\n⚔️ **Case Duel !** **${event.actorName}** va défier un adversaire en 1v1 !`;
    case 'duel_no_target': return `\n🎭 **Coup du Sort !** Duel annulé, pas d'adversaire.`;
    case 'fate_gift': return `\n🎭 **Coup du Sort !** **${event.actorName}** doit donner ${event.amount} pièces à <@${event.targetId}> ! *(Reste: ${event.playerCoins} 🪙 | <@${event.targetId}> a ${event.targetCoins} 🪙)*`;
    case 'fate_no_gift': return `\n🎭 **Coup du Sort !** Don annulé, personne à qui donner.`;
    case 'fate_coins': return `\n🎭 **Coup du Sort !** **${event.actorName}** échange ses pièces avec <@${event.targetId}> ! *(${event.actorName} a maintenant ${event.playerCoins} 🪙 | <@${event.targetId}> a ${event.targetCoins} 🪙)*`;
    case 'fate_no_coins': return `\n🎭 **Coup du Sort !** Échange annulé, pas d'adversaire.`;
    case 'fate_stars': return `\n🎭 **Coup du Sort !** **${event.actorName}** échange ses étoiles avec <@${event.targetId}> ! *(${event.actorName} a maintenant ${event.playerStars} ⭐ | <@${event.targetId}> a ${event.targetStars} ⭐)*`;
    case 'fate_no_stars': return `\n🎭 **Coup du Sort !** Échange annulé, pas d'adversaire.`;
    case 'event_space_neutral': return `\n🎡 **Case Événement !** La roulette de **${event.actorName}** tourne à vide : aucun effet n'est actif, rien ne se passe.`;
    case 'event_space_roll': return `\n🎡 **Case Événement !** La roulette de **${event.actorName}** s'arrête sur : **${event.label}**${event.homestretch ? ' *(effet Dernière Ligne Droite 🏁)*' : ''} !`;
    case 'event_space_coins': return event.delta >= 0
      ? `\n🎡 **${event.actorName}** gagne +${event.delta} pièces ! *(Total: ${event.playerCoins} 🪙)*`
      : `\n🎡 **${event.actorName}** perd ${-event.delta} pièces ! *(Reste: ${event.playerCoins} 🪙)*`;
    case 'event_space_item': return `\n🎡 **${event.actorName}** obtient : ${event.item} !`;
    case 'event_space_item_full': return `\n🎡 **${event.actorName}** devait obtenir un objet mais son inventaire est plein !`;
    case 'event_space_item_unavailable': return `\n🎡 **${event.actorName}** devait obtenir un objet mais aucun objet n'est disponible cette saison !`;
    case 'event_space_item_lost': return `\n🎡 **${event.actorName}** perd son objet : ${event.item} !`;
    case 'event_space_item_none': return `\n🎡 **${event.actorName}** devait perdre un objet mais son inventaire est vide !`;
    case 'event_space_die': return `\n🎡 Le dé de **${event.actorName}** sera limité à 3 au prochain tour !`;
    case 'event_space_steal': return `\n🎡 **${event.actorName}** vole ${event.amount} pièces à <@${event.targetId}> ! *(${event.actorName} a ${event.playerCoins} 🪙 | <@${event.targetId}> a ${event.targetCoins} 🪙)*`;
    case 'event_space_no_target': return `\n🎡 Aucun autre joueur actif ne peut être visé : l'effet de **${event.actorName}** est annulé.`;
    case 'event_space_positions': return `\n🎡 **${event.actorName}** échange sa position avec <@${event.targetId}> !`;
    case 'event_space_star': return `\n🎡 Étoile Filante : l'Étoile se déplace sur la case ${event.position} !`;
    case 'event_space_lottery': return `\n🎡 Loterie : <@${event.targetId}> gagne 20 pièces ! *(Total: ${event.targetCoins} 🪙)*`;
    case 'event_space_revolution': return `\n🎡 Révolution ! Les pièces des joueurs actifs sont redistribuées équitablement (${event.share} pièces chacun) !`;
    case 'event_space_gift': return `\n🎡 **${event.actorName}** donne la moitié de ses pièces (${event.amount}) au dernier du classement (<@${event.targetId}>) ! *(Reste: ${event.playerCoins} 🪙 | <@${event.targetId}> a ${event.targetCoins} 🪙)*`;
    case 'event_space_already_last': return `\n🎡 **${event.actorName}** est déjà le dernier : il garde ses pièces !`;
    case 'event_space_gift_empty': return `\n🎡 **${event.actorName}** devait donner la moitié de ses pièces au dernier, mais n'a rien à donner !`;
    case 'event_space_swap_coins': return `\n🎡 **${event.actorName}** échange ses pièces avec <@${event.targetId}> ! *(${event.actorName} a maintenant ${event.playerCoins} 🪙 | <@${event.targetId}> a ${event.targetCoins} 🪙)*`;
    case 'event_space_swap_stars': return `\n🎡 **${event.actorName}** échange ses Étoiles avec <@${event.targetId}> ! *(${event.actorName} a maintenant ${event.playerStars} ⭐ | <@${event.targetId}> a ${event.targetStars} ⭐)*`;
    case 'event_space_star_lost': return `\n🎡 **${event.actorName}** perd 1 Étoile ! *(Reste: ${event.playerStars} ⭐)*`;
    case 'event_space_no_star': return `\n🎡 **${event.actorName}** devait perdre une Étoile mais n'en a aucune !`;
  }
}
export const formatLandingEvents = (events: LandingEvent[]): string => events.map(formatLandingEvent).join('');
