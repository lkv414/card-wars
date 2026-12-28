import { useEffect, useMemo, useState } from 'react';
import { CONFIG } from '@card-wars/protocol';
import { BookOpen, Bot, Layers, Palette, ScrollText, Settings, Swords, User } from 'lucide-react';
import { soundEngine } from '../../../sound/SoundEngine';
import { APP_VERSION } from '../../../version';
import { clearOfflineMatchState, loadOfflineMatchState } from '../../profile';
import type { OfflineMatchAutosave } from '../../transport';
import { useProfileStore } from '../../stores';
import {
  CardDetailDialog,
  RulesDialogV4,
  SettingsDialog,
  type CardDetailTarget,
} from '../../shared/components';
import { Button, Input, Panel } from '../../shared/ui';
import { CardSnakeShowcase } from './CardSnakeShowcase';
import { selectMenuSnakeItems } from './snakeSelector';

export interface MainMenuScreenProps {
  onCreateOnline: () => void;
  onJoinOnline: (code: string) => void;
  onStartBots: () => void;
  onResumeOffline: (saved: OfflineMatchAutosave) => void;
  onOpenDecks: () => void;
  onOpenStyles: () => void;
  onOpenProfile: () => void;
}

export function MainMenuScreen({
  onCreateOnline,
  onJoinOnline,
  onStartBots,
  onResumeOffline,
  onOpenDecks,
  onOpenStyles,
  onOpenProfile,
}: MainMenuScreenProps) {
  const profile = useProfileStore((s) => s.profile);
  const stats = useProfileStore((s) => s.stats);
  const isOnline = useProfileStore((s) => s.isOnline);
  const [codeInput, setCodeInput] = useState('');
  const [rulesOpen, setRulesOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [inspected, setInspected] = useState<CardDetailTarget | null>(null);
  const [savedMatch, setSavedMatch] = useState<OfflineMatchAutosave | null>(null);

  useEffect(() => {
    void loadOfflineMatchState<OfflineMatchAutosave>().then((saved) => {
      if (saved && saved.matchState && saved.matchState.status !== 'finished') {
        setSavedMatch(saved);
      }
    });
  }, []);

  const activeDecks = useMemo(
    () => Object.values(profile.decks).filter((d) => !d.deletedAt),
    [profile.decks],
  );
  const activeDeck = useMemo(
    () =>
      activeDecks.find((d) => d.id === profile.selectedDeckId.value) ??
      activeDecks[0] ??
      null,
    [activeDecks, profile.selectedDeckId.value],
  );
  const favoriteIds = useMemo(
    () => Object.entries(profile.favorites).filter(([, v]) => v.value).map(([id]) => id),
    [profile.favorites],
  );

  const snakeSelection = useMemo(
    () => selectMenuSnakeItems(stats, activeDeck, favoriteIds, 7),
    [stats, activeDeck, favoriteIds],
  );

  const canJoin = isOnline && codeInput.length === CONFIG.lobbyCodeDigits;

  return (
    <main className="h-[100dvh] w-full overflow-hidden flex items-center justify-center px-4 py-4 sm:px-6 lg:px-12 lg:py-8">
      <div className="mx-auto flex h-full w-full max-w-[1440px] flex-col gap-4 lg:grid lg:grid-cols-[minmax(0,1.65fr)_minmax(340px,420px)] lg:gap-10 lg:items-center min-h-0">
        {/* Left open stage: top-played hero + card snake directly on tabletop */}
        <div className="min-w-0 min-h-0 flex-1 lg:h-full lg:max-h-[760px] flex flex-col justify-center">
          <CardSnakeShowcase
            selection={snakeSelection}
            activeDeckName={activeDeck?.name ?? 'Бимо (набор)'}
            activeDeckCount={activeDeck?.cards.length ?? 40}
            onChangeDeck={() => {
              soundEngine.playCardDraw();
              onOpenDecks();
            }}
            onInspect={(target) => {
              soundEngine.playCardSelect();
              setInspected(target);
            }}
          />
        </div>

        {/* Right unified compact command square */}
        <Panel
          padding="lg"
          className="w-full max-w-[420px] mx-auto lg:mx-0 shrink-0 flex flex-col gap-5"
        >
          <div className="flex flex-col gap-1">
            <h1 className="font-display text-[32px] lg:text-[40px] font-extrabold leading-none tracking-[-0.02em] text-cw-text m-0">
              CARD WARS
            </h1>
            <p className="text-sm font-semibold text-cw-text-muted m-0">Карточные Войны</p>
          </div>

          {savedMatch && (
            <div className="flex items-center justify-between gap-2 rounded-md bg-cw-surface-input px-3 py-2 border border-cw-border">
              <button
                type="button"
                onClick={() => {
                  soundEngine.playCardSelect();
                  onResumeOffline(savedMatch);
                }}
                className="min-w-0 text-left text-xs font-bold text-cw-text hover:text-cw-focus cursor-pointer truncate"
              >
                Продолжить партию с ботом
              </button>
              <button
                type="button"
                onClick={() => {
                  void clearOfflineMatchState();
                  setSavedMatch(null);
                }}
                className="shrink-0 text-xs font-bold text-cw-text-muted hover:text-cw-text cursor-pointer"
              >
                Сбросить
              </button>
            </div>
          )}

          {/* Tier 1: Single Primary CTA */}
          <div className="flex flex-col gap-2.5">
            <Button
              variant="primary"
              size="lg"
              fullWidth
              disabled={!isOnline}
              onClick={() => {
                soundEngine.playGong();
                onCreateOnline();
              }}
            >
              <Swords className="h-5 w-5" aria-hidden="true" />
              Создать битву
            </Button>

            {!isOnline && (
              <p className="text-xs font-semibold text-cw-text-muted m-0 text-center">
                Не в сети: онлайн недоступен, игра с ботами работает
              </p>
            )}

            {/* Tier 2: Calm Secondary Actions */}
            <div className="grid grid-cols-2 gap-2">
              <Button
                variant="secondary"
                size="md"
                className="col-span-2"
                onClick={() => {
                  soundEngine.playGong();
                  onStartBots();
                }}
              >
                <Bot className="h-4 w-4" aria-hidden="true" />
                Спарринг с ботом
              </Button>

              <Button
                variant="secondary"
                size="md"
                onClick={() => {
                  soundEngine.playCardDraw();
                  onOpenDecks();
                }}
              >
                <Layers className="h-4 w-4" aria-hidden="true" />
                Мои колоды
              </Button>

              <Button
                variant="secondary"
                size="md"
                onClick={() => {
                  soundEngine.playButtonClick();
                  onOpenStyles();
                }}
              >
                <Palette className="h-4 w-4" aria-hidden="true" />
                Стили
              </Button>
            </div>
          </div>

          {/* Compact room code join row */}
          <form
            className="flex flex-col gap-2 pt-3 border-t border-cw-border"
            onSubmit={(e) => {
              e.preventDefault();
              if (!canJoin) return;
              soundEngine.playButtonClick();
              onJoinOnline(codeInput);
            }}
          >
            <label htmlFor="v4-room-code" className="text-xs font-bold text-cw-text-muted">
              Код комнаты
            </label>
            <div className="flex items-center gap-2">
              <Input
                id="v4-room-code"
                inputMode="numeric"
                maxLength={CONFIG.lobbyCodeDigits}
                placeholder={'•'.repeat(CONFIG.lobbyCodeDigits)}
                value={codeInput}
                disabled={!isOnline}
                onChange={(e) => setCodeInput(e.target.value.replace(/\D/g, ''))}
                className="text-center font-bold cw-tabular"
              />
              <Button type="submit" variant="secondary" size="md" disabled={!canJoin}>
                Войти
              </Button>
            </div>
          </form>

          {/* Compact integrated footer bar */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-cw-border">
            <button
              type="button"
              onClick={() => {
                soundEngine.playButtonClick();
                onOpenProfile();
              }}
              className="inline-flex items-center gap-1.5 rounded-sm px-2 py-1 text-xs font-bold text-cw-text hover:bg-cw-secondary/70 cursor-pointer transition-colors duration-150 min-w-0 max-w-[165px]"
              title="Открыть профиль, статистику и синхронизацию"
            >
              <User className="h-3.5 w-3.5 shrink-0 text-cw-text-secondary" aria-hidden="true" />
              <span className="truncate">{profile.nickname.value}</span>
              <span className="shrink-0 text-cw-text-muted cw-tabular">
                {stats.totalPlayed}
              </span>
            </button>

            <div className="flex items-center gap-1">
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  soundEngine.playButtonClick();
                  setRulesOpen(true);
                }}
              >
                <ScrollText className="h-4 w-4" aria-hidden="true" />
                Правила
              </Button>
              <Button
                variant="ghost"
                size="sm"
                aria-label="Настройки"
                onClick={() => {
                  soundEngine.playButtonClick();
                  setSettingsOpen(true);
                }}
              >
                <Settings className="h-4 w-4" aria-hidden="true" />
              </Button>
            </div>
          </div>

          <div className="flex items-center justify-between text-[11px] font-semibold text-cw-text-muted -mt-2">
            <span className="inline-flex items-center gap-1">
              <BookOpen className="h-3 w-3" aria-hidden="true" />
              Офлайн готов
            </span>
            <span className="cw-tabular">v{APP_VERSION}</span>
          </div>
        </Panel>
      </div>

      <RulesDialogV4 open={rulesOpen} onOpenChange={setRulesOpen} />
      <SettingsDialog open={settingsOpen} onOpenChange={setSettingsOpen} />
      <CardDetailDialog target={inspected} onClose={() => setInspected(null)} />
    </main>
  );
}
