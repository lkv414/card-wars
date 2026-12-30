import { useEffect, useMemo, useRef, useState } from 'react';
import { cards as catalogCards, catalog } from '@card-wars/content';
import QRCode from 'qrcode';
import {
  ArrowLeft,
  Check,
  Download,
  History,
  ImageDown,
  Play,
  RefreshCw,
  Star,
  Trophy,
  Upload,
  X,
} from 'lucide-react';
import { soundEngine } from '../../../sound/SoundEngine';
import { evaluateAchievements } from '../../profile';
import { useProfileStore } from '../../stores';
import { loadReplays, type SavedReplay } from '../match/replayStorage';
import { ReplayViewerDialog } from '../match/ReplayViewerDialog';
import {
  CardImage,
  collectCatalogImageUrls,
  countCachedCatalogImages,
  preloadCatalogImages,
  type PreloadImagesProgress,
} from '../../shared/media';
import { CardDetailDialog, type CardDetailTarget } from '../../shared/components';
import {
  Button,
  Input,
  Panel,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '../../shared/ui';

export interface ProfileSyncScreenProps {
  onBack: () => void;
}

function formatPairingCode(code: string): string {
  const clean = code.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 8);
  if (clean.length <= 4) return clean;
  return `${clean.slice(0, 4)} ${clean.slice(4)}`;
}

function formatCountdown(msLeft: number): string {
  const sec = Math.max(0, Math.ceil(msLeft / 1000));
  const m = Math.floor(sec / 60);
  const s = String(sec % 60).padStart(2, '0');
  return `${m}:${s}`;
}

export function ProfileSyncScreen({ onBack }: ProfileSyncScreenProps) {
  const profile = useProfileStore((s) => s.profile);
  const stats = useProfileStore((s) => s.stats);
  const isOnline = useProfileStore((s) => s.isOnline);
  const syncStatus = useProfileStore((s) => s.syncStatus);
  const syncError = useProfileStore((s) => s.syncError);
  const setNickname = useProfileStore((s) => s.setNickname);
  const toggleFavorite = useProfileStore((s) => s.toggleFavorite);
  const createPairCode = useProfileStore((s) => s.createPairCode);
  const pairWithCode = useProfileStore((s) => s.pairWithCode);
  const syncNow = useProfileStore((s) => s.syncNow);
  const exportJson = useProfileStore((s) => s.exportJson);
  const importJson = useProfileStore((s) => s.importJson);

  const [nickDraft, setNickDraft] = useState(profile.nickname.value);
  const [nickSaved, setNickSaved] = useState(false);
  const [inspected, setInspected] = useState<CardDetailTarget | null>(null);
  const [replays, setReplays] = useState<SavedReplay[]>([]);
  const [activeReplay, setActiveReplay] = useState<SavedReplay | null>(null);

  useEffect(() => {
    void loadReplays().then(setReplays);
  }, []);

  const [pairCode, setPairCode] = useState<string | null>(null);
  const [pairExpiresAt, setPairExpiresAt] = useState<number>(0);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [pairInput, setPairInput] = useState('');
  const [pairBusy, setPairBusy] = useState(false);
  const [pairMessage, setPairMessage] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(Date.now());
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const allImageUrls = useMemo(() => collectCatalogImageUrls(), []);
  const [cacheProgress, setCacheProgress] = useState<PreloadImagesProgress | null>(null);
  const [cachedCount, setCachedCount] = useState<number>(0);
  const [cacheBusy, setCacheBusy] = useState(false);
  const [cacheStatus, setCacheStatus] = useState<string | null>(null);
  const cacheAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    let active = true;
    void countCachedCatalogImages(allImageUrls).then((count) => {
      if (active) setCachedCount(count);
    });
    return () => {
      active = false;
      cacheAbortRef.current?.abort();
    };
  }, [allImageUrls]);

  const handleDownloadAllImages = async () => {
    soundEngine.playButtonClick();
    if (cacheBusy) {
      cacheAbortRef.current?.abort();
      cacheAbortRef.current = null;
      setCacheBusy(false);
      setCacheStatus('Загрузка отменена');
      return;
    }
    const controller = new AbortController();
    cacheAbortRef.current = controller;
    setCacheBusy(true);
    setCacheStatus(null);
    setCacheProgress({ done: 0, total: allImageUrls.length, cached: 0, downloaded: 0, failed: 0 });
    try {
      const result = await preloadCatalogImages(allImageUrls, {
        concurrency: 8,
        signal: controller.signal,
        onProgress: (p) => setCacheProgress(p),
      });
      if (!controller.signal.aborted) {
        setCachedCount(result.cached + result.downloaded);
        if (result.failed > 0) {
          setCacheStatus(`Готово: сохранено ${result.cached + result.downloaded} из ${result.total} (ошибок: ${result.failed})`);
        } else {
          setCacheStatus(`Все ${result.total} изображений сохранены на устройстве`);
        }
      } else {
        setCachedCount(result.cached + result.downloaded);
      }
    } finally {
      if (cacheAbortRef.current === controller) {
        cacheAbortRef.current = null;
        setCacheBusy(false);
      }
    }
  };

  useEffect(() => {
    setNickDraft(profile.nickname.value);
  }, [profile.nickname.value]);

  // Handle QR deep-link ?pair=XXXXXXXX automatically
  useEffect(() => {
    const param = new URLSearchParams(location.search).get('pair');
    if (param && /^[A-Z0-9]{6,8}$/i.test(param)) {
      setPairInput(param.toUpperCase());
    }
  }, []);

  // Countdown tick for active 6-digit pairing code
  useEffect(() => {
    if (!pairCode || pairExpiresAt <= Date.now()) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [pairCode, pairExpiresAt]);

  const handleGeneratePair = async () => {
    setPairBusy(true);
    setPairMessage(null);
    try {
      const { code, expiresAt } = await createPairCode();
      setPairCode(code);
      setPairExpiresAt(expiresAt);
      setNowMs(Date.now());
      const url = `${location.origin}/profile?pair=${code}`;
      const dataUrl = await QRCode.toDataURL(url, {
        width: 180,
        margin: 1,
        color: { dark: '#1A1816', light: '#F5F0E6' },
      });
      setQrDataUrl(dataUrl);
      setPairMessage('Код готов: отсканируйте QR или введите код на втором устройстве');
    } catch (err) {
      setPairMessage(err instanceof Error ? err.message : 'Не удалось создать код');
    } finally {
      setPairBusy(false);
    }
  };

  const handlePairSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = pairInput.replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
    if (clean.length < 6 || clean.length > 8) return;
    setPairBusy(true);
    setPairMessage(null);
    try {
      await pairWithCode(clean);
      setPairInput('');
      setPairMessage('Устройство связано, профиль и статистика синхронизированы');
    } catch (err) {
      setPairMessage(err instanceof Error ? err.message : 'Ошибка подключения');
    } finally {
      setPairBusy(false);
    }
  };

  const handleExport = () => {
    const json = exportJson();
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'card-wars-profile.json';
    link.click();
    URL.revokeObjectURL(url);
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      importJson(text);
      setPairMessage('Резервная копия успешно объединена с текущим профилем');
    } catch (err) {
      setPairMessage(err instanceof Error ? err.message : 'Не удалось прочитать файл');
    }
  };

  const favoriteIds = Object.entries(profile.favorites)
    .filter(([, v]) => v.value)
    .map(([id]) => id);

  const favCard = stats.favoriteCard ? catalog.getCard(stats.favoriteCard.cardId) : undefined;
  const favHero = stats.favoriteHero ? catalog.getHero(stats.favoriteHero.heroId) : undefined;
  const playableCatalogTotal = catalogCards.filter((c) => c.type !== 'companion').length;
  const catalogPct =
    playableCatalogTotal > 0
      ? Math.min(100, Math.round((stats.uniqueCardsPlayed / playableCatalogTotal) * 100))
      : 0;
  const achievements = evaluateAchievements(profile, stats);
  const unlockedCount = achievements.filter((a) => a.unlocked).length;
  const msLeft = pairCode ? Math.max(0, pairExpiresAt - nowMs) : 0;

  const syncLabel = !isOnline
    ? 'Нет сети'
    : !profile.syncKey
      ? 'Не подключено'
      : syncStatus === 'syncing'
        ? 'Синхронизация...'
        : syncStatus === 'synced'
          ? 'Синхронизировано'
          : syncStatus === 'error'
            ? syncError ?? 'Ошибка'
            : 'Готово';

  const statsColumn = (
    <div className="cw-scroll flex flex-col gap-3 min-h-0 h-full pr-1">
      <Panel padding="md" className="flex flex-col gap-3 shrink-0">
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!nickDraft.trim()) return;
            setNickname(nickDraft);
            soundEngine.playButtonClick();
            setNickSaved(true);
            window.setTimeout(() => setNickSaved(false), 1800);
          }}
        >
          <label className="flex flex-1 min-w-[160px] flex-col gap-1.5">
            <span className="text-xs font-bold text-cw-text-muted">Ваш ник</span>
            <Input
              maxLength={20}
              value={nickDraft}
              onChange={(e) => setNickDraft(e.target.value)}
            />
          </label>
          <Button type="submit" variant="primary" size="md" disabled={!nickDraft.trim()}>
            {nickSaved ? (
              <>
                <Check className="h-4 w-4" aria-hidden="true" />
                Сохранено
              </>
            ) : (
              'Сохранить'
            )}
          </Button>
        </form>

        <div className="grid grid-cols-3 gap-2 pt-2 border-t border-cw-border">
          <div className="rounded-md bg-cw-surface-input p-3">
            <div className="font-display text-2xl font-bold text-cw-text cw-tabular">
              {stats.totalPlayed}
            </div>
            <div className="text-xs font-semibold text-cw-text-muted">
              Игр (онлайн {stats.online.played}, боты {stats.bots.played})
            </div>
          </div>
          <div className="rounded-md bg-cw-surface-input p-3">
            <div className="font-display text-2xl font-bold text-cw-text cw-tabular">
              {stats.totalWon}
            </div>
            <div className="text-xs font-semibold text-cw-text-muted">Побед</div>
          </div>
          <div className="rounded-md bg-cw-surface-input p-3">
            <div className="font-display text-2xl font-bold text-cw-text cw-tabular">
              {stats.winRate}%
            </div>
            <div className="text-xs font-semibold text-cw-text-muted">Винрейт</div>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-cw-border">
          <button
            type="button"
            disabled={!favCard}
            onClick={() => favCard && setInspected({ cardId: favCard.id })}
            className="flex items-center gap-3 rounded-md bg-cw-surface-input p-2.5 text-left cursor-pointer disabled:cursor-default disabled:opacity-70 hover:bg-cw-secondary/60 transition-colors"
          >
            <CardImage
              src={favCard?.image}
              alt={favCard?.name ?? 'Любимая карта'}
              quality="thumb"
              className="h-16 w-12 shrink-0 rounded-sm"
            />
            <div className="min-w-0">
              <div className="text-xs font-semibold text-cw-text-muted">Любимая карта</div>
              <div className="text-sm font-bold text-cw-text truncate">
                {favCard?.name ?? 'Пока нет данных'}
              </div>
              <div className="text-xs font-semibold text-cw-text-secondary cw-tabular">
                {stats.favoriteCard ? `${stats.favoriteCard.plays} розыгрышей` : 'Сыграйте первую партию'}
              </div>
            </div>
          </button>

          <button
            type="button"
            disabled={!favHero}
            onClick={() => favHero && setInspected({ cardId: favHero.id, isHero: true })}
            className="flex items-center gap-3 rounded-md bg-cw-surface-input p-2.5 text-left cursor-pointer disabled:cursor-default disabled:opacity-70 hover:bg-cw-secondary/60 transition-colors"
          >
            <CardImage
              src={favHero?.image}
              alt={favHero?.name ?? 'Любимый герой'}
              quality="thumb"
              className="h-16 w-12 shrink-0 rounded-sm"
            />
            <div className="min-w-0">
              <div className="text-xs font-semibold text-cw-text-muted">Любимый герой</div>
              <div className="text-sm font-bold text-cw-text truncate">
                {favHero?.name ?? 'Пока нет данных'}
              </div>
              <div className="text-xs font-semibold text-cw-text-secondary cw-tabular">
                {stats.favoriteHero ? `${stats.favoriteHero.played} игр` : 'Сыграйте первую партию'}
              </div>
            </div>
          </button>
        </div>

        {/* Catalog discovery progress + best streak */}
        <div className="flex flex-col gap-1.5 pt-2 border-t border-cw-border">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-bold">
            <span className="text-cw-text-secondary cw-tabular">
              Открыто карт каталога: {stats.uniqueCardsPlayed} / {playableCatalogTotal} ({catalogPct}%)
            </span>
            <span className="rounded bg-cw-surface-input px-2 py-0.5 text-[11px] text-cw-text-muted cw-tabular">
              Лучшая серия: {stats.bestWinStreak}
            </span>
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-cw-surface-input">
            <div
              className="h-full bg-cw-primary transition-[width] duration-300"
              style={{ width: `${catalogPct}%` }}
            />
          </div>
        </div>
      </Panel>

      {/* Scrollable full breakdown */}
      <Panel padding="md" className="flex flex-col gap-3 min-h-[240px] flex-1 shrink-0">
        <Tabs defaultValue="cards" className="flex flex-col gap-3 flex-1 min-h-0">
          <TabsList className="flex-wrap w-fit">
            <TabsTrigger value="cards">Карты ({stats.cardRanking.length})</TabsTrigger>
            <TabsTrigger value="heroes">Герои ({stats.heroRanking.length})</TabsTrigger>
            <TabsTrigger value="favorites">Избранные ({favoriteIds.length})</TabsTrigger>
            <TabsTrigger value="history">
              <History className="h-3.5 w-3.5" aria-hidden="true" />
              История ({stats.recentMatches.length})
            </TabsTrigger>
            <TabsTrigger value="achievements">
              <Trophy className="h-3.5 w-3.5" aria-hidden="true" />
              Достижения ({unlockedCount}/{achievements.length})
            </TabsTrigger>
          </TabsList>

          <TabsContent value="cards" className="cw-scroll pr-1">
            {stats.cardRanking.length === 0 ? (
              <p className="text-sm text-cw-text-muted m-0 py-6">
                Статистика розыгрышей появится после первой завершённой партии.
              </p>
            ) : (
              <div className="flex flex-col gap-1.5">
                {stats.cardRanking.map((row) => {
                  const card = catalog.getCard(row.cardId);
                  return (
                    <button
                      key={row.cardId}
                      type="button"
                      onClick={() => setInspected({ cardId: row.cardId })}
                      className="flex items-center justify-between gap-3 rounded-md bg-cw-surface-input px-3 py-2 text-left hover:bg-cw-secondary/60 cursor-pointer"
                    >
                      <span className="flex items-center gap-2.5 min-w-0">
                        <CardImage
                          src={card?.image}
                          alt={card?.name ?? row.cardId}
                          quality="thumb"
                          className="h-10 w-7 shrink-0 rounded-sm"
                        />
                        <span className="text-sm font-bold text-cw-text truncate">
                          {card?.name ?? row.cardId}
                        </span>
                      </span>
                      <span className="text-xs font-bold text-cw-text-secondary cw-tabular shrink-0">
                        {row.plays}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </TabsContent>

          <TabsContent value="heroes" className="cw-scroll pr-1">
            {stats.heroRanking.length === 0 ? (
              <p className="text-sm text-cw-text-muted m-0 py-6">
                Статистика по героям появится после первой партии.
              </p>
            ) : (
              <div className="flex flex-col gap-1.5">
                {stats.heroRanking.map((row) => {
                  const hero = catalog.getHero(row.heroId);
                  return (
                    <button
                      key={row.heroId}
                      type="button"
                      onClick={() => setInspected({ cardId: row.heroId, isHero: true })}
                      className="flex items-center justify-between gap-3 rounded-md bg-cw-surface-input px-3 py-2 text-left hover:bg-cw-secondary/60 cursor-pointer"
                    >
                      <span className="flex items-center gap-2.5 min-w-0">
                        <CardImage
                          src={hero?.image}
                          alt={hero?.name ?? row.heroId}
                          quality="thumb"
                          className="h-10 w-7 shrink-0 rounded-sm"
                        />
                        <span className="text-sm font-bold text-cw-text truncate">
                          {hero?.name ?? row.heroId}
                        </span>
                      </span>
                      <span className="text-xs font-bold text-cw-text-secondary cw-tabular shrink-0">
                        {row.played} игр, {row.won} побед
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </TabsContent>

          <TabsContent value="favorites" className="cw-scroll pr-1">
            {favoriteIds.length === 0 ? (
              <p className="text-sm text-cw-text-muted m-0 py-6">
                Отмечайте карты звёздочкой в редакторе или окне осмотра.
              </p>
            ) : (
              <div className="flex flex-col gap-1.5">
                {favoriteIds.map((cardId) => {
                  const card = catalog.getCard(cardId);
                  return (
                    <div
                      key={cardId}
                      className="flex items-center justify-between gap-3 rounded-md bg-cw-surface-input px-3 py-2"
                    >
                      <button
                        type="button"
                        onClick={() => setInspected({ cardId })}
                        className="flex items-center gap-2.5 min-w-0 text-left cursor-pointer"
                      >
                        <CardImage
                          src={card?.image}
                          alt={card?.name ?? cardId}
                          quality="thumb"
                          className="h-10 w-7 shrink-0 rounded-sm"
                        />
                        <span className="text-sm font-bold text-cw-text truncate">
                          {card?.name ?? cardId}
                        </span>
                      </button>
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-label="Убрать из избранного"
                        onClick={() => toggleFavorite(cardId)}
                      >
                        <Star className="h-4 w-4 fill-cw-warning text-cw-warning" aria-hidden="true" />
                      </Button>
                    </div>
                  );
                })}
              </div>
            )}
          </TabsContent>

          <TabsContent value="history" className="cw-scroll pr-1">
            {stats.recentMatches.length === 0 ? (
              <p className="text-sm text-cw-text-muted m-0 py-6">
                История последних матчей появится после завершённой партии.
              </p>
            ) : (
              <div className="flex flex-col gap-1.5">
                {stats.recentMatches.map((entry) => {
                  const hero = catalog.getHero(entry.heroId);
                  const replay = replays.find((r) => r.id === entry.id);
                  const dateText = new Date(entry.playedAt).toLocaleString('ru-RU', {
                    day: '2-digit',
                    month: '2-digit',
                    hour: '2-digit',
                    minute: '2-digit',
                  });
                  return (
                    <div
                      key={entry.id}
                      className="flex items-center justify-between gap-2.5 rounded-md bg-cw-surface-input px-3 py-2"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <CardImage
                          src={hero?.image}
                          alt={hero?.name ?? entry.heroId}
                          quality="thumb"
                          className="h-10 w-7 shrink-0 rounded-sm"
                        />
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span
                              className={`rounded-sm px-1.5 py-0.5 text-[10px] font-bold ${
                                entry.won
                                  ? 'bg-cw-success/20 text-cw-success'
                                  : 'bg-cw-danger/20 text-cw-danger'
                              }`}
                            >
                              {entry.won ? 'Победа' : 'Поражение'}
                            </span>
                            <span className="text-xs font-bold text-cw-text truncate">
                              {hero?.name ?? entry.heroId}
                            </span>
                          </div>
                          <div className="mt-0.5 text-[11px] text-cw-text-muted cw-tabular truncate">
                            {entry.mode === 'online' ? 'Онлайн' : 'Боты'} · Раундов: {entry.rounds} · Карт: {entry.cardsPlayed} · Урон: {entry.enemyHeroDamage}
                          </div>
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {replay && (
                          <Button
                            variant="secondary"
                            size="sm"
                            className="h-7 px-2 text-[11px]"
                            onClick={() => setActiveReplay(replay)}
                          >
                            <Play className="h-3 w-3" aria-hidden="true" />
                            Повтор
                          </Button>
                        )}
                        <span className="text-[10px] font-semibold text-cw-text-muted cw-tabular">
                          {dateText}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </TabsContent>

          <TabsContent value="achievements" className="cw-scroll pr-1">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {achievements.map((ach) => {
                const pct = ach.target > 0 ? Math.round((ach.progress / ach.target) * 100) : 0;
                return (
                  <div
                    key={ach.id}
                    className={`flex flex-col gap-1.5 rounded-md border p-2.5 ${
                      ach.unlocked
                        ? 'border-cw-primary/60 bg-cw-primary/10'
                        : 'border-cw-border bg-cw-surface-input'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-xs font-bold text-cw-text truncate">{ach.title}</div>
                        <div className="text-[11px] text-cw-text-muted leading-snug">
                          {ach.description}
                        </div>
                      </div>
                      {ach.unlocked ? (
                        <Check className="h-4 w-4 shrink-0 text-cw-success" aria-hidden="true" />
                      ) : (
                        <span className="shrink-0 text-[10px] font-bold text-cw-text-muted cw-tabular">
                          {ach.progress}/{ach.target}
                        </span>
                      )}
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-cw-surface-container">
                      <div
                        className={`h-full transition-[width] duration-300 ${
                          ach.unlocked ? 'bg-cw-success' : 'bg-cw-primary'
                        }`}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </TabsContent>
        </Tabs>
      </Panel>
    </div>
  );

  const syncColumn = (
    <Panel padding="md" className="flex flex-col gap-4 shrink-0 lg:h-full lg:overflow-y-auto cw-scroll">
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-display text-lg font-bold text-cw-text m-0">
          Синхронизация без регистрации
        </h2>
        <span className="text-xs font-bold text-cw-text-muted shrink-0">{syncLabel}</span>
      </div>

      <p className="text-xs leading-relaxed text-cw-text-secondary m-0">
        Ник, колоды, сундуки, избранные карты и статистика шифруются на устройстве и связываются между ПК и телефоном без почты и пароля.
      </p>

      <div className="flex flex-col items-center gap-3 rounded-lg bg-cw-surface-input p-4">
        {qrDataUrl && msLeft > 0 ? (
          <img
            src={qrDataUrl}
            alt="QR-код для сопряжения устройств"
            draggable={false}
            className="h-44 w-44 rounded-md bg-cw-card-rim p-1"
          />
        ) : (
          <div className="flex h-36 w-full items-center justify-center rounded-md border border-dashed border-cw-border text-xs font-semibold text-cw-text-muted text-center px-4">
            Создайте временный QR и 8-символьный код для привязки второго устройства
          </div>
        )}

        {pairCode && msLeft > 0 && (
          <div className="text-center">
            <div className="font-display text-2xl font-bold text-cw-text cw-tabular">
              {formatPairingCode(pairCode)}
            </div>
            <div className="text-xs font-semibold text-cw-text-muted cw-tabular">
              Действует {formatCountdown(msLeft)}
            </div>
          </div>
        )}

        <Button
          variant="primary"
          size="sm"
          disabled={!isOnline || pairBusy}
          onClick={() => void handleGeneratePair()}
        >
          <RefreshCw className="h-4 w-4" aria-hidden="true" />
          {pairCode && msLeft > 0 ? 'Обновить код' : 'Создать код'}
        </Button>
      </div>

      <form className="flex flex-col gap-2 pt-2 border-t border-cw-border" onSubmit={(e) => void handlePairSubmit(e)}>
        <label htmlFor="v4-pair-input" className="text-xs font-bold text-cw-text-muted">
          Подключить другое устройство
        </label>
        <div className="flex gap-2">
          <Input
            id="v4-pair-input"
            compact
            maxLength={8}
            placeholder="ABCD2345"
            value={pairInput}
            disabled={!isOnline || pairBusy}
            onChange={(e) => setPairInput(e.target.value.replace(/[^a-zA-Z0-9]/g, '').toUpperCase())}
            className="text-center tracking-wider uppercase"
          />
          <Button
            type="submit"
            variant="secondary"
            size="sm"
            disabled={!isOnline || pairBusy || pairInput.replace(/[^a-zA-Z0-9]/g, '').length < 6}
          >
            Связать
          </Button>
        </div>
      </form>

      {profile.syncKey && (
        <Button
          variant="secondary"
          size="sm"
          disabled={!isOnline || syncStatus === 'syncing'}
          onClick={() => void syncNow()}
        >
          <RefreshCw className="h-4 w-4" aria-hidden="true" />
          Синхронизировать сейчас
        </Button>
      )}

      {pairMessage && (
        <p className="text-xs font-semibold text-cw-text-secondary m-0">{pairMessage}</p>
      )}

      <div className="mt-auto flex flex-col gap-3 pt-3 border-t border-cw-border">
        <div className="flex flex-col gap-2 rounded-lg bg-cw-surface-input p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-bold text-cw-text">Изображения карт</span>
            <span className="text-[11px] font-semibold text-cw-text-muted cw-tabular">
              {cacheBusy && cacheProgress
                ? `${cacheProgress.done} / ${cacheProgress.total}`
                : `${cachedCount} / ${allImageUrls.length}`}
            </span>
          </div>
          <p className="m-0 text-[11px] leading-snug text-cw-text-secondary">
            Предзагрузите все карты, героев и земли для мгновенного открытия и игры офлайн.
          </p>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-cw-surface-container">
            <div
              className={`h-full transition-[width] duration-200 ${
                cachedCount >= allImageUrls.length && !cacheBusy ? 'bg-cw-success' : 'bg-cw-primary'
              }`}
              style={{
                width: `${
                  allImageUrls.length > 0
                    ? Math.min(
                        100,
                        Math.round(
                          ((cacheBusy && cacheProgress ? cacheProgress.done : cachedCount) /
                            allImageUrls.length) *
                            100,
                        ),
                      )
                    : 0
                }%`,
              }}
            />
          </div>
          <Button
            variant={cacheBusy ? 'secondary' : cachedCount >= allImageUrls.length ? 'secondary' : 'primary'}
            size="sm"
            disabled={!cacheBusy && !isOnline}
            onClick={() => void handleDownloadAllImages()}
          >
            {cacheBusy ? (
              <>
                <X className="h-4 w-4" aria-hidden="true" />
                Отменить
              </>
            ) : cachedCount >= allImageUrls.length ? (
              <>
                <Check className="h-4 w-4 text-cw-success" aria-hidden="true" />
                Все изображения скачаны
              </>
            ) : (
              <>
                <ImageDown className="h-4 w-4" aria-hidden="true" />
                Скачать все изображения
              </>
            )}
          </Button>
          {cacheStatus && (
            <p className="m-0 text-[11px] font-semibold text-cw-text-secondary">{cacheStatus}</p>
          )}
        </div>

        <div className="flex flex-wrap gap-2">
          <Button variant="ghost" size="sm" onClick={handleExport}>
            <Download className="h-4 w-4" aria-hidden="true" />
            Экспорт JSON
          </Button>
          <Button variant="ghost" size="sm" onClick={() => fileInputRef.current?.click()}>
            <Upload className="h-4 w-4" aria-hidden="true" />
            Импорт JSON
          </Button>
          <input
            ref={fileInputRef}
            type="file"
            accept="application/json,.json"
            className="hidden"
            onChange={(e) => void handleImportFile(e)}
          />
        </div>
      </div>
    </Panel>
  );

  return (
    <main className="h-[100dvh] w-full overflow-hidden flex flex-col px-4 py-4 sm:px-8 sm:py-6">
      <div className="mx-auto flex h-full w-full max-w-[1280px] flex-col gap-4 min-h-0">
        <header className="flex items-center gap-3 shrink-0">
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              soundEngine.playButtonClick();
              onBack();
            }}
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            Назад
          </Button>
          <h1 className="font-display text-2xl sm:text-3xl font-bold text-cw-text m-0">Профиль</h1>
        </header>

        {/* Desktop & landscape 2-column layout */}
        <div className="cw-profile-desktop flex-1 min-h-0">
          {statsColumn}
          {syncColumn}
        </div>

        {/* Mobile portrait tabbed zero-scroll layout */}
        <div className="cw-profile-mobile flex-col gap-3 flex-1 min-h-0">
          <Tabs defaultValue="stats" className="flex flex-col gap-3 flex-1 min-h-0">
            <TabsList className="w-fit shrink-0">
              <TabsTrigger value="stats">Статистика</TabsTrigger>
              <TabsTrigger value="sync">Синхронизация</TabsTrigger>
            </TabsList>
            <TabsContent value="stats" className="min-h-0 flex flex-col">
              {statsColumn}
            </TabsContent>
            <TabsContent value="sync" className="cw-scroll min-h-0">
              {syncColumn}
            </TabsContent>
          </Tabs>
        </div>
      </div>

      <CardDetailDialog target={inspected} onClose={() => setInspected(null)} />
      <ReplayViewerDialog replay={activeReplay} onClose={() => setActiveReplay(null)} />
    </main>
  );
}
