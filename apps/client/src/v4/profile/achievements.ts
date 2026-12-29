import { activeDecksOf } from './merge';
import type { AggregatedStats, ProfileDocument } from './types';

export interface AchievementStatus {
  id: string;
  title: string;
  description: string;
  unlocked: boolean;
  progress: number;
  target: number;
}

function makeAchievement(
  id: string,
  title: string,
  description: string,
  rawProgress: number,
  target: number,
): AchievementStatus {
  const progress = Math.max(0, Math.min(target, rawProgress));
  return {
    id,
    title,
    description,
    unlocked: rawProgress >= target,
    progress,
    target,
  };
}

export function evaluateAchievements(
  doc: ProfileDocument,
  stats: AggregatedStats,
): AchievementStatus[] {
  const activeDecks = activeDecksOf(doc).length;

  return [
    makeAchievement('first-win', 'Первая победа', 'Выиграть первую партию', stats.totalWon, 1),
    makeAchievement(
      'veteran-10',
      'Ветеран Земель Ууу',
      'Сыграть 10 партий',
      stats.totalPlayed,
      10,
    ),
    makeAchievement(
      'online-win',
      'Дуэлянт сети',
      'Одержать победу в онлайн-матче',
      stats.online.won,
      1,
    ),
    makeAchievement(
      'bot-slayer',
      'Гроза ботов',
      'Победить ботов 5 раз',
      stats.bots.won,
      5,
    ),
    makeAchievement(
      'win-streak-3',
      'Серия побед',
      'Выиграть 3 партии подряд',
      stats.bestWinStreak,
      3,
    ),
    makeAchievement(
      'clutch-1hp',
      'На волоске',
      'Победить с 1 оставшейся жизнью',
      stats.clutchedOneHpWins,
      1,
    ),
    makeAchievement(
      'collector-50',
      'Исследователь каталога',
      'Сыграть 50 разных карт',
      stats.uniqueCardsPlayed,
      50,
    ),
    makeAchievement(
      'collector-200',
      'Знаток коллекции',
      'Сыграть 200 разных карт',
      stats.uniqueCardsPlayed,
      200,
    ),
    makeAchievement(
      'hero-explorer',
      'Многоликий герой',
      'Сыграть за 5 разных героев',
      stats.uniqueHeroesPlayed,
      5,
    ),
    makeAchievement(
      'deck-architect',
      'Архитектор колод',
      'Сохранить 3 активные колоды',
      activeDecks,
      3,
    ),
  ];
}
