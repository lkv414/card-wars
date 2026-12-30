import type { DomainDeps, GameEvent, MatchState, PlayerId } from '@card-wars/domain';

const LAND_LABELS: Record<string, string> = {
  corn: 'Кукурузные поля',
  blue: 'Синие равнины',
  good: 'Милые земли',
  ice: 'Ледяные земли',
  sand: 'Песчаные земли',
  swamp: 'Бесполезные болота',
  lava: 'Лавовые земли',
  rainbow: 'Радужная земля',
};

function cardName(deps: DomainDeps, cardId: string): string {
  return deps.catalog.getCard(cardId)?.name ?? cardId;
}

function heroName(deps: DomainDeps, heroId: string): string {
  return deps.catalog.getHero(heroId)?.name ?? heroId;
}

function nick(state: MatchState, playerId: PlayerId | null | undefined): string {
  if (!playerId) return '—';
  return state.players[playerId]?.nickname ?? playerId;
}

function instanceLabel(deps: DomainDeps, state: MatchState, instanceId: string): string {
  const inst = state.instances[instanceId];
  if (!inst) return 'существо';
  const name = `«${cardName(deps, inst.cardId)}»`;
  if (inst.location === 'field' && inst.zone !== null) {
    return `${name} (${nick(state, inst.controller)}, зона ${inst.zone + 1})`;
  }
  return name;
}

/**
 * Journal lines from events (docs/RULES.md «Журнал партии»: время — игрок — действие;
 * the Room prepends the timestamp). Pure: no clocks, no I/O. Never leaks hidden info.
 */
export function journalLines(deps: DomainDeps, state: MatchState, events: GameEvent[]): string[] {
  const lines: string[] = [];
  for (const event of events) {
    const line = formatEvent(deps, state, event);
    if (line) lines.push(line);
  }
  return lines;
}

function formatEvent(deps: DomainDeps, state: MatchState, event: GameEvent): string | null {
  switch (event.type) {
    case 'match_started': {
      const mode =
        event.mode === 'teams'
          ? event.teamVariant === 'wall'
            ? ' (2 на 2, стенка)'
            : ' (2 на 2, соседи)'
          : '';
      const roster = event.players
        .map((p) => `${p.nickname} (${heroName(deps, p.heroId)})`)
        .join(', ');
      return `Партия начата${mode}: ${roster}. Первым ходит ${nick(state, event.firstPlayer)}`;
    }
    case 'mulligan_made':
      return `${nick(state, event.player)} сделал муллиган`;
    case 'mulligan_kept':
      return `${nick(state, event.player)} оставил стартовую руку`;
    case 'turn_started':
      return `── Ход ${event.turn} (круг ${event.round}) · ${nick(state, event.player)} ──`;
    case 'phase_changed':
      return event.phase === 'combat'
        ? `⚔ ${nick(state, event.player)} переходит в фазу боя`
        : null;
    case 'card_drawn':
      return `${nick(state, event.player)} тянет карт: ${event.count}`;
    case 'card_played': {
      const slotRu = event.slot === 'building' ? 'строение' : 'существо';
      const meta = deps.catalog.getCard(event.cardId);
      const stats =
        event.slot === 'creature' && meta
          ? ` (${meta.attack ?? 0}/${meta.defense ?? 0})`
          : '';
      let replaced = '';
      if (event.replacedInstanceId) {
        const oldInst = state.instances[event.replacedInstanceId];
        replaced = oldInst
          ? ` (замена «${cardName(deps, oldInst.cardId)}»)`
          : ' (замена)';
      }
      return `${nick(state, event.player)} разыгрывает ${slotRu} «${cardName(deps, event.cardId)}»${stats} в зону ${event.zone + 1}${replaced}`;
    }
    case 'companion_played': {
      let replaced = '';
      if (event.replacedInstanceId) {
        const oldInst = state.instances[event.replacedInstanceId];
        replaced = oldInst
          ? ` (замена «${cardName(deps, oldInst.cardId)}»)`
          : ' (замена)';
      }
      return `${nick(state, event.player)} разыгрывает парную карту «${cardName(deps, event.cardId)}»${replaced}`;
    }
    case 'spell_cast':
      return event.copy
        ? `${nick(state, event.player)} копирует заклинание «${cardName(deps, event.cardId)}»`
        : `${nick(state, event.player)} разыгрывает заклинание «${cardName(deps, event.cardId)}»`;
    case 'token_changed':
      return `Ледяных жетонов на земле ${event.zone + 1} игрока ${nick(state, event.player)}: ${event.iceTokens}`;
    case 'floop_used': {
      const paid = event.paidActions > 0 ? ` (−${event.paidActions} ОД)` : '';
      return `${nick(state, event.player)} активирует «${cardName(deps, event.cardId)}»${paid}`;
    }
    case 'damage_dealt': {
      const srcInst = event.sourceInstanceId ? state.instances[event.sourceInstanceId] : undefined;
      const srcPrefix = srcInst ? `«${cardName(deps, srcInst.cardId)}» ` : '';
      const shield = event.absorbedByShield > 0 ? `, щит поглотил ${event.absorbedByShield}` : '';
      if (event.targetInstanceId) {
        const target = instanceLabel(deps, state, event.targetInstanceId);
        const inst = state.instances[event.targetInstanceId];
        const dmgTotal = inst && inst.location === 'field' ? ` (всего урона: ${inst.damage})` : '';
        return `${srcPrefix}наносит ${event.amount} урона существу ${target}${shield}${dmgTotal}`;
      }
      if (event.targetPlayer) {
        const lives = state.players[event.targetPlayer]?.lives ?? '?';
        return `${srcPrefix}наносит ${event.amount} урона игроку ${nick(state, event.targetPlayer)} (жизни: ${lives})`;
      }
      return null;
    }
    case 'creature_healed':
      return `${instanceLabel(deps, state, event.instanceId)} восстанавливает ${event.amount} здоровья`;
    case 'lives_changed':
      return `${nick(state, event.player)}: жизни ${event.lives} (${event.delta > 0 ? '+' : ''}${event.delta})`;
    case 'creature_destroyed': {
      const inst = state.instances[event.instanceId];
      const owner = inst ? ` (${nick(state, inst.owner ?? inst.controller)})` : '';
      return `☠ «${cardName(deps, event.cardId)}»${owner} уничтожено и уходит в сброс`;
    }
    case 'card_discarded':
      return `${nick(state, event.player)} сбрасывает «${cardName(deps, event.cardId)}» (из ${
        event.from === 'hand' ? 'руки' : event.from === 'deck' ? 'колоды' : event.from === 'companion' ? 'парной зоны' : 'поля'
      })`;
    case 'card_removed':
      return `${nick(state, event.player)} убирает «${cardName(deps, event.cardId)}» из игры`;
    case 'card_returned':
      return `${nick(state, event.player)} возвращает «${cardName(deps, event.cardId)}» в руку`;
    case 'land_changed': {
      const land = state.players[event.player]?.lands[event.zone];
      let what: string;
      switch (event.change) {
        case 'frozen':
          what = 'заморожена';
          break;
        case 'unfrozen':
          what = 'разморожена';
          break;
        case 'flipped':
          what = 'перевёрнута лицом вниз';
          break;
        case 'unflipped':
          what = 'перевёрнута лицом вверх';
          break;
        case 'type_changed': {
          const typeRu = land ? (LAND_LABELS[land.type] ?? land.type) : '';
          what = typeRu ? `стала «${typeRu}»` : 'меняет тип';
          break;
        }
        case 'ice_added':
          what = `получила жетон мороза (всего: ${land?.iceTokens ?? '?'})`;
          break;
        case 'ice_removed':
          what = `потеряла жетон мороза (осталось: ${land?.iceTokens ?? '?'})`;
          break;
      }
      return `земля ${event.zone + 1} игрока ${nick(state, event.player)} ${what}`;
    }
    case 'bonus_changed':
      return `«${cardName(deps, event.cardId)}»: жетоны АТК ${event.bonusAttack >= 0 ? '+' : ''}${event.bonusAttack} / ЗАЩ ${event.bonusDefense >= 0 ? '+' : ''}${event.bonusDefense}`;
    case 'shield_changed':
      return `«${cardName(deps, event.cardId)}»: щит ${event.shield}`;
    case 'card_moved':
      return `${nick(state, event.player)}: «${cardName(deps, state.instances[event.instanceId]?.cardId ?? '')}» перемещается: зона ${event.fromZone + 1} → ${event.toZone + 1}`;
    case 'hand_revealed':
      return `${nick(state, event.player)} показывает руку: ${event.cardIds
        .map((id) => `«${cardName(deps, state.instances[id]?.cardId ?? id)}»`)
        .join(', ')}`;
    case 'dice_rolled':
      return `Кубик d6: ${event.value} — урон не прошёл`;
    case 'cards_revealed':
      return `${nick(state, event.player)} открывает: ${event.cardIds
        .map((id) => `«${cardName(deps, state.instances[id]?.cardId ?? id)}»`)
        .join(', ')}`;
    case 'choice_required': {
      const pCur = state.pending?.current;
      const src =
        pCur?.syntheticTitle
          ? ` «${pCur.syntheticTitle}»`
          : pCur?.cardId
            ? ` «${cardName(deps, pCur.cardId)}»`
            : '';
      return event.kind === 'optional'
        ? `${nick(state, event.player)} решает: применить${src}?`
        : `${nick(state, event.player)} выбирает цель${src} (${(event.askIndex ?? 0) + 1}/${event.askCount ?? '?'})`;
    }
    case 'choice_resolved':
      return null;
    case 'hero_ability_used': {
      const hId = state.players[event.player]?.heroId;
      const hLabel = hId ? ` «${heroName(deps, hId)}»` : '';
      const paid = event.paidActions > 0 ? ` (−${event.paidActions} ОД)` : '';
      return `${nick(state, event.player)} активирует способность героя${hLabel}${paid}`;
    }
    case 'burn_changed':
      return event.player
        ? `${nick(state, event.player)}: жетонов ожога ${event.burnTokens}`
        : `«${cardName(deps, event.cardId ?? '')}»: жетонов ожога ${event.burnTokens}`;
    case 'coin_flipped':
      return `${nick(state, event.player)} подбрасывает монету: ${event.result === 'heads' ? 'орёл' : 'решка'}`;
    case 'actions_changed':
      return `${nick(state, event.player)}: действий ${event.actions}`;
    case 'battle_ready':
      return `${nick(state, event.player)} готов к бою`;
    case 'timer_expired':
      return `время хода ${nick(state, event.player)} истекло — автоматический бой`;
    case 'player_eliminated':
      return `${nick(state, event.player)} выбывает`;
    case 'player_surrendered':
      return `${nick(state, event.player)} сдаётся`;
    case 'player_disconnected':
      return `${nick(state, event.player)} не вернулся в игру (обрыв соединения)`;
    case 'match_finished': {
      const reason = event.reason === 'surrender' ? 'сдача' : event.reason === 'disconnect' ? 'обрыв соединения' : 'ликвидация';
      const who = event.winners.length > 0 ? event.winners.map((w) => nick(state, w)).join(', ') : 'никто';
      return `Партия завершена (${reason}). Победа: ${who}`;
    }
  }
}
