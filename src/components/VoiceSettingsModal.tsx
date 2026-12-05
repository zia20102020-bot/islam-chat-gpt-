import React, { useMemo, useState } from 'react';
import {
  Activity,
  Check,
  Globe,
  Mic,
  Moon,
  RotateCcw,
  Search,
  Shield,
  Sliders,
  Sun,
  Volume2,
  X,
} from 'lucide-react';
import {
  SUPPORTED_LANGUAGES,
  UserSettings,
  VOICE_TONE_OPTIONS,
  VadSensitivity,
  VoiceName,
  VoiceTone,
  getLanguageOption,
} from '../types/chat';
import { calibrateMicrophoneRoom } from '../utils/voiceActivity';

interface VoiceSettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  settings: UserSettings;
  onUpdateSettings: (next: UserSettings) => void;
  onResetSettings: () => void;
  onOpenPrivacy: () => void;
}

const VOICE_OPTIONS: { id: VoiceName; label: string; note: string }[] = [
  { id: 'Kore', label: 'Zara — Warm Female', note: 'Natural, polite Pakistani Urdu & multilingual female voice' },
  { id: 'Zephyr', label: 'Zara — Bright Female', note: 'Clear, friendly conversational female voice' },
];

const VAD_OPTIONS: { id: VadSensitivity; label: string; description: string }[] = [
  {
    id: 'sensitive',
    label: 'Quiet Room',
    description: 'Picks up soft whispers easily',
  },
  {
    id: 'balanced',
    label: 'Balanced',
    description: 'Ignores ambient noise while catching natural speech',
  },
  {
    id: 'strict',
    label: 'Noisy Room',
    description: 'Filters strong fan, TV, traffic, and keyboard noise',
  },
];

const THRESHOLD_LABELS: Record<number, string> = {
  [-2]: 'Very Sensitive (-2)',
  [-1]: 'Soft Voice (-1)',
  0: 'Standard (0)',
  1: 'Noise Guard (+1)',
  2: 'Strong Filter (+2)',
};

export const VoiceSettingsModal: React.FC<VoiceSettingsModalProps> = ({
  isOpen,
  onClose,
  settings,
  onUpdateSettings,
  onResetSettings,
  onOpenPrivacy,
}) => {
  const [langQuery, setLangQuery] = useState('');
  const [isCalibrating, setIsCalibrating] = useState(false);
  const [calibrationNote, setCalibrationNote] = useState<string | null>(null);
  const [calibrationError, setCalibrationError] = useState<string | null>(null);

  const filteredLanguages = useMemo(() => {
    const q = langQuery.trim().toLowerCase();
    if (!q) return SUPPORTED_LANGUAGES;
    return SUPPORTED_LANGUAGES.filter(
      (l) =>
        l.label.toLowerCase().includes(q) ||
        l.nativeLabel.toLowerCase().includes(q) ||
        l.code.toLowerCase().includes(q)
    );
  }, [langQuery]);

  if (!isOpen) return null;

  const activeLang = getLanguageOption(settings.preferredLanguage);
  const thresholdOffset = settings.vadThresholdOffset ?? 0;

  const handleCalibrateRoom = async () => {
    setIsCalibrating(true);
    setCalibrationError(null);
    setCalibrationNote(null);
    try {
      const result = await calibrateMicrophoneRoom();
      onUpdateSettings({
        ...settings,
        calibratedNoiseFloor: result.measuredNoiseFloor,
        vadSensitivity: result.recommendedSensitivity,
        vadThresholdOffset: result.recommendedOffset,
      });
      setCalibrationNote(
        `Calibrated room floor (${result.ambientDb} dBFS) → ${
          result.recommendedSensitivity === 'sensitive'
            ? 'Quiet Room'
            : result.recommendedSensitivity === 'strict'
              ? 'Noisy Room'
              : 'Balanced'
        } preset applied.`
      );
    } catch (err) {
      setCalibrationError(
        err instanceof Error
          ? err.message
          : 'Could not access microphone for room calibration.'
      );
    } finally {
      setIsCalibrating(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="voice-settings-title"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg overflow-hidden rounded-2xl border border-neutral-200 bg-white shadow-xl dark:border-neutral-800 dark:bg-[#151921]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-neutral-200 px-6 py-4 dark:border-neutral-800">
          <div className="flex items-center gap-2.5">
            <Sliders className="h-5 w-5 text-emerald-600 dark:text-emerald-400" />
            <h2
              id="voice-settings-title"
              className="font-display text-lg font-semibold text-neutral-900 dark:text-white"
            >
              ZARA Voice Settings
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-neutral-500 transition-colors hover:bg-neutral-100 hover:text-neutral-900 dark:text-neutral-400 dark:hover:bg-neutral-800 dark:hover:text-white"
            aria-label="Close voice settings"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="max-h-[75vh] space-y-5 overflow-y-auto px-6 py-5 text-sm">
          {/* Searchable Multilingual Voice Selector (Urdu Default) */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-neutral-500 dark:text-neutral-400">
                <Globe className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                <span>Voice Language ({SUPPORTED_LANGUAGES.length}+ Supported)</span>
              </span>
              <span className="text-xs font-medium text-emerald-700 dark:text-emerald-400">
                {activeLang.label} ({activeLang.nativeLabel})
              </span>
            </div>

            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-neutral-400" />
              <input
                type="search"
                value={langQuery}
                onChange={(e) => setLangQuery(e.target.value)}
                placeholder="Search Urdu, Punjabi, Arabic, English, Korean..."
                aria-label="Search supported voice languages"
                className="h-9 w-full rounded-xl border border-neutral-200 bg-neutral-50 pr-3 pl-8 text-xs text-neutral-900 placeholder:text-neutral-400 focus:border-emerald-600 focus:outline-none dark:border-neutral-700 dark:bg-[#0E1116] dark:text-white"
              />
            </div>

            <div className="grid max-h-44 grid-cols-2 gap-1.5 overflow-y-auto rounded-xl border border-neutral-200 bg-neutral-50/70 p-2 dark:border-neutral-800 dark:bg-[#0E1116]">
              {filteredLanguages.map((lang) => {
                const selected = settings.preferredLanguage === lang.code;
                return (
                  <button
                    key={lang.code}
                    type="button"
                    onClick={() =>
                      onUpdateSettings({ ...settings, preferredLanguage: lang.code })
                    }
                    className={`flex items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition-colors ${
                      selected
                        ? 'bg-emerald-700 font-semibold text-white'
                        : 'bg-white text-neutral-800 hover:bg-neutral-100 dark:bg-[#151921] dark:text-neutral-200 dark:hover:bg-neutral-800'
                    }`}
                  >
                    <div className="min-w-0 truncate">
                      <span className="block truncate">{lang.label}</span>
                      <span
                        className={`block truncate text-[11px] ${
                          selected ? 'text-emerald-100' : 'text-neutral-500 dark:text-neutral-400'
                        }`}
                      >
                        {lang.nativeLabel}
                      </span>
                    </div>
                    {selected && <Check className="h-3.5 w-3.5 shrink-0" />}
                  </button>
                );
              })}
              {filteredLanguages.length === 0 && (
                <p className="col-span-2 py-3 text-center text-xs text-neutral-500">
                  No matching language found. You can also ask ZARA verbally to speak any world language.
                </p>
              )}
            </div>
            <p className="text-xs text-neutral-500 dark:text-neutral-400">
              Urdu (اردو) is the default language. Ask ZARA verbally anytime to switch to Punjabi, Arabic, English, or any language.
            </p>
          </div>

          {/* Female Voice Choice */}
          <div className="space-y-2">
            <span className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-neutral-500 dark:text-neutral-400">
              <Volume2 className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
              <span>Female Voice Profile</span>
            </span>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {VOICE_OPTIONS.map((v) => {
                const active = settings.voiceName === v.id;
                return (
                  <button
                    key={v.id}
                    type="button"
                    onClick={() => onUpdateSettings({ ...settings, voiceName: v.id })}
                    className={`rounded-xl border p-3 text-left transition-colors ${
                      active
                        ? 'border-emerald-600 bg-emerald-50/80 text-emerald-950 dark:border-emerald-500 dark:bg-emerald-950/40 dark:text-emerald-100'
                        : 'border-neutral-200 bg-white text-neutral-700 hover:bg-neutral-50 dark:border-neutral-800 dark:bg-[#0E1116] dark:text-neutral-300 dark:hover:bg-neutral-800/60'
                    }`}
                  >
                    <div className="text-xs font-semibold">{v.label}</div>
                    <div className="mt-0.5 text-[11px] opacity-75">{v.note}</div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Emotional Intelligence & Respectful Voice Tone */}
          <div className="space-y-1.5">
            <label
              htmlFor="fatima-tone-select"
              className="block text-xs font-semibold uppercase tracking-wider text-neutral-500 dark:text-neutral-400"
            >
              Emotional Expression &amp; Tone
            </label>
            <select
              id="fatima-tone-select"
              value={settings.voiceTone}
              onChange={(e) =>
                onUpdateSettings({ ...settings, voiceTone: e.target.value as VoiceTone })
              }
              className="h-10 w-full rounded-xl border border-neutral-200 bg-neutral-50 px-3 text-sm text-neutral-900 focus:border-emerald-600 focus:outline-none dark:border-neutral-700 dark:bg-[#0E1116] dark:text-white"
            >
              {VOICE_TONE_OPTIONS.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.label} — {t.description}
                </option>
              ))}
            </select>
          </div>

          {/* Adaptive Noise Filtering, Threshold Adjustment & Live Room Calibration */}
          <div className="space-y-3 rounded-xl border border-neutral-200 bg-neutral-50/70 p-3.5 dark:border-neutral-800 dark:bg-[#0E1116]">
            <div className="flex items-center justify-between gap-3">
              <div>
                <div className="font-medium text-neutral-900 dark:text-white">
                  Noise Suppression &amp; Echo Filter
                </div>
                <div className="text-xs text-neutral-500 dark:text-neutral-400">
                  Filters fan, TV, keyboard, and traffic noise so ZARA stays quiet when you are silent
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={settings.noiseFilteringEnabled}
                onClick={() =>
                  onUpdateSettings({
                    ...settings,
                    noiseFilteringEnabled: !settings.noiseFilteringEnabled,
                  })
                }
                className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors ${
                  settings.noiseFilteringEnabled
                    ? 'bg-emerald-600'
                    : 'bg-neutral-300 dark:bg-neutral-700'
                }`}
              >
                <span
                  className={`inline-block h-5 w-5 transform rounded-full bg-white shadow-sm transition-transform ${
                    settings.noiseFilteringEnabled ? 'translate-x-5' : 'translate-x-0'
                  }`}
                />
              </button>
            </div>

            <div className="space-y-1.5 pt-1">
              <div className="text-xs font-medium text-neutral-700 dark:text-neutral-300">
                Microphone Sensitivity
              </div>
              <div className="grid grid-cols-3 gap-2">
                {VAD_OPTIONS.map((opt) => {
                  const active = settings.vadSensitivity === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() =>
                        onUpdateSettings({ ...settings, vadSensitivity: opt.id })
                      }
                      title={opt.description}
                      className={`rounded-lg border px-2.5 py-2 text-center text-xs font-medium transition-colors ${
                        active
                          ? 'border-emerald-600 bg-emerald-700 text-white'
                          : 'border-neutral-200 bg-white text-neutral-700 hover:bg-neutral-100 dark:border-neutral-700 dark:bg-[#151921] dark:text-neutral-300 dark:hover:bg-neutral-800'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Fine Voice Activity Threshold Slider */}
            <div className="space-y-1.5 pt-1">
              <div className="flex items-center justify-between text-xs">
                <label
                  htmlFor="vad-threshold-slider"
                  className="font-medium text-neutral-700 dark:text-neutral-300"
                >
                  Voice Activity Threshold
                </label>
                <span className="font-medium text-emerald-700 dark:text-emerald-400">
                  {THRESHOLD_LABELS[thresholdOffset] ?? 'Standard (0)'}
                </span>
              </div>
              <input
                id="vad-threshold-slider"
                type="range"
                min={-2}
                max={2}
                step={1}
                value={thresholdOffset}
                onChange={(e) =>
                  onUpdateSettings({
                    ...settings,
                    vadThresholdOffset: Number(e.target.value),
                  })
                }
                className="h-1.5 w-full cursor-pointer appearance-none rounded-lg bg-neutral-200 accent-emerald-600 dark:bg-neutral-700"
              />
              <div className="flex justify-between text-[11px] text-neutral-500 dark:text-neutral-400">
                <span>Quiet Voice</span>
                <span>Balanced</span>
                <span>Strong Noise Rejection</span>
              </div>
            </div>

            {/* Real Ambient Room Calibration */}
            <div className="space-y-2 border-t border-neutral-200/80 pt-2.5 dark:border-neutral-800">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs text-neutral-600 dark:text-neutral-400">
                  {typeof settings.calibratedNoiseFloor === 'number'
                    ? `Calibrated floor: ${Math.round(
                        20 * Math.log10(Math.max(0.0001, settings.calibratedNoiseFloor))
                      )} dBFS`
                    : 'Sample 1.4s of quiet room air to tune filter'}
                </span>
                <button
                  type="button"
                  onClick={() => void handleCalibrateRoom()}
                  disabled={isCalibrating}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-emerald-600/40 bg-emerald-50 px-2.5 py-1.5 text-xs font-medium text-emerald-800 transition-colors hover:bg-emerald-100 disabled:opacity-60 dark:border-emerald-500/40 dark:bg-emerald-950/50 dark:text-emerald-300 dark:hover:bg-emerald-900/60"
                >
                  {isCalibrating ? (
                    <Activity className="h-3.5 w-3.5 animate-pulse" />
                  ) : (
                    <Mic className="h-3.5 w-3.5" />
                  )}
                  <span>
                    {isCalibrating ? 'Listening to room noise...' : 'Calibrate Microphone'}
                  </span>
                </button>
              </div>
              {calibrationNote && (
                <p className="text-xs font-medium text-emerald-700 dark:text-emerald-400">
                  {calibrationNote}
                </p>
              )}
              {calibrationError && (
                <p className="text-xs font-medium text-amber-700 dark:text-amber-400">
                  {calibrationError}
                </p>
              )}
            </div>
          </div>

          {/* On-Screen Captions & Theme */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <button
              type="button"
              onClick={() =>
                onUpdateSettings({
                  ...settings,
                  showCaptions: !settings.showCaptions,
                })
              }
              className="flex items-center justify-between rounded-xl border border-neutral-200 px-3.5 py-2.5 text-left text-xs font-medium text-neutral-800 hover:bg-neutral-50 dark:border-neutral-800 dark:text-neutral-200 dark:hover:bg-neutral-800/60"
            >
              <span>Live Voice Captions</span>
              <span
                className={`font-semibold ${
                  settings.showCaptions
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-neutral-400'
                }`}
              >
                {settings.showCaptions ? 'Shown' : 'Hidden'}
              </span>
            </button>

            <button
              type="button"
              onClick={() =>
                onUpdateSettings({
                  ...settings,
                  theme: settings.theme === 'dark' ? 'light' : 'dark',
                })
              }
              className="flex items-center justify-between rounded-xl border border-neutral-200 px-3.5 py-2.5 text-left text-xs font-medium text-neutral-800 hover:bg-neutral-50 dark:border-neutral-800 dark:text-neutral-200 dark:hover:bg-neutral-800/60"
            >
              <span>Appearance</span>
              <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-600 dark:text-emerald-400">
                {settings.theme === 'dark' ? (
                  <>
                    <Moon className="h-3.5 w-3.5" />
                    <span>Dark</span>
                  </>
                ) : (
                  <>
                    <Sun className="h-3.5 w-3.5" />
                    <span>Light</span>
                  </>
                )}
              </span>
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-neutral-200 px-6 py-3.5 dark:border-neutral-800">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={onOpenPrivacy}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-neutral-600 hover:text-emerald-600 dark:text-neutral-400 dark:hover:text-emerald-400"
            >
              <Shield className="h-3.5 w-3.5" />
              <span>Privacy Policy</span>
            </button>
            <button
              type="button"
              onClick={onResetSettings}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-neutral-500 hover:text-red-600 dark:text-neutral-400 dark:hover:text-red-400"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>Reset</span>
            </button>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg bg-emerald-700 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-emerald-800 dark:bg-emerald-600 dark:hover:bg-emerald-500"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
