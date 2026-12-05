import { DEFAULT_SETTINGS, UserSettings } from '../types/chat';

const STORAGE_KEYS = {
  settings: 'zara_voice_settings_v2',
  theme: 'zara_theme_v2',
} as const;

const LEGACY_KEYS = [
  'fatima_voice_settings_v1',
  'fatima_theme_v1',
  'maya_voice_settings_v1',
  'maya_theme_v1',
  'zia_ai_chats_v1',
  'zia_ai_settings_v1',
  'zara_local_profile_v1',
  'zara_local_settings_v1',
  'zara_local_chats_v1',
  'zara_local_memories_v1',
  'zara_local_gallery_v1',
  'zara_local_entertainment_v1',
  'zara_local_music_v1',
  'zara_local_search_history_v1',
  'zara_theme_v1',
];

function safeReadJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function safeWriteJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore storage quota errors
  }
}

export function clearLegacyStorageKeys(): void {
  try {
    // Migrate previous voice preferences seamlessly before cleaning legacy keys
    if (!localStorage.getItem(STORAGE_KEYS.settings)) {
      const prev = localStorage.getItem('fatima_voice_settings_v1');
      if (prev) localStorage.setItem(STORAGE_KEYS.settings, prev);
    }
    if (!localStorage.getItem(STORAGE_KEYS.theme)) {
      const prevTheme = localStorage.getItem('fatima_theme_v1');
      if (prevTheme) localStorage.setItem(STORAGE_KEYS.theme, prevTheme);
    }
    for (const key of LEGACY_KEYS) {
      localStorage.removeItem(key);
    }
  } catch {
    // Ignore
  }
}

export function readPreferredTheme(): 'light' | 'dark' {
  try {
    const val = localStorage.getItem(STORAGE_KEYS.theme);
    return val === 'light' ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
}

export function readLocalSettings(): UserSettings {
  const stored = safeReadJson<Partial<UserSettings>>(STORAGE_KEYS.settings, {});
  const theme =
    stored.theme === 'light' || stored.theme === 'dark'
      ? stored.theme
      : readPreferredTheme();

  const rawOffset = typeof stored.vadThresholdOffset === 'number' ? stored.vadThresholdOffset : 0;
  const vadThresholdOffset = Math.max(-2, Math.min(2, Math.round(rawOffset)));
  const calibratedNoiseFloor =
    typeof stored.calibratedNoiseFloor === 'number' &&
    Number.isFinite(stored.calibratedNoiseFloor) &&
    stored.calibratedNoiseFloor > 0 &&
    stored.calibratedNoiseFloor < 0.2
      ? stored.calibratedNoiseFloor
      : undefined;

  return {
    ...DEFAULT_SETTINGS,
    ...stored,
    theme,
    name: typeof stored.name === 'string' ? stored.name.trim().slice(0, 60) : '',
    voiceName: stored.voiceName === 'Zephyr' ? 'Zephyr' : 'Kore',
    preferredLanguage:
      typeof stored.preferredLanguage === 'string' && stored.preferredLanguage.trim()
        ? stored.preferredLanguage
        : 'ur-PK',
    vadSensitivity:
      stored.vadSensitivity === 'sensitive' ||
      stored.vadSensitivity === 'balanced' ||
      stored.vadSensitivity === 'strict'
        ? stored.vadSensitivity
        : 'balanced',
    vadThresholdOffset,
    calibratedNoiseFloor,
    noiseFilteringEnabled: stored.noiseFilteringEnabled !== false,
    showCaptions: stored.showCaptions !== false,
  };
}

export function saveLocalSettings(settings: UserSettings): void {
  safeWriteJson(STORAGE_KEYS.settings, settings);
  try {
    localStorage.setItem(STORAGE_KEYS.theme, settings.theme);
  } catch {
    // Ignore
  }
}

export function resetVoiceSettings(): UserSettings {
  try {
    localStorage.removeItem(STORAGE_KEYS.settings);
    clearLegacyStorageKeys();
  } catch {
    // Ignore
  }
  const fresh = { ...DEFAULT_SETTINGS, theme: readPreferredTheme() };
  saveLocalSettings(fresh);
  return fresh;
}
