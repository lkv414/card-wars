import { beforeEach, describe, expect, it } from 'vitest';
import { soundEngine, type MusicMood, type SoundProfile } from './SoundEngine';

describe('SoundEngine', () => {
  beforeEach(() => {
    soundEngine.setMuted(false);
    soundEngine.setVolume(0.7);
    soundEngine.setMusicVolume(0.55);
    soundEngine.setShakeEnabled(true);
    soundEngine.setHapticsEnabled(true);
    soundEngine.setProfile('tabletop');
    soundEngine.setMusicMood('menu');
  });

  it('provides default sound settings and allows toggles with clamping', () => {
    expect(soundEngine.getSettings().volume).toBe(0.7);
    expect(soundEngine.getSettings().musicVolume).toBe(0.55);
    expect(soundEngine.getSettings().muted).toBe(false);
    expect(soundEngine.isShakeEnabled()).toBe(true);
    expect(soundEngine.isHapticsEnabled()).toBe(true);

    soundEngine.setMuted(true);
    expect(soundEngine.getSettings().muted).toBe(true);

    soundEngine.setVolume(0.35);
    expect(soundEngine.getSettings().volume).toBe(0.35);

    soundEngine.setMusicVolume(1.5);
    expect(soundEngine.getMusicVolume()).toBe(1);
    soundEngine.setMusicVolume(-0.2);
    expect(soundEngine.getMusicVolume()).toBe(0);

    soundEngine.setShakeEnabled(false);
    expect(soundEngine.isShakeEnabled()).toBe(false);

    soundEngine.setHapticsEnabled(false);
    expect(soundEngine.isHapticsEnabled()).toBe(false);

    expect(soundEngine.isMusicEnabled()).toBe(false);
    soundEngine.startMusic();
    expect(soundEngine.isMusicEnabled()).toBe(true);
    soundEngine.stopMusic();
    expect(soundEngine.isMusicEnabled()).toBe(false);
    const toggled = soundEngine.toggleMusic();
    expect(toggled).toBe(true);
    expect(soundEngine.isMusicEnabled()).toBe(true);
    soundEngine.stopMusic();
  });

  it('supports all 4 theme sound profiles and 4 adaptive music moods', () => {
    const profiles: SoundProfile[] = ['tabletop', 'hologram', 'candy', 'lich'];
    const moods: MusicMood[] = ['menu', 'calm', 'combat', 'tense'];

    for (const p of profiles) {
      soundEngine.setProfile(p);
      expect(soundEngine.getProfile()).toBe(p);
      expect(() => soundEngine.playCardSelect()).not.toThrow();
      expect(() => soundEngine.playButtonClick()).not.toThrow();
    }
    for (const m of moods) {
      soundEngine.setMusicMood(m);
      expect(soundEngine.getMusicMood()).toBe(m);
    }
  });

  it('provides random pitch detune variance within expected bounds', () => {
    for (let i = 0; i < 20; i++) {
      const detune = soundEngine.randomDetune(65);
      expect(detune).toBeGreaterThanOrEqual(-65);
      expect(detune).toBeLessThanOrEqual(65);
    }
  });

  it('safely calls all play methods with stereo pan args in headless / node environment', () => {
    const pans = [-0.7, 0, 0.7] as const;
    for (const pan of pans) {
      expect(() => soundEngine.playCardDiscard(pan)).not.toThrow();
      expect(() => soundEngine.playCardPlay(pan)).not.toThrow();
      expect(() => soundEngine.playCardDraw(pan)).not.toThrow();
      expect(() => soundEngine.playFloop(pan)).not.toThrow();
      expect(() => soundEngine.playSpellCast(pan)).not.toThrow();
      expect(() => soundEngine.playAttackHit(3, pan)).not.toThrow();
      expect(() => soundEngine.playCreatureDestroyed(pan)).not.toThrow();
      expect(() => soundEngine.playHeroDamage(5, pan)).not.toThrow();
      expect(() => soundEngine.playShield(pan)).not.toThrow();
      expect(() => soundEngine.playBurn(pan)).not.toThrow();
      expect(() => soundEngine.playHeroAbility(pan)).not.toThrow();
      expect(() => soundEngine.playLandFlip(pan)).not.toThrow();
      expect(() => soundEngine.playFreeze(pan)).not.toThrow();
      expect(() => soundEngine.playLandFreeze(pan)).not.toThrow();
      expect(() => soundEngine.playHeal(pan)).not.toThrow();
    }

    expect(() => soundEngine.playCardHover()).not.toThrow();
    expect(() => soundEngine.playCardSelect()).not.toThrow();
    expect(() => soundEngine.playTurnStart(true)).not.toThrow();
    expect(() => soundEngine.playTurnStart(false)).not.toThrow();
    expect(() => soundEngine.playDiceRoll()).not.toThrow();
    expect(() => soundEngine.playCoinFlip()).not.toThrow();
    expect(() => soundEngine.playGong()).not.toThrow();
    expect(() => soundEngine.playFuseTick(true)).not.toThrow();
    expect(() => soundEngine.playFuseTick(false)).not.toThrow();
    expect(() => soundEngine.playButtonClick()).not.toThrow();
    expect(() => soundEngine.playEmoteChirp()).not.toThrow();
    expect(() => soundEngine.playEmote()).not.toThrow();
    expect(() => soundEngine.playVictoryFanfare()).not.toThrow();
    expect(() => soundEngine.playVictory()).not.toThrow();
    expect(() => soundEngine.playDefeatSound()).not.toThrow();
    expect(() => soundEngine.playDefeat()).not.toThrow();
    expect(() => soundEngine.playTomatoThrow()).not.toThrow();
    expect(() => soundEngine.playTomatoSplat()).not.toThrow();
    expect(() => soundEngine.playError()).not.toThrow();
    expect(() => soundEngine.playModalOpen()).not.toThrow();
    expect(() => soundEngine.playModalClose()).not.toThrow();
    expect(() => soundEngine.playDeckSave()).not.toThrow();
  });
});
