export type VoiceName = 'Kore' | 'Zephyr';

export type VadSensitivity = 'sensitive' | 'balanced' | 'strict';

export type VoiceTone =
  | 'auto'
  | 'cheerful'
  | 'warm'
  | 'excited'
  | 'curious'
  | 'calm'
  | 'gentle'
  | 'caring'
  | 'empathetic'
  | 'respectful'
  | 'encouraging'
  | 'sympathetic'
  | 'surprised'
  | 'playful'
  | 'serious'
  | 'professional'
  | 'thoughtful';

export const VOICE_TONE_OPTIONS: {
  id: VoiceTone;
  label: string;
  description: string;
}[] = [
  { id: 'auto', label: 'Auto-Expressive', description: 'Adapts naturally and respectfully to context' },
  { id: 'warm', label: 'Warm & Respectful', description: 'Polite, welcoming everyday tone' },
  { id: 'cheerful', label: 'Happy & Cheerful', description: 'Bright and warm conversational energy' },
  { id: 'excited', label: 'Excited', description: 'Genuinely enthusiastic without exaggerating' },
  { id: 'curious', label: 'Curious', description: 'Attentive and thoughtfully engaged' },
  { id: 'calm', label: 'Calm', description: 'Steady, soothing, unhurried pace' },
  { id: 'gentle', label: 'Gentle', description: 'Soft and reassuring cadence' },
  { id: 'caring', label: 'Caring', description: 'Kind and supportive tone' },
  { id: 'empathetic', label: 'Empathetic', description: 'Understanding and compassionate' },
  { id: 'sympathetic', label: 'Sympathetic', description: 'Comforting during hardship or sadness' },
  { id: 'encouraging', label: 'Encouraging', description: 'Supportive and motivating' },
  { id: 'respectful', label: 'Respectful', description: 'Dignified, courteous, and reverent' },
  { id: 'surprised', label: 'Surprised', description: 'Naturally intrigued inflection' },
  { id: 'playful', label: 'Playful', description: 'Light, natural wit and warmth' },
  { id: 'serious', label: 'Serious', description: 'Composed, clear factual tone' },
  { id: 'professional', label: 'Educational / Clear', description: 'Structured and easy to follow' },
  { id: 'thoughtful', label: 'Thoughtful', description: 'Reflective and insightful cadence' },
];

export type LanguageCode = string;

export interface LanguageOption {
  code: string;
  label: string;
  nativeLabel: string;
  scriptNote: string;
  speechLocale: string;
}

/**
 * Exact priority language order:
 * 1. Urdu (Default), 2. Punjabi, 3. Arabic, 4. English, 5. Hindi, 6. Pashto,
 * 7. Persian, 8. Turkish, 9. Korean, 10. Chinese, 11. Japanese, 12. Bengali,
 * 13. French, 14. German, 15. Spanish, 16. Russian, 17. Indonesian, 18. Portuguese,
 * followed by regional and world languages.
 */
export const SUPPORTED_LANGUAGES: LanguageOption[] = [
  { code: 'ur-PK', label: 'Urdu', nativeLabel: 'اردو', scriptNote: 'Default · Pakistani Urdu', speechLocale: 'ur-PK' },
  { code: 'pa-PK', label: 'Punjabi', nativeLabel: 'پنجابی (شاہ مکھی)', scriptNote: 'Shahmukhi script', speechLocale: 'ur-PK' },
  { code: 'ar', label: 'Arabic', nativeLabel: 'العربية', scriptNote: 'Arabic script', speechLocale: 'ar-SA' },
  { code: 'en', label: 'English', nativeLabel: 'English', scriptNote: 'Natural English', speechLocale: 'en-US' },
  { code: 'hi', label: 'Hindi', nativeLabel: 'हिन्दी', scriptNote: 'Devanagari', speechLocale: 'hi-IN' },
  { code: 'ps', label: 'Pashto', nativeLabel: 'پښتو', scriptNote: 'Pashto script', speechLocale: 'ps-AF' },
  { code: 'fa', label: 'Persian', nativeLabel: 'فارسی', scriptNote: 'Persian script', speechLocale: 'fa-IR' },
  { code: 'tr', label: 'Turkish', nativeLabel: 'Türkçe', scriptNote: 'Turkish', speechLocale: 'tr-TR' },
  { code: 'ko', label: 'Korean', nativeLabel: '한국어', scriptNote: 'Hangul', speechLocale: 'ko-KR' },
  { code: 'zh', label: 'Chinese', nativeLabel: '中文', scriptNote: 'Simplified Chinese', speechLocale: 'zh-CN' },
  { code: 'ja', label: 'Japanese', nativeLabel: '日本語', scriptNote: 'Japanese', speechLocale: 'ja-JP' },
  { code: 'bn', label: 'Bengali', nativeLabel: 'বাংলা', scriptNote: 'Bengali script', speechLocale: 'bn-BD' },
  { code: 'fr', label: 'French', nativeLabel: 'Français', scriptNote: 'French', speechLocale: 'fr-FR' },
  { code: 'de', label: 'German', nativeLabel: 'Deutsch', scriptNote: 'German', speechLocale: 'de-DE' },
  { code: 'es', label: 'Spanish', nativeLabel: 'Español', scriptNote: 'Spanish', speechLocale: 'es-ES' },
  { code: 'ru', label: 'Russian', nativeLabel: 'Русский', scriptNote: 'Cyrillic', speechLocale: 'ru-RU' },
  { code: 'id', label: 'Indonesian', nativeLabel: 'Bahasa Indonesia', scriptNote: 'Indonesian', speechLocale: 'id-ID' },
  { code: 'pt', label: 'Portuguese', nativeLabel: 'Português', scriptNote: 'Portuguese', speechLocale: 'pt-BR' },
  { code: 'ur-Latn', label: 'Roman Urdu', nativeLabel: 'Roman Urdu', scriptNote: 'Urdu in Latin script', speechLocale: 'ur-PK' },
  { code: 'sd', label: 'Sindhi', nativeLabel: 'سنڌي', scriptNote: 'Sindhi script', speechLocale: 'sd-PK' },
  { code: 'skr', label: 'Saraiki', nativeLabel: 'سرائیکی', scriptNote: 'Saraiki script', speechLocale: 'ur-PK' },
  { code: 'bal', label: 'Balochi', nativeLabel: 'بلوچی', scriptNote: 'Balochi script', speechLocale: 'ur-PK' },
  { code: 'it', label: 'Italian', nativeLabel: 'Italiano', scriptNote: 'Italian', speechLocale: 'it-IT' },
  { code: 'nl', label: 'Dutch', nativeLabel: 'Nederlands', scriptNote: 'Dutch', speechLocale: 'nl-NL' },
  { code: 'pl', label: 'Polish', nativeLabel: 'Polski', scriptNote: 'Polish', speechLocale: 'pl-PL' },
  { code: 'uk', label: 'Ukrainian', nativeLabel: 'Українська', scriptNote: 'Ukrainian', speechLocale: 'uk-UA' },
  { code: 'th', label: 'Thai', nativeLabel: 'ไทย', scriptNote: 'Thai script', speechLocale: 'th-TH' },
  { code: 'vi', label: 'Vietnamese', nativeLabel: 'Tiếng Việt', scriptNote: 'Vietnamese', speechLocale: 'vi-VN' },
  { code: 'ms', label: 'Malay', nativeLabel: 'Bahasa Melayu', scriptNote: 'Malay', speechLocale: 'ms-MY' },
  { code: 'tl', label: 'Filipino', nativeLabel: 'Filipino / Tagalog', scriptNote: 'Tagalog', speechLocale: 'fil-PH' },
  { code: 'ta', label: 'Tamil', nativeLabel: 'தமிழ்', scriptNote: 'Tamil script', speechLocale: 'ta-IN' },
  { code: 'te', label: 'Telugu', nativeLabel: 'తెలుగు', scriptNote: 'Telugu script', speechLocale: 'te-IN' },
  { code: 'mr', label: 'Marathi', nativeLabel: 'मराठी', scriptNote: 'Devanagari', speechLocale: 'mr-IN' },
  { code: 'gu', label: 'Gujarati', nativeLabel: 'ગુજરાતી', scriptNote: 'Gujarati script', speechLocale: 'gu-IN' },
  { code: 'sw', label: 'Swahili', nativeLabel: 'Kiswahili', scriptNote: 'Swahili', speechLocale: 'sw-KE' },
  { code: 'el', label: 'Greek', nativeLabel: 'Ελληνικά', scriptNote: 'Greek script', speechLocale: 'el-GR' },
  { code: 'sv', label: 'Swedish', nativeLabel: 'Svenska', scriptNote: 'Swedish', speechLocale: 'sv-SE' },
  { code: 'no', label: 'Norwegian', nativeLabel: 'Norsk', scriptNote: 'Norwegian', speechLocale: 'nb-NO' },
  { code: 'da', label: 'Danish', nativeLabel: 'Dansk', scriptNote: 'Danish', speechLocale: 'da-DK' },
  { code: 'fi', label: 'Finnish', nativeLabel: 'Suomi', scriptNote: 'Finnish', speechLocale: 'fi-FI' },
  { code: 'ro', label: 'Romanian', nativeLabel: 'Română', scriptNote: 'Romanian', speechLocale: 'ro-RO' },
  { code: 'cs', label: 'Czech', nativeLabel: 'Čeština', scriptNote: 'Czech', speechLocale: 'cs-CZ' },
  { code: 'hu', label: 'Hungarian', nativeLabel: 'Magyar', scriptNote: 'Hungarian', speechLocale: 'hu-HU' },
  { code: 'he', label: 'Hebrew', nativeLabel: 'עברית', scriptNote: 'Hebrew script', speechLocale: 'he-IL' },
  { code: 'uz', label: 'Uzbek', nativeLabel: 'Oʻzbekcha', scriptNote: 'Uzbek', speechLocale: 'uz-UZ' },
  { code: 'az', label: 'Azerbaijani', nativeLabel: 'Azərbaycan dili', scriptNote: 'Azerbaijani', speechLocale: 'az-AZ' },
];

export function getLanguageOption(code?: string): LanguageOption {
  const found = SUPPORTED_LANGUAGES.find((l) => l.code === code);
  return found ?? SUPPORTED_LANGUAGES[0];
}

export interface GroundedSource {
  title: string;
  uri: string;
  publishedAt?: string;
}

export interface UserSettings {
  name: string;
  theme: 'light' | 'dark';
  voiceName: VoiceName;
  voiceTone: VoiceTone;
  preferredLanguage: LanguageCode;
  vadSensitivity: VadSensitivity;
  vadThresholdOffset: number;
  calibratedNoiseFloor?: number;
  noiseFilteringEnabled: boolean;
  showCaptions: boolean;
}

export const DEFAULT_SETTINGS: UserSettings = {
  name: '',
  theme: 'dark',
  voiceName: 'Kore',
  voiceTone: 'auto',
  preferredLanguage: 'ur-PK',
  vadSensitivity: 'balanced',
  vadThresholdOffset: 0,
  noiseFilteringEnabled: true,
  showCaptions: true,
};
