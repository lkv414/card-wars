import { useEffect, useRef, useState } from 'react';
import { Download, HardDrive, Music, Smartphone, Trash2, Volume2, VolumeX } from 'lucide-react';
import {
  clearOfflineArtCache,
  downloadOfflinePack,
  getOfflineCacheStats,
  type OfflineCacheStats,
  type OfflinePackProgress,
} from '../pwa';
import { useSettingsStore } from '../../stores';
import { Button, Dialog, Switch } from '../ui';

export interface SettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function SettingsDialog({ open, onOpenChange }: SettingsDialogProps) {
  const muted = useSettingsStore((s) => s.muted);
  const volume = useSettingsStore((s) => s.volume);
  const musicVolume = useSettingsStore((s) => s.musicVolume);
  const music = useSettingsStore((s) => s.music);
  const quality = useSettingsStore((s) => s.quality);
  const shake = useSettingsStore((s) => s.shake);
  const haptics = useSettingsStore((s) => s.haptics);
  const setMuted = useSettingsStore((s) => s.setMuted);
  const setVolume = useSettingsStore((s) => s.setVolume);
  const setMusicVolume = useSettingsStore((s) => s.setMusicVolume);
  const toggleMusic = useSettingsStore((s) => s.toggleMusic);
  const setQuality = useSettingsStore((s) => s.setQuality);
  const setShake = useSettingsStore((s) => s.setShake);
  const setHaptics = useSettingsStore((s) => s.setHaptics);

  const [cacheStats, setCacheStats] = useState<OfflineCacheStats | null>(null);
  const [packProgress, setPackProgress] = useState<OfflinePackProgress | null>(null);
  const [packBusy, setPackBusy] = useState(false);
  const [packNote, setPackNote] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const refreshStats = () => {
    void getOfflineCacheStats().then(setCacheStats);
  };

  useEffect(() => {
    if (!open) {
      abortRef.current?.abort();
      return;
    }
    setPackNote(null);
    refreshStats();
  }, [open]);

  const handleDownloadPack = async () => {
    if (packBusy) return;
    setPackBusy(true);
    setPackNote(null);
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const result = await downloadOfflinePack(setPackProgress, controller.signal);
      setPackNote(`Готово: в кэше ${result.done} из ${result.total} файлов`);
      refreshStats();
    } catch (err) {
      if (!controller.signal.aborted) {
        setPackNote(err instanceof Error ? err.message : 'Не удалось загрузить офлайн пакет');
      }
    } finally {
      setPackBusy(false);
      abortRef.current = null;
    }
  };

  const handleClearCache = async () => {
    await clearOfflineArtCache();
    setPackProgress(null);
    setPackNote('Кэш иллюстраций очищен');
    refreshStats();
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Настройки"
      className="w-[min(94vw,460px)]"
      footer={
        <Button variant="primary" size="md" onClick={() => onOpenChange(false)}>
          Готово
        </Button>
      }
    >
      <div className="flex flex-col gap-4">
        <div className="flex items-center justify-between gap-4">
          <div className="min-w-0">
            <div className="text-sm font-bold text-cw-text inline-flex items-center gap-2">
              {muted ? <VolumeX className="h-4 w-4 text-cw-text-muted" aria-hidden="true" /> : <Volume2 className="h-4 w-4 text-cw-text-secondary" aria-hidden="true" />}
              Звуковые эффекты
            </div>
            <p className="text-xs text-cw-text-muted m-0">Щелчки, удары и флюп карт</p>
          </div>
          <Switch
            ariaLabel="Звуковые эффекты"
            checked={!muted}
            onCheckedChange={(on) => setMuted(!on)}
          />
        </div>

        <label className="flex flex-col gap-2">
          <span className="flex items-center justify-between text-xs font-bold text-cw-text-secondary">
            <span>Громкость эффектов</span>
            <span className="cw-tabular">{volume}%</span>
          </span>
          <input
            type="range"
            min={0}
            max={100}
            value={volume}
            disabled={muted}
            onChange={(e) => setVolume(Number(e.target.value))}
            className="w-full accent-cw-primary cursor-pointer disabled:opacity-45"
          />
        </label>

        <div className="flex flex-col gap-3 border-t border-cw-border pt-4">
          <div className="flex items-center justify-between gap-4">
            <div>
              <div className="text-sm font-bold text-cw-text inline-flex items-center gap-2">
                <Music className="h-4 w-4 text-cw-text-secondary" aria-hidden="true" />
                Фоновая музыка
              </div>
              <p className="text-xs text-cw-text-muted m-0">Адаптивная мелодия под тему и фазу боя</p>
            </div>
            <Switch ariaLabel="Фоновая музыка" checked={music} onCheckedChange={() => toggleMusic()} />
          </div>

          <label className="flex flex-col gap-2">
            <span className="flex items-center justify-between text-xs font-bold text-cw-text-secondary">
              <span>Громкость музыки</span>
              <span className="cw-tabular">{musicVolume}%</span>
            </span>
            <input
              type="range"
              min={0}
              max={100}
              value={musicVolume}
              disabled={muted || !music}
              onChange={(e) => setMusicVolume(Number(e.target.value))}
              className="w-full accent-cw-primary cursor-pointer disabled:opacity-45"
            />
          </label>
        </div>

        <div className="flex items-center justify-between gap-4 border-t border-cw-border pt-4">
          <div>
            <div className="text-sm font-bold text-cw-text inline-flex items-center gap-2">
              <Smartphone className="h-4 w-4 text-cw-text-secondary" aria-hidden="true" />
              Виброотдача
            </div>
            <p className="text-xs text-cw-text-muted m-0">Тактильный отклик на телефоне при розыгрыше и ударах</p>
          </div>
          <Switch ariaLabel="Виброотдача" checked={haptics} onCheckedChange={setHaptics} />
        </div>

        <div className="flex items-center justify-between gap-4 border-t border-cw-border pt-4">
          <div>
            <div className="text-sm font-bold text-cw-text">Высокое качество 3D</div>
            <p className="text-xs text-cw-text-muted m-0">Тени, сглаживание и живые фоны тем</p>
          </div>
          <Switch
            ariaLabel="Высокое качество 3D"
            checked={quality === 'high'}
            onCheckedChange={(high) => setQuality(high ? 'high' : 'low')}
          />
        </div>

        <div className="flex items-center justify-between gap-4 border-t border-cw-border pt-4">
          <div>
            <div className="text-sm font-bold text-cw-text">Тряска камеры</div>
            <p className="text-xs text-cw-text-muted m-0">Отдача при сильных ударах</p>
          </div>
          <Switch ariaLabel="Тряска камеры" checked={shake} onCheckedChange={setShake} />
        </div>

        <div className="flex flex-col gap-3 border-t border-cw-border pt-4">
          <div className="flex items-center justify-between gap-3">
            <div>
              <div className="text-sm font-bold text-cw-text inline-flex items-center gap-2">
                <HardDrive className="h-4 w-4 text-cw-text-secondary" aria-hidden="true" />
                Офлайн-пакет миниатюр
              </div>
              <p className="text-xs text-cw-text-muted m-0 cw-tabular">
                {cacheStats
                  ? `Миниатюр: ${cacheStats.thumbCount}, HD: ${cacheStats.hdCount}, занято ${cacheStats.estimatedUsageMb} МБ`
                  : 'Подсчёт кэша...'}
              </p>
            </div>
          </div>

          {packProgress && (
            <div className="flex flex-col gap-1">
              <div className="h-2 w-full overflow-hidden rounded-full bg-cw-surface-input">
                <div
                  className="h-full bg-cw-primary transition-[transform] duration-150 origin-left"
                  style={{
                    transform: `scaleX(${packProgress.total > 0 ? packProgress.done / packProgress.total : 0})`,
                  }}
                />
              </div>
              <span className="text-xs text-cw-text-muted cw-tabular">
                {packProgress.done} / {packProgress.total}
              </span>
            </div>
          )}

          {packNote && <p className="text-xs font-semibold text-cw-text-secondary m-0">{packNote}</p>}

          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" size="sm" onClick={() => void handleDownloadPack()} disabled={packBusy}>
              <Download className="h-4 w-4" aria-hidden="true" />
              {packBusy ? 'Загрузка...' : 'Скачать для офлайна'}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => void handleClearCache()} disabled={packBusy}>
              <Trash2 className="h-4 w-4" aria-hidden="true" />
              Очистить кэш
            </Button>
          </div>
        </div>
      </div>
    </Dialog>
  );
}
