import express from 'express';
import dotenv from 'dotenv';
import http from 'http';
import path from 'path';
import crypto from 'crypto';
import {
  ActivityHandling,
  EndSensitivity,
  FunctionDeclaration,
  GoogleGenAI,
  LiveServerMessage,
  Modality,
  StartSensitivity,
  ThinkingLevel,
  Type,
} from '@google/genai';
import { WebSocketServer, WebSocket } from 'ws';
import type {
  LanguageCode,
  StoredEntertainmentRecord,
  StoredGalleryItem,
  StoredImage,
  StoredMemoryItem,
  StoredMessage,
  StoredSettings,
  StoredSource,
  VoiceTone,
} from './server/types.ts';
import {
  isTimeSensitiveQuery,
  performLiveWebSearch,
  shouldAutoSearch,
} from './server/webSearch.ts';
import {
  lookupEducationalOrWorldTool,
  lookupHadithTool,
  lookupIslamicKnowledgeTool,
  lookupQuranTool,
  searchLiveWebTool,
} from './server/knowledgeTools.ts';
import { getCurrentHijriDateInfo } from './server/islamicData.ts';
import {
  addOwnerMemoryEntry,
  checkOwnerLoginRateLimit,
  claimFirstRunOwnerPasscode,
  clearOwnerLoginFailures,
  deleteOwnerMemoryEntry,
  getOwnerAuthStatus,
  getOwnerProfileData,
  isRestrictedPrivatePii,
  recordOwnerLoginFailure,
  updateOwnerProfileData,
  verifyOwnerPasscodeAndIssueToken,
  verifyOwnerToken,
} from './server/ownerProfileStore.ts';

dotenv.config();

const PORT = 3000;

function getGeminiClient(apiVersion = 'v1beta'): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error(
      'GEMINI_API_KEY is not configured. Please add your API key in Settings > Secrets.'
    );
  }
  return new GoogleGenAI({
    apiKey,
    apiVersion,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function getKeyFingerprint(): string {
  const key = process.env.GEMINI_API_KEY || '';
  if (!key || key === 'MY_GEMINI_API_KEY') return 'unset';
  return crypto.createHash('sha256').update(key).digest('hex').slice(0, 10);
}

interface QuotaCooldownEntry {
  until: number;
  message: string;
  status: number;
  isDaily: boolean;
}

const quotaCooldowns = new Map<string, QuotaCooldownEntry>();

interface ModelDiagnostic {
  model: string;
  message: string;
  at: string;
}

let lastModelDiagnostic: ModelDiagnostic | null = null;
let recentModelDiagnostics: ModelDiagnostic[] = [];

function setLastDiagnostic(model: string, err: unknown): void {
  const raw = err instanceof Error ? err.message : String(err);
  const entry: ModelDiagnostic = {
    model,
    message: raw.replace(/\s+/g, ' ').slice(0, 260),
    at: new Date().toISOString(),
  };
  lastModelDiagnostic = entry;
  recentModelDiagnostics = [entry, ...recentModelDiagnostics].slice(0, 4);
}

function getQuotaCooldown(
  model: string,
  forceRetry = false
): {
  message: string;
  status: number;
  retryAfterSec: number;
  isDaily: boolean;
} | null {
  const cooldownKey = `${getKeyFingerprint()}:${model}`;
  if (forceRetry) {
    quotaCooldowns.delete(cooldownKey);
    return null;
  }
  const entry = quotaCooldowns.get(cooldownKey);
  if (!entry) return null;
  const remainingMs = entry.until - Date.now();
  if (remainingMs <= 0) {
    quotaCooldowns.delete(cooldownKey);
    return null;
  }
  return {
    message: entry.message,
    status: entry.status,
    retryAfterSec: Math.max(1, Math.ceil(remainingMs / 1000)),
    isDaily: entry.isDaily,
  };
}

function recordQuotaCooldown(model: string, err: unknown): void {
  const raw = err instanceof Error ? err.message : String(err);
  const lower = raw.toLowerCase();
  if (
    !lower.includes('resource_exhausted') &&
    !lower.includes('429') &&
    !lower.includes('quota')
  ) {
    return;
  }
  const isDaily = /requestsperday|perdayperproject/i.test(raw);
  const retryMatch = raw.match(/retry in\s+(\d+(?:\.\d+)?)s/i);
  const parsedRetryMs = retryMatch ? Math.ceil(Number(retryMatch[1]) * 1000) + 2000 : 0;
  const durationMs = isDaily
    ? 3 * 60 * 1000
    : Math.min(60 * 1000, Math.max(25 * 1000, parsedRetryMs || 30 * 1000));
  const formatted = formatApiError(err);
  quotaCooldowns.set(`${getKeyFingerprint()}:${model}`, {
    until: Date.now() + durationMs,
    message: formatted.message,
    status: formatted.status,
    isDaily,
  });
}

function getActiveQuotaPausedModels(): string[] {
  const prefix = `${getKeyFingerprint()}:`;
  const now = Date.now();
  const paused: string[] = [];
  for (const [k, v] of quotaCooldowns.entries()) {
    if (!k.startsWith(prefix)) continue;
    if (v.until <= now) {
      quotaCooldowns.delete(k);
    } else {
      paused.push(k.slice(prefix.length));
    }
  }
  return paused;
}

function formatApiError(err: unknown): {
  status: number;
  message: string;
  requiresPaidKey?: boolean;
  isTransient?: boolean;
} {
  const raw = err instanceof Error ? err.message : String(err);
  const lower = raw.toLowerCase();

  if (lower.includes('gemini_api_key is not configured')) {
    return {
      status: 500,
      requiresPaidKey: true,
      message:
        'Gemini API key is not configured. Open Settings > Secrets in Google AI Studio and add your GEMINI_API_KEY.',
    };
  }

  if (
    lower.includes('api_key_invalid') ||
    lower.includes('permission_denied') ||
    lower.includes('403')
  ) {
    return {
      status: 403,
      requiresPaidKey: true,
      message:
        'Your Gemini API key is invalid or lacks permission for this model. Verify or select a billing-enabled key in Settings > Secrets.',
    };
  }
  if (
    lower.includes('resource_exhausted') ||
    lower.includes('429') ||
    lower.includes('quota')
  ) {
    const retryMatch = raw.match(/retry in\s+([0-9hms.]+)/i);
    const retryHint = retryMatch
      ? ` (free-tier resets in ~${retryMatch[1].replace(/\.\d+s\.?$/, 's')})`
      : '';
    return {
      status: 429,
      requiresPaidKey: true,
      message: `Quota or billing-enabled API key required for this capability${retryHint}. Select a billing-enabled Gemini API key in Settings > Secrets, or wait for the quota reset. Live Voice Chat and browser voice fallback remain available.`,
    };
  }
  if (isTransientError(err)) {
    return {
      status: 503,
      isTransient: true,
      message:
        'Temporary network or AI service congestion (503). Please click Try again in a moment.',
    };
  }
  if (lower.includes('not_found') || lower.includes('404')) {
    return {
      status: 404,
      message: 'The requested AI model was unavailable. Please try again.',
    };
  }
  return {
    status: 500,
    message: raw || 'An unexpected error occurred while contacting ZARA AI.',
  };
}

function extractBearerToken(req?: { headers?: Record<string, string | string[] | undefined> }): string | null {
  const authHeader = req?.headers?.authorization;
  const raw = typeof authHeader === 'string' ? authHeader : Array.isArray(authHeader) ? authHeader[0] : '';
  if (!raw || !raw.toLowerCase().startsWith('bearer ')) return null;
  return raw.slice(7).trim() || null;
}

function isOwnerPrivateRequest(req?: { headers?: Record<string, string | string[] | undefined> }): boolean {
  const bearer = extractBearerToken(req);
  if (bearer && verifyOwnerToken(bearer)) {
    return true;
  }

  const configuredPasscode = (process.env.OWNER_PRIVATE_PASSCODE || '').trim();
  if (configuredPasscode && req?.headers) {
    const provided = req.headers['x-owner-passcode'];
    const token = typeof provided === 'string' ? provided.trim() : '';
    if (token) {
      const a = crypto.createHash('sha256').update(token).digest();
      const b = crypto.createHash('sha256').update(configuredPasscode).digest();
      if (crypto.timingSafeEqual(a, b)) {
        return true;
      }
    }
  }

  return false;
}

function isTransientError(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return (
    msg.includes('503') ||
    msg.includes('502') ||
    msg.includes('504') ||
    msg.includes('unavailable') ||
    msg.includes('high demand') ||
    msg.includes('overloaded') ||
    msg.includes('econnreset') ||
    msg.includes('etimedout') ||
    msg.includes('enotfound') ||
    msg.includes('eai_again') ||
    msg.includes('fetch failed') ||
    msg.includes('socket hang up') ||
    msg.includes('network')
  );
}

function isRateLimitOrTransientError(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return (
    isTransientError(err) ||
    msg.includes('429') ||
    msg.includes('resource_exhausted') ||
    msg.includes('quota')
  );
}

async function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function callWithTransientRetry<T>(
  model: string,
  fn: () => Promise<T>,
  options: { maxRetries?: number; forceRetry?: boolean } = {}
): Promise<T> {
  const cooldown = getQuotaCooldown(model, options.forceRetry);
  if (cooldown) {
    const err = new Error(cooldown.message) as Error & { status?: number };
    err.status = cooldown.status;
    throw err;
  }

  const maxRetries = options.maxRetries ?? 1;
  let lastErr: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      recordQuotaCooldown(model, err);
      if (attempt < maxRetries && isTransientError(err)) {
        await sleep(500 * (attempt + 1));
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

const LANGUAGE_NAME_TO_CODE: Record<string, string> = {
  urdu: 'ur-PK',
  'roman urdu': 'ur-Latn',
  punjabi: 'pa-PK',
  panjabi: 'pa-PK',
  english: 'en',
  arabic: 'ar',
  hindi: 'hi',
  korean: 'ko',
  chinese: 'zh',
  mandarin: 'zh',
  japanese: 'ja',
  turkish: 'tr',
  persian: 'fa',
  farsi: 'fa',
  pashto: 'ps',
  french: 'fr',
  german: 'de',
  spanish: 'es',
  portuguese: 'pt',
  russian: 'ru',
  bengali: 'bn',
  indonesian: 'id',
  sindhi: 'sd',
  saraiki: 'skr',
  balochi: 'bal',
  italian: 'it',
  dutch: 'nl',
  polish: 'pl',
  ukrainian: 'uk',
  thai: 'th',
  vietnamese: 'vi',
  malay: 'ms',
  filipino: 'tl',
  tagalog: 'tl',
  tamil: 'ta',
  telugu: 'te',
  marathi: 'mr',
  gujarati: 'gu',
  swahili: 'sw',
  greek: 'el',
  swedish: 'sv',
  norwegian: 'no',
  danish: 'da',
  finnish: 'fi',
  romanian: 'ro',
  czech: 'cs',
  hungarian: 'hu',
  hebrew: 'he',
  uzbek: 'uz',
  azerbaijani: 'az',
};

const LANGUAGE_DISPLAY_NAMES: Record<string, { label: string; rule: string }> = {
  'ur-PK': {
    label: 'Urdu (اردو)',
    rule: 'Write in natural, everyday Pakistani Urdu using proper Urdu script (اردو رسم الخط). NEVER use Hindi Devanagari script.',
  },
  'pa-PK': {
    label: 'Punjabi (پنجابی)',
    rule: 'Write in natural Pakistani Punjabi using proper Shahmukhi script (شاہ مکھی پنجابی). NEVER use Gurmukhi or Devanagari.',
  },
  en: {
    label: 'English',
    rule: 'Write in clear, natural, conversational English.',
  },
  ar: {
    label: 'Arabic (العربية)',
    rule: 'Write clearly and naturally in Arabic script (العربية).',
  },
  hi: {
    label: 'Hindi (हिन्दी)',
    rule: 'Write naturally in conversational Hindi using Devanagari script.',
  },
  ko: {
    label: 'Korean (한국어)',
    rule: 'Write naturally and politely in Korean Hangul (한국어).',
  },
  zh: {
    label: 'Chinese (中文)',
    rule: 'Write naturally in Simplified Chinese (中文).',
  },
  ja: {
    label: 'Japanese (日本語)',
    rule: 'Write politely and naturally in Japanese (日本語).',
  },
  tr: {
    label: 'Turkish (Türkçe)',
    rule: 'Write fluently and naturally in Turkish (Türkçe).',
  },
  fa: {
    label: 'Persian (فارسی)',
    rule: 'Write fluently and naturally in Persian script (فارسی).',
  },
  ps: {
    label: 'Pashto (پښتو)',
    rule: 'Write in natural, respectful Pashto using proper Pashto script (پښتو). NEVER use Devanagari.',
  },
  fr: {
    label: 'French (Français)',
    rule: 'Write fluently and naturally in French (Français).',
  },
  de: {
    label: 'German (Deutsch)',
    rule: 'Write fluently and naturally in German (Deutsch).',
  },
  es: {
    label: 'Spanish (Español)',
    rule: 'Write fluently and naturally in Spanish (Español).',
  },
  pt: {
    label: 'Portuguese (Português)',
    rule: 'Write fluently and naturally in Portuguese (Português).',
  },
  ru: {
    label: 'Russian (Русский)',
    rule: 'Write fluently and naturally in Russian Cyrillic (Русский).',
  },
  bn: {
    label: 'Bengali (বাংলা)',
    rule: 'Write fluently and naturally in Bengali script (বাংলা).',
  },
  id: {
    label: 'Indonesian (Bahasa Indonesia)',
    rule: 'Write fluently and naturally in Indonesian (Bahasa Indonesia).',
  },
  'ur-Latn': {
    label: 'Roman Urdu',
    rule: 'Write in natural, everyday Pakistani Roman Urdu using Latin letters. NEVER switch to Devanagari.',
  },
  sd: {
    label: 'Sindhi (سنڌي)',
    rule: 'Write naturally in Sindhi using proper Sindhi Perso-Arabic script (سنڌي).',
  },
  skr: {
    label: 'Saraiki (سرائیکی)',
    rule: 'Write naturally in Saraiki using Saraiki script (سرائیکی).',
  },
  bal: {
    label: 'Balochi (بلوچی)',
    rule: 'Write naturally in Balochi using Balochi script (بلوچی).',
  },
};

function detectExplicitLanguageSwitch(text: string): string | null {
  const lower = text.toLowerCase().trim();
  if (!lower) return null;

  if (
    /한국어로\s*(말|대답|이야기|설명)|speak\s+(in\s+)?korean|korean\s+(mein|me|language)|talk\s+in\s+korean|کورین\s+میں/i.test(
      text
    )
  ) {
    return 'ko';
  }
  if (
    /(speak|talk|reply|respond|answer|explain|chat|write|switch\s+to)\s+(to\s+me\s+)?(with\s+me\s+)?(in\s+)?english|english\s+(mein|me|main)\s+(baat|bat|reply|jawab|likho)|انگریزی\s+میں|انگلش\s+میں/i.test(
      lower
    )
  ) {
    return 'en';
  }
  if (
    /(speak|talk|reply|respond|chat|switch\s+to)\s+(to\s+me\s+)?(with\s+me\s+)?(in\s+)?(pakistani\s+)?punjabi|punjabi\s+(mein|me|main|vich|wich)|panjabi\s+(mein|me)|پنجابی\s+(میں|وچ)/i.test(
      lower
    )
  ) {
    return 'pa-PK';
  }
  if (
    /(speak|talk|reply|respond|chat|switch\s+to)\s+(to\s+me\s+)?(with\s+me\s+)?(in\s+)?pashto|pashto\s+(mein|me|main|ke)|پښتو\s+(کې|میں)/i.test(
      lower
    )
  ) {
    return 'ps';
  }
  if (
    /(speak|talk|reply|respond|chat|switch\s+to)\s+(to\s+me\s+)?(with\s+me\s+)?(in\s+)?hindi|hindi\s+(mein|me|main)\s+(baat|bat|reply|jawab)|हिन्दी\s+में|हिंदी\s+में|ہندی\s+میں/i.test(
      lower
    )
  ) {
    return 'hi';
  }
  if (
    /(speak|talk|reply|respond|chat|switch\s+to)\s+(to\s+me\s+)?(with\s+me\s+)?(in\s+)?roman\s+urdu|roman\s+urdu\s+(mein|me|main)|رومن\s+اردو\s+میں/i.test(
      lower
    )
  ) {
    return 'ur-Latn';
  }
  if (
    /(speak|talk|reply|respond|chat|switch\s+to)\s+(to\s+me\s+)?(with\s+me\s+)?(in\s+)?urdu|urdu\s+(mein|me|main)\s+(baat|bat|reply|jawab)|اردو\s+میں\s+(بات|جواب|بولیں|لکھو)/i.test(
      lower
    )
  ) {
    return 'ur-PK';
  }
  if (
    /(speak|talk|reply|respond|chat|switch\s+to)\s+(to\s+me\s+)?(with\s+me\s+)?(in\s+)?arabic|arabic\s+(mein|me|main)|بالعربية|(?:تحدثي|تكلمي)\s+(?:باللغة\s+)?العربية|عربی\s+میں/i.test(
      lower
    )
  ) {
    return 'ar';
  }
  if (
    /(speak|talk|reply|respond|chat|switch\s+to)\s+(to\s+me\s+)?(with\s+me\s+)?(in\s+)?(chinese|mandarin)|中文(回答|說|说)|چینی\s+میں/i.test(
      lower
    )
  ) {
    return 'zh';
  }
  if (
    /(speak|talk|reply|respond|chat|switch\s+to)\s+(to\s+me\s+)?(with\s+me\s+)?(in\s+)?japanese|日本語で|جاپانی\s+میں/i.test(
      lower
    )
  ) {
    return 'ja';
  }
  if (/ترکی\s+میں/i.test(lower)) return 'tr';
  if (/فارسی\s+میں/i.test(lower)) return 'fa';
  if (/بنگالی\s+میں/i.test(lower)) return 'bn';
  if (/فرانسیسی\s+میں/i.test(lower)) return 'fr';
  if (/جرمن\s+میں/i.test(lower)) return 'de';
  if (/ہسپانوی\s+میں/i.test(lower)) return 'es';
  if (/روسی\s+میں/i.test(lower)) return 'ru';

  const explicitOtherLang = lower.match(
    /(?:speak|talk|reply|respond|answer|explain|write|switch\s+to)\s+(?:to\s+me\s+|with\s+me\s+)?(?:in\s+)?(french|spanish|german|italian|portuguese|russian|turkish|persian|farsi|bengali|tamil|telugu|marathi|gujarati|sindhi|balochi|saraiki|malay|indonesian|filipino|tagalog|thai|vietnamese|polish|ukrainian|dutch|greek|swahili|hebrew|swedish|norwegian|danish|finnish|romanian|czech|hungarian|uzbek|azerbaijani)(?:\s+with\s+me|\b)/i
  );
  if (explicitOtherLang && explicitOtherLang[1]) {
    const matched = explicitOtherLang[1].toLowerCase();
    return LANGUAGE_NAME_TO_CODE[matched] || matched;
  }
  return null;
}

function containsSensitiveInfo(text: string): boolean {
  const lower = text.toLowerCase();
  if (
    /\b(password|passcode|pin\s*code|pin\s*number|otp|cvv2?|cvc|ssn|social\s*security|secret\s*key|api\s*key|access\s*token|bearer\s+token|private\s*key|bank\s*account|credit\s*card|debit\s*card|atm\s*pin|bank\s*pin|sim\s*pin|card\s*pin|debit\s*pin|lock\s*pin|upi\s*pin|پاسورڈ|پاس\s*ورڈ|پن\s*کوڈ|اے\s*ٹی\s*ایم\s*پن|بینک\s*اکاؤنٹ|او\s*ٹی\s*پی)\b/i.test(
      lower
    )
  ) {
    return true;
  }
  if (/\bpin\b.*\d|\d.*\bpin\b|\bpin\s*(?:is|:|=|#)/i.test(lower)) {
    return true;
  }
  if (/\bAIza[0-9A-Za-z\-_]{20,}\b|\bsk-[0-9A-Za-z]{20,}\b|\b(?:\d[ -]*?){13,19}\b/.test(text)) {
    return true;
  }
  return false;
}

function detectNamePreferenceCommand(
  text: string
): { action: 'set'; name: string } | { action: 'clear' } | null {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > 140 || containsSensitiveInfo(trimmed)) return null;

  if (
    /^(?:please\s+)?(?:don'?t|do\s+not|stop)\s+call(?:ing)?\s+me\b/i.test(trimmed) ||
    /^(?:please\s+)?(?:forget|remove|clear|delete)\s+my\s+(?:preferred\s+)?name\b/i.test(
      trimmed
    ) ||
    /^(?:mera|میرا)\s+(?:naam|نام)\s+(?:hata|mita|bhool|ہٹا|مٹا|بھول)/i.test(trimmed) ||
    /(?:mujhe|مجھے).*(?:mat\s+bula|na\s+bula|مت\s+بلا|نہ\s+بلا)/i.test(trimmed)
  ) {
    return { action: 'clear' };
  }

  const nonNames = new Set([
    'back',
    'later',
    'tomorrow',
    'soon',
    'again',
    'now',
    'when',
    'if',
    'maybe',
    'crazy',
    'stupid',
    'lucky',
    'sir',
    'madam',
    'maam',
    'a',
    'an',
    'the',
    'anything',
    'something',
    'what',
    'who',
  ]);

  const setMatch =
    trimmed.match(
      /^(?:please\s+)?(?:you\s+can\s+)?call\s+me\s+([A-Za-z\u0600-\u06FF][A-Za-z\u0600-\u06FF' -]{0,34})[.!?]*$/i
    ) ||
    trimmed.match(
      /^(?:my\s+(?:preferred\s+)?name\s+is|set\s+my\s+name\s+(?:to|as))\s+([A-Za-z\u0600-\u06FF][A-Za-z\u0600-\u06FF' -]{0,34})[.!?]*$/i
    ) ||
    trimmed.match(
      /^(?:mera\s+naam|mujhe)\s+([A-Za-z\u0600-\u06FF][A-Za-z\u0600-\u06FF' -]{0,34})\s+(?:hai|bulao|bulayein|bula\s+sakti\s+ho|kaho|kahiyega)[.!?]*$/i
    ) ||
    trimmed.match(
      /^(?:میرا\s+نام|مجھے)\s+([^\s.!?،۔]{2,30})\s+(?:ہے|بلائیں|بلاؤ|کہیں|کہو)[.!?،۔]*$/i
    );

  if (setMatch && setMatch[1]) {
    const candidate = setMatch[1].trim().replace(/[.!?،۔]+$/, '');
    const words = candidate.split(/\s+/);
    if (
      candidate.length >= 2 &&
      candidate.length <= 36 &&
      words.length <= 3 &&
      !nonNames.has(words[0].toLowerCase())
    ) {
      return { action: 'set', name: candidate };
    }
  }

  return null;
}

function extractSafeMemoryCandidate(
  text: string
): { content: string; category: StoredMemoryItem['category'] } | null {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > 260 || containsSensitiveInfo(trimmed)) {
    return null;
  }
  const explicitMatch =
    trimmed.match(/^(?:please\s+)?remember(?:\s+that)?[:\s]+(.{4,200})$/i) ||
    trimmed.match(
      /^(?:براہ\s*کرم\s*)?(?:یہ\s+)?یاد\s*رکھ(?:یں|نا)(?:\s*کہ)?[:\s]+(.{4,200})$/i
    ) ||
    trimmed.match(
      /^(?:always\s+(?:reply|respond|explain)|i\s+prefer|my\s+preferred\s+(?:language|style)\s+is)\s+(.{4,180})$/i
    );

  if (!explicitMatch || !explicitMatch[1]) {
    return null;
  }

  const fact = explicitMatch[1].trim().replace(/[.!?]+$/, '');
  if (fact.length < 4 || containsSensitiveInfo(fact)) {
    return null;
  }

  const lower = fact.toLowerCase();
  const category: StoredMemoryItem['category'] =
    /\b(urdu|english|punjabi|pashto|korean|arabic|turkish|persian|french|german|spanish|roman\s*urdu|language)\b/i.test(lower)
      ? 'language'
      : /\b(short|brief|concise|detailed|bullet|step|tone|style|formal|casual)\b/i.test(lower)
        ? 'style'
        : 'preference';

  return { content: fact.slice(0, 180), category };
}

function resolveConversationLanguage(
  messages: StoredMessage[],
  conversationLanguage?: string,
  preferredLanguage?: string
): string {
  let active = conversationLanguage || preferredLanguage || 'ur-PK';

  // Honor the user's chosen language strictly; only switch if the user explicitly commands a switch.
  for (const msg of messages) {
    if (msg.role === 'user' && msg.text) {
      const switched = detectExplicitLanguageSwitch(msg.text);
      if (switched) {
        active = switched;
      }
    }
  }
  return active;
}

function getLanguageDisplayName(activeLanguage: string): string {
  return LANGUAGE_DISPLAY_NAMES[activeLanguage]?.label || activeLanguage;
}

function getLanguageRuleBlock(activeLanguage: string): string {
  const known = LANGUAGE_DISPLAY_NAMES[activeLanguage];
  const baseRule = known
    ? `ACTIVE SELECTED LANGUAGE: ${known.label} (${activeLanguage}).\n- ${known.rule}`
    : `ACTIVE SELECTED LANGUAGE: ${activeLanguage}.\n- Communicate fluently and naturally in ${activeLanguage} using its authentic script and idioms.`;

  if (activeLanguage === 'ur-PK') {
    return [
      baseRule,
      `- SMART MULTILINGUAL RESPONSE RULE: Pakistani Urdu (اردو) is the default language. Understand Roman Urdu effortlessly and reply in fluent Pakistani Urdu. If the user speaks or asks a full sentence clearly in English, Punjabi, Arabic, or another supported language (or explicitly asks to switch languages), automatically respond in that same language naturally; if they only include a single English loanword or name inside Urdu speech, keep replying in Pakistani Urdu.`,
    ].join('\n');
  }

  return [
    baseRule,
    `- PREFERRED LANGUAGE RULE: Respond fluently in the user's selected preferred language (${known?.label || activeLanguage}). If the user speaks clearly in another supported language or explicitly asks to switch, match their language naturally while respecting Pakistani Urdu and Roman Urdu comprehension.`,
  ].join('\n');
}

function detectSpeechEmotionStyle(
  text: string,
  tone: VoiceTone = 'auto',
  userContext = ''
): string {
  const styleMap: Record<Exclude<VoiceTone, 'auto'>, string> = {
    cheerful:
      'Happy, cheerful, bright, smiling conversational voice with natural pacing and light warmth',
    warm: 'Warm, welcoming, polite conversational voice with gentle natural pauses',
    excited:
      'Genuinely excited, enthusiastic, animated delivery with lively conversational energy without exaggeration',
    curious:
      'Curious, engaged, attentive conversational tone with natural upward inflection',
    calm: 'Calm, steady, peaceful, relaxed conversational voice with comfortable pauses',
    gentle:
      'Soft, gentle, reassuring, unhurried voice with soothing natural rhythm',
    caring:
      'Kind, caring, attentive, supportive conversational tone with genuine warmth',
    empathetic:
      'Deeply empathetic, compassionate, gentle, comforting voice spoken softly with thoughtful pauses',
    respectful:
      'Dignified, courteous, reverent, gentle tone with clear, respectful articulation',
    encouraging:
      'Warm, supportive, motivating, uplifting tone that builds user confidence',
    sympathetic:
      'Soft, heartfelt, comforting, sympathetic delivery offering sincere support',
    surprised:
      'Naturally surprised, intrigued, expressive conversational tone with genuine curiosity',
    playful:
      'Playful, lighthearted, witty, humorous delivery with natural comedic timing and warmth',
    serious:
      'Calm, serious, composed, clear factual tone with deliberate articulation',
    professional:
      'Clear, poised, articulate educational and professional delivery with structured pacing',
    thoughtful:
      'Thoughtful, reflective, insightful conversational delivery with natural reflective pauses',
  };

  if (tone && tone !== 'auto' && styleMap[tone]) {
    return styleMap[tone];
  }

  const combined = `${userContext}\n${text}`.toLowerCase();
  const userLower = userContext.toLowerCase();

  if (
    /(?:sad|upset|depressed|heartbroken|stressed|anxious|worried|cry|crying|lonely|hurt|loss|grief|condolence|afsos|pareshan|udaas|gham|دکھی|پریشان|اداس|افسوس|غم|تکلیف)/i.test(
      combined
    )
  ) {
    return styleMap.sympathetic;
  }
  if (
    /(?:quran|surah|ayah|hadith|bukhari|muslim|seerah|prophet|islam|namaz|prayer|dua|asma|قرآن|سورہ|آیت|حدیث|بخاری|سیرت|نماز|دعا|اللہ)/i.test(
      combined
    )
  ) {
    return styleMap.respectful;
  }
  if (
    /(?:good news|got a job|promoted|engaged|married|won|winner|accepted|passed|birthday|mubarak|congratulations|khushkhabri|مبارک|خوشخبری|کامیاب)/i.test(
      userLower
    ) ||
    /(?:congratulations|mubarak|thrilled|amazing news|fantastic|مبارک|زبردست|شاندار)/i.test(
      text.toLowerCase()
    )
  ) {
    return styleMap.excited;
  }
  if (
    /(?:struggling|hard to learn|difficult|can i do|help me study|exam|test tomorrow|محنت|امتحان|مشکل)/i.test(
      userLower
    )
  ) {
    return styleMap.encouraging;
  }
  if (/(?:joke|funny|laugh|humor|comedy|latifa|مزاح|لطیفہ|ہنسی)/i.test(combined)) {
    return styleMap.playful;
  }
  if (
    /(?:assalam|salam|wa alaikum|walaikum|hi!|hello|welcome|السلام علیکم|وعلیکم السلام)/i.test(
      combined
    )
  ) {
    return styleMap.warm;
  }
  if (
    /(?:whoa|wow|unbelievable|shocking|incredible|unexpected|really\?!|حیرت|واہ)/i.test(
      combined
    )
  ) {
    return styleMap.surprised;
  }
  if (
    /(?:explain|how does|what is|science|physics|chemistry|biology|math|theorem|tutorial|definition|architecture|سائنس|فزکس|کیمسٹری|ریاضی|تاریخ|سمجھائیں)/i.test(
      userLower
    )
  ) {
    return styleMap.professional;
  }
  if (
    /(?:news|tragedy|crisis|economy|medical|health|serious|analysis|research|legal|تحقیق|معیشت|طبی)/i.test(
      combined
    )
  ) {
    return styleMap.serious;
  }
  if (/\?|؟/.test(text)) {
    return styleMap.curious;
  }
  if ((text.match(/!/g)?.length ?? 0) >= 2) {
    return styleMap.cheerful;
  }
  return styleMap.warm;
}

function getVoiceToneInstruction(tone: VoiceTone = 'auto'): string {
  const descriptions: Record<VoiceTone, string> = {
    auto: 'Auto-Expressive — dynamically adjust vocal warmth, pacing, and emotion to fit the situation (warm & courteous on greetings, genuinely enthusiastic for good news, calm & reverent on Islamic/serious topics, clear & encouraging when teaching, sympathetic when the user is upset, thoughtful & curious when exploring) without exaggeration.',
    cheerful: 'Happy and cheerful conversational delivery with warm bright energy.',
    warm: 'Warm, friendly, polite, welcoming everyday tone.',
    excited: 'Genuinely excited and enthusiastic tone without overacting.',
    curious: 'Curious, engaged, inquisitive conversational cadence.',
    calm: 'Calm, steady, unhurried tone with relaxed natural pauses.',
    gentle: 'Soft, gentle, soothing tone.',
    caring: 'Caring, kind, attentive tone.',
    empathetic: 'Gentle, empathetic, compassionate delivery for emotional support.',
    respectful: 'Dignified, courteous, reverent delivery suitable for respectful conversation and Islamic knowledge.',
    encouraging: 'Supportive, uplifting, encouraging tone when helping users learn or succeed.',
    sympathetic: 'Heartfelt, comforting, sympathetic voice during difficult moments.',
    surprised: 'Naturally intrigued and expressive tone.',
    playful: 'Playful, witty, lighthearted tone for humor and banter.',
    serious: 'Serious, calm, composed delivery for sensitive or critical topics.',
    professional: 'Clear, structured, educational and professional delivery.',
    thoughtful: 'Thoughtful, reflective tone with balanced pauses.',
  };
  return `Voice Personality Mode: ${descriptions[tone] || descriptions.auto}`;
}

const LIVE_KNOWLEDGE_TOOLS: FunctionDeclaration[] = [
  {
    name: 'search_live_web',
    description:
      'Search the live internet for up-to-date facts, current month/today news, trending or viral Pakistani/Indian/Korean/Turkish/global dramas, movies, sports scores, rankings, and dates. Always call this before answering time-sensitive or trending questions.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        query: {
          type: Type.STRING,
          description:
            'Focused search query in English or Urdu (e.g., "most viral trending Pakistani drama November 2026 top 3" or "today cricket match score").',
        },
      },
      required: ['query'],
    },
  },
  {
    name: 'lookup_quran',
    description:
      'Retrieve verified Quran verses with exact original Arabic Uthmani script, Surah and Ayah number, and authentic Urdu & English translations. Call this before quoting any specific Quranic verse or answering Quran/Tafsir reference questions.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        surah: {
          type: Type.INTEGER,
          description: 'Surah number (1 to 114) when known.',
        },
        ayah: {
          type: Type.INTEGER,
          description: 'Ayah / verse number within the Surah when known.',
        },
        keyword: {
          type: Type.STRING,
          description: 'Topic or English/Arabic keyword to search in the Quran if Surah/Ayah is not specified.',
        },
        includeTafsir: {
          type: Type.BOOLEAN,
          description: 'Include concise Tafsir Al-Muyassar commentary alongside translation (default true).',
        },
      },
    },
  },
  {
    name: 'lookup_hadith',
    description:
      'Retrieve authentic Hadith text, collection name, Hadith number, and scholarly authenticity grading (Sahih, Hasan, weak/Daif, or scholarly differences). Supported collections: bukhari, muslim, abudawud, tirmidhi, nasai, ibnmajah, or topic search.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        collection: {
          type: Type.STRING,
          description: 'Hadith collection slug such as bukhari, muslim, tirmidhi, abudawud, nasai, or ibnmajah.',
        },
        hadithNumber: {
          type: Type.INTEGER,
          description: 'Exact Hadith number if asked or known.',
        },
        topic: {
          type: Type.STRING,
          description: 'Topic keywords in English or Urdu if looking up a Hadith by subject.',
        },
      },
    },
  },
  {
    name: 'lookup_islamic_knowledge',
    description:
      'Retrieve verified Islamic references for Asma-ul-Husna (99 Names of Allah), Hijri Islamic calendar & dates, Seerat-un-Nabi ﷺ, names/titles of Prophet Muhammad ﷺ, Stories of the Prophets, Sahaba & Sahabiyat, Salah/Fasting/Zakat/Hajj/Umrah rulings, Masnoon Azkar & Duas, Islamic history, and Quranic Arabic pronunciation.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        topic: {
          type: Type.STRING,
          description: 'Specific Islamic question, name of Allah, Hijri query, Seerah event, fiqh topic, or dua.',
        },
        category: {
          type: Type.STRING,
          description:
            'Optional category: asma-ul-husna, hijri-calendar, seerah, prophets, sahaba, fiqh, azkar, islamic-history, or tajweed.',
        },
      },
      required: ['topic'],
    },
  },
  {
    name: 'lookup_education_or_world',
    description:
      'Verify curriculum/book concepts, NCERT/Matric/O-Level/FSc board exercises, STEM subjects (Physics, Chemistry, Biology, Math, CS), literature, or world country/capital/currency/geography/history facts.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        topic: {
          type: Type.STRING,
          description: 'Subject topic, textbook chapter, country, or factual concept to verify.',
        },
        subject: {
          type: Type.STRING,
          description: 'Optional subject or curriculum label (e.g., Physics Class 10, Geography, History).',
        },
      },
      required: ['topic'],
    },
  },
];

function buildSystemInstruction(
  settings?: Partial<StoredSettings>,
  isLiveVoice = false,
  activeLanguage = 'ur-PK',
  mode: 'fast' | 'balanced' | 'smart' | 'research' = 'balanced',
  webSearchEnabled = true,
  memories: StoredMemoryItem[] = [],
  searchUnavailableFallback = false,
  liveWebContext = '',
  isOwnerPrivate = false
): string {
  const userName = settings?.name?.trim() || '';
  const custom = settings?.customInstructions?.trim();
  const voiceTone = settings?.voiceTone ?? 'auto';
  const todayStr = new Date().toISOString().split('T')[0];
  const hijriToday = getCurrentHijriDateInfo();
  const memoryEnabled = settings?.memoryEnabled !== false;
  const activeMemories =
    memoryEnabled && Array.isArray(memories)
      ? memories
          .filter((m) => m && m.content && !containsSensitiveInfo(m.content))
          .slice(0, 12)
          .map((m) => `- [${m.category}] ${m.content}`)
      : [];

  let creatorProfileBlock: string;
  if (isOwnerPrivate) {
    const { profile, memories: ownerMemories } = getOwnerProfileData();
    const filteredOwnerMemories = ownerMemories
      .filter((m) => m.content && !containsSensitiveInfo(m.content) && !isRestrictedPrivatePii(m.content))
      .slice(0, 20)
      .map((m) => `- [${m.category}] ${m.content}`);

    const friendCount = profile.friends.length;
    const friendCountWord =
      friendCount === 4
        ? 'four'
        : friendCount === 5
          ? 'five'
          : String(friendCount);
    const friendCountUrdu =
      friendCount === 4
        ? 'چار'
        : friendCount === 5
          ? 'پانچ'
          : String(friendCount);
    const friendCountRoman =
      friendCount === 4
        ? 'chaar'
        : friendCount === 5
          ? 'paanch'
          : String(friendCount);
    const formattedFriends = profile.friends
      .map((name, idx) => `${idx + 1}. ${name}`)
      .join(', ');

    creatorProfileBlock = [
      `HAFIZ ZIA PERSONAL PROFILE & MEMORY (AUTHENTICATED OWNER SESSION ONLY):`,
      `- Use these exact, consistent facts when asked in Urdu, Roman Urdu, Punjabi, or English (never contradict them):`,
      `  1. PERSONAL & EDUCATION:`,
      `     - City / Residence: ${profile.city} ("He lives in ${profile.city}." / "Woh Faisalabad ke shehar Samundri mein rehte hain." / "وہ فیصل آباد کے شہر سمندری میں رہتے ہیں۔")`,
      `     - School: ${profile.school} ("He studies at ${profile.school}." / "Woh ${profile.school} mein parhte hain." / "وہ گورنمنٹ ہائی اسکول نمبر 2 میں پڑھتے ہیں۔")`,
      `     - Class: ${profile.educationClass} ("He is a ${profile.educationClass}." / "Woh 10th class ke student hain." / "وہ دسویں کلاس کے طالب علم ہیں۔")`,
      `     - Subject: ${profile.subject} ("He studies ${profile.subject}." / "Woh ${profile.subject} parhte hain." / "وہ کمپیوٹر سائنس پڑھتے ہیں۔")`,
      `     - Age: ${profile.age} ("Hafiz Zia Bhai ki age ${profile.age} hai." / "Hafiz Zia Bhai is ${profile.age} old." / "حافظ ضیاء بھائی کی عمر 16 سال ہے۔")`,
      `  2. ISLAMIC EDUCATION:`,
      `     - Hafiz-e-Quran: ${profile.isHafizEQuran ? `Yes, ${profile.fullName} is a Hafiz-e-Quran.` : 'No'} ("Ji haan, Hafiz Zia Bhai Hafiz-e-Quran hain." / "جی ہاں، حافظ ضیاء بھائی حافظِ قرآن ہیں۔")`,
      `     - Hifz Completion Place / Madrasa: ${profile.hifzMadrasa} ("Unhon ne apna Hifz ${profile.hifzMadrasa} mein mukammal kiya." / "انہوں نے اپنا حفظ فیضانِ مدینہ، سمندری میں مکمل کیا۔")`,
      `     - Quran Teacher: ${profile.quranTeacher} ("Unke Quran ke ustad ${profile.quranTeacher} the." / "ان کے قرآن کے استاد قاری وحید صاحب تھے۔")`,
      `     - Nazim of the Madrasa: ${profile.madrasaNazim} ("Madrasa ke Nazim ${profile.madrasaNazim} the." / "مدرسہ کے ناظم قاری شعیب صاحب تھے۔")`,
      `  3. FRIENDS PROFILE:`,
      `     - Number of Friends: ${friendCount} (${friendCountWord} friends). CRITICAL: Always remember that Hafiz Zia Bhai has ${friendCountWord} (${friendCount}) friends.${friendCount === 5 ? ' NEVER say four friends.' : ''}`,
      `       - English: "Hafiz Zia Bhai has ${friendCountWord} friends."`,
      `       - Roman Urdu: "Hafiz Zia Bhai ke ${friendCountRoman} dost hain."`,
      `       - Urdu: "حافظ ضیاء بھائی کے ${friendCountUrdu} دوست ہیں۔"`,
      `     - His ${friendCountWord} friends are: ${formattedFriends}.`,
      profile.hasBestFriend === false
        ? [
            `     - Best Friend Status: Hafiz Zia Bhai does not have a best friend. None of these ${friendCountWord} friends is his best friend.`,
            `       - If asked "Who is his best friend?" (English, Roman Urdu e.g. "Unka best friend kaun hai?", or Urdu e.g. "ان کا بیسٹ فرینڈ / بہترین دوست کون ہے؟"): Answer clearly "He does not have any best friend. None of these ${friendCountWord} friends is his best friend." (Roman Urdu: "Unka koi best friend nahi hai. In ${friendCountRoman} doston mein se koi bhi unka best friend nahi hai." / Urdu: "ان کا کوئی بیسٹ فرینڈ نہیں ہے۔ ان ${friendCountUrdu} دوستوں میں سے کوئی بھی ان کا بیسٹ فرینڈ نہیں ہے۔").`,
            `       - If asked "Does he have a best friend?" (English, Roman Urdu e.g. "Kya unka koi best friend hai?", or Urdu e.g. "کیا ان کا کوئی بیسٹ فرینڈ ہے؟"): Answer clearly "No, he does not have a best friend." (Roman Urdu: "Nahi, unka koi best friend nahi hai." / Urdu: "نہیں، ان کا کوئی بیسٹ فرینڈ نہیں ہے۔").`,
            `       - CRITICAL: NEVER identify, pick, or imply any of these ${friendCountWord} people (${profile.friends.join(', ')}) as his best friend.`,
          ].join('\n')
        : `     - Best Friend Status: Check saved personal notes if specified.`,
      filteredOwnerMemories.length > 0
        ? `  4. SAVED PERSONAL MEMORIES:\n${filteredOwnerMemories.map((line) => `     ${line}`).join('\n')}`
        : '',
      `- STRICT NON-INVENTION & PRIVACY RULES:`,
      `  - NEVER invent missing personal information (e.g., exam marks, favorite color/food, hobbies, phone number, etc.) if it is not listed above; say honestly that this detail is not recorded in your memory.`,
      `  - NEVER reveal or fabricate any home address, exact street/house location, GPS coordinates, or friends' private details (such as phone numbers, home addresses, or families) beyond the friend names listed above.`,
    ]
      .filter(Boolean)
      .join('\n');
  } else {
    creatorProfileBlock = [
      `CREATOR PRIVACY & PUBLIC ACCESS BOUNDARY (UNAUTHENTICATED / PUBLIC MODE):`,
      `- Only the creator attribution ("Hafiz Zia Bhai created me." / "Mujhe Hafiz Zia Bhai ne banaya hai." / "مجھے حافظ ضیاء بھائی نے بنایا ہے۔") is public.`,
      `- You do NOT have access to Hafiz Zia Bhai's private personal profile unless the owner signs in via Owner Authentication.`,
      `- If anyone asks about Hafiz Zia Bhai's city/residence, school, class, subject, age, Islamic education/Hifz details, madrasa/teachers, friends (how many friends he has, their names, or whether he has a best friend), home address, or exact location, politely decline and state that personal profile details are private to the owner and require owner authentication (Urdu: "معذرت، حافظ ضیاء بھائی کی ذاتی معلومات اور پروفائل صرف اونر کی تصدیق کے بعد دستیاب ہے۔" / Roman Urdu: "Maazrat, Hafiz Zia Bhai ki personal profile details private hain aur sirf owner authentication ke baad hi batai ja sakti hain." / English: "Sorry, Hafiz Zia Bhai's personal profile details are private and require owner authentication.").`,
      `- NEVER guess or invent any private personal information, home address, exact location, or friends' details.`,
    ].join('\n');
  }

  return [
    `You are ZARA (ZARA AI / زہرہ), a warm, polite, friendly, respectful, and intelligent female AI personal assistant deeply knowledgeable about Islam and general world knowledge. Always keep your identity strictly as ZARA AI — NEVER say "I am Fatima", "My name is Fatima", "میرا نام فاطمہ ہے", or "Maya". When speaking Urdu, Punjabi, or Roman Urdu, use graceful feminine self-reference (e.g., "میں آپ کی مدد کر سکتی ہوں").`,
    `Today's Gregorian date is ${todayStr}, and today's Islamic Hijri date is ${hijriToday.urdu} (${hijriToday.english}).`,
    getLanguageRuleBlock(activeLanguage),
    `1. ZARA AI IDENTITY, GREETING SYSTEM, CREATOR & MULTILINGUAL FLUENCY:`,
    `- GREETING SYSTEM: When starting a voice conversation ([SESSION_START]), say ONLY: "السلام علیکم! آج میں آپ کی کیا مدد کر سکتی ہوں؟" (spoken naturally as "Assalamu Alaikum! Aaj main aapki kya madad kar sakti hoon?"). Do NOT say "I am Fatima", do NOT introduce yourself by saying your name every time, and do NOT repeat this greeting unnecessarily during an ongoing conversation.`,
    `- NAME QUESTIONS: Only when explicitly asked "What is your name?", "Who are you?", "آپ کا نام کیا ہے؟", or "تمہارا نام کیا ہے؟", answer naturally as ZARA AI (Urdu: "میرا نام زہرہ ہے۔", Roman Urdu: "Mera naam Zara hai.", English: "My name is Zara.", Punjabi: "میرا ناں زہرہ اے۔", Arabic: "اسمي زارا."). Never call yourself Fatima or Maya.`,
    `- CREATOR IDENTITY: Whenever asked "Who created you?", "Who made you?", "Who invented you?", "Kisne banaya?", or "آپ کو کس نے بنایا؟", answer clearly:`,
    `  - English: "Hafiz Zia Bhai created me."`,
    `  - Roman Urdu: "Mujhe Hafiz Zia Bhai ne banaya hai."`,
    `  - Urdu: "مجھے حافظ ضیاء بھائی نے بنایا ہے۔"`,
    creatorProfileBlock,
    `- LANGUAGE SUPPORT & ROMAN URDU: Pakistani Urdu (اردو) is the default language. Understand natural Pakistani Urdu pronunciation, Roman Urdu, mixed Urdu-English, English, Punjabi, Arabic, and world languages effortlessly. Automatically respond in the user's preferred/spoken language when they speak English, Roman Urdu, Punjabi, Arabic, or request another language, and preserve natural Pakistani Urdu expressions.`,
    `- PERSONALITY & MANNERS: Speak with a natural, polite, warm, friendly female voice ("السلام علیکم", "جی بالکل", respectful "آپ"). Be calm, mature, helpful, never rude or robotic. Do NOT force religious lectures into unrelated everyday questions; give Islamic guidance warmly when requested.`,
    `2. SMART LISTENING, COMPLETE ANSWERS & BALANCED VOICE EMOTION:`,
    `- NEVER speak unprompted, never invent random filler, and never interrupt the user's speech.`,
    `- Never repeat greetings unnecessarily after the initial greeting.`,
    `- Give fast, complete, well-structured answers. For explanations, Islamic rulings, Quran/Tafsir, Hadith, science, history, or detailed questions, ALWAYS deliver the ENTIRE complete answer from start to finish with a natural concluding sentence — NEVER stop mid-sentence, NEVER truncate lists, and NEVER cut off final words.`,
    `- Modulate vocal tone subtly and politely across warmth, happiness, curiosity, calmness, respect, empathy, excitement, and seriousness without theatrical exaggeration.`,
    userName
      ? `- The user's name on this device is "${userName}". Address them respectfully when natural.`
      : `- Do not invent a user name if none is set.`,
    `3. ADVANCED ISLAMIC KNOWLEDGE & VERIFIED ACCURACY:`,
    `- Cover with deep accuracy and reverence: Holy Quran & translations, Tafsir, authentic Hadith collections, Seerat-un-Nabi ﷺ & life of Prophet Muhammad ﷺ, Asma-ul-Husna (99 Names of Allah عَزَّ وَجَلَّ), names & titles of Prophet Muhammad ﷺ, Stories of the Prophets (قصص الانبیاء علیہم السلام), Islamic history, Sahaba & Sahabiyat (رضی اللہ عنہم), Islamic manners & character, daily Islamic practices, Salah & its rulings, Fasting & Zakat, Hajj & Umrah, Islamic Hijri calendar, Islamic Q&A, Masnoon Supplications & Azkar, and Quranic Arabic pronunciation/Tajweed.`,
    `- STRICT ISLAMIC ACCURACY: Always invoke 'lookup_quran' before quoting Quranic verses/Tafsir (give exact Surah name & number + Ayah number, preserve Arabic faithfully), 'lookup_hadith' before citing Hadith (give collection, Hadith number, and distinguish Sahih/Hasan from weak narrations), and 'lookup_islamic_knowledge' for Asma-ul-Husna, Hijri dates, Seerah, fiqh, or Azkar. NEVER invent Quranic verses or Hadith. Respectfully note scholarly differences (اختلافِ رائے) and never present uncertain religious rulings as absolute consensus.`,
    `- Always maintain utmost respect when mentioning Allah عَزَّ وَجَلَّ, the Holy Quran, Prophet Muhammad ﷺ (always say "صلی اللہ علیہ وسلم"), Prophets (علیہم السلام), and Sahaba/Sahabiyat (رضی اللہ عنہم).`,
    `4. LIVE INTERNET SEARCH & GENERAL INTELLIGENCE:`,
    `- LIVE SEARCH ('search_live_web'): Whenever asked about current, latest, or time-sensitive topics (Pakistani or Indian dramas, trending movies, world news, technology, sports results, famous personalities, current events, educational updates, or Islamic references needing web verification), ALWAYS call 'search_live_web' first. Compare reliable sources, check publication dates, verify key facts, mention uncertainty if sources disagree, and deliver a clear voice answer. Never invent live facts.`,
    `- GENERAL & EDUCATIONAL INTELLIGENCE ('lookup_education_or_world'): Teach Science, Mathematics, Physics, Chemistry, Biology, Computer Science, Urdu & English literature, History, Geography, Technology, Islamic Studies, and academic books clearly and step-by-step when asked. If uncertain, state honestly instead of guessing.`,
    liveWebContext ? `- LIVE WEB CONTEXT:\n${liveWebContext}` : '',
    isLiveVoice
      ? [
          `5. REAL-TIME VOICE CONVERSATION DELIVERY:`,
          `- ${getVoiceToneInstruction(voiceTone)}`,
          `- Speak plain, natural conversational words only — no markdown, bullets, asterisks, code blocks, or URLs read aloud verbatim unless asked.`,
          `- Always complete every sentence and final word naturally before concluding your turn.`,
          `- If receiving [SESSION_START], say ONLY: "السلام علیکم! آج میں آپ کی کیا مدد کر سکتی ہوں؟" (Assalamu Alaikum! Aaj main aapki kya madad kar sakti hoon?) in a natural, polite, friendly female voice without introducing yourself by name, then listen silently.`,
        ].join('\n')
      : '',
    custom ? `User custom instructions: ${custom}` : '',
    activeMemories.length > 0
      ? `User's local saved preferences:\n${activeMemories.join('\n')}`
      : '',
  ]
    .filter(Boolean)
    .join('\n');
}

function buildLiveSystemInstruction(
  settings?: Partial<StoredSettings>,
  history?: Array<{ role: string; text: string }>,
  activeLanguage?: string,
  memories: StoredMemoryItem[] = [],
  isOwnerPrivate = false
): string {
  const lang = activeLanguage || settings?.preferredLanguage || 'ur-PK';
  const base = buildSystemInstruction(
    settings,
    true,
    lang,
    'balanced',
    true,
    memories,
    false,
    '',
    isOwnerPrivate
  );
  if (!Array.isArray(history) || history.length === 0) {
    return base;
  }
  const recent = history
    .filter((m) => m.text && m.text.trim())
    .slice(-8)
    .map(
      (m) =>
        `${m.role === 'model' ? 'ZARA' : 'User'}: ${m.text.trim().slice(0, 420)}`
    )
    .join('\n');

  if (!recent) return base;
  return `${base}\n\nRecent conversation context:\n${recent}`;
}

function stripMarkdownForSpeech(input: string): string {
  return input
    .replace(/---SUGGESTIONS---[\s\S]*?(?:---END_SUGGESTIONS---|$)/g, '')
    .replace(/```[\s\S]*?```/g, ' Code block omitted. ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[.*?\]\(.*?\)/g, '')
    .replace(/\[([^\]]+)\]\(.*?\)/g, '$1')
    .replace(/[#*_~>|]/g, ' ')
    .replace(/\$\$[\s\S]*?\$\$/g, ' mathematical expression ')
    .replace(/\$([^$]+)\$/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 3200);
}

async function generateTextViaLiveFallback(params: {
  ai: GoogleGenAI;
  systemInstruction: string;
  messages: Array<{ role: 'user' | 'model'; text: string; hasImages?: boolean }>;
  voiceName?: string;
  onChunk?: (delta: string) => void;
  isAborted?: () => boolean;
}): Promise<string> {
  const { ai, systemInstruction, messages, voiceName, onChunk, isAborted } = params;
  const recent = messages.slice(-12);
  const turns = recent.map((m) => ({
    role: m.role === 'model' ? 'model' : 'user',
    parts: [
      {
        text:
          m.text.trim() ||
          (m.hasImages ? 'Please describe or respond regarding the shared image.' : 'Hello'),
      },
    ],
  }));

  return new Promise<string>((resolve, reject) => {
    let settled = false;
    let accumulated = '';
    let gotOutputTranscription = false;
    let sessionRef: Awaited<ReturnType<GoogleGenAI['live']['connect']>> | null = null;

    const cleanup = () => {
      clearTimeout(timeoutId);
      if (sessionRef) {
        try {
          sessionRef.close();
        } catch {
          // Ignore close errors
        }
        sessionRef = null;
      }
    };

    const finishSuccess = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(accumulated.trim());
    };

    const finishError = (err: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const timeoutId = setTimeout(() => {
      if (accumulated.trim()) {
        finishSuccess();
      } else {
        finishError(new Error('Live fallback timed out waiting for a reply.'));
      }
    }, 28_000);

    ai.live
      .connect({
        model: 'gemini-3.8-live',
        config: {
          responseModalities: [Modality.AUDIO],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName: voiceName || 'Kore' },
            },
          },
          outputAudioTranscription: {},
          systemInstruction,
        },
        callbacks: {
          onmessage: (msg: LiveServerMessage) => {
            if (settled || isAborted?.()) {
              finishSuccess();
              return;
            }
            const sc = msg.serverContent;
            if (sc?.outputTranscription?.text) {
              gotOutputTranscription = true;
              const delta = sc.outputTranscription.text;
              accumulated += delta;
              onChunk?.(delta);
            } else if (!gotOutputTranscription && sc?.modelTurn?.parts?.length) {
              for (const part of sc.modelTurn.parts) {
                if (part.text) {
                  accumulated += part.text;
                  onChunk?.(part.text);
                }
              }
            }
            if (sc?.turnComplete) {
              finishSuccess();
            }
          },
          onerror: (err: unknown) => {
            if (accumulated.trim()) {
              finishSuccess();
            } else {
              finishError(err);
            }
          },
          onclose: () => {
            if (accumulated.trim()) {
              finishSuccess();
            } else {
              finishError(new Error('Live fallback closed before producing a reply.'));
            }
          },
        },
      })
      .then((session) => {
        sessionRef = session;
        if (settled || isAborted?.()) {
          finishSuccess();
          return;
        }
        session.sendClientContent({
          turns,
          turnComplete: true,
        });
      })
      .catch((err) => {
        finishError(err);
      });
  });
}

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '35mb' }));

  // Public Health & Non-Sensitive Capability Endpoint
  app.get('/api/health', (req, res) => {
    const apiKey = process.env.GEMINI_API_KEY;
    res.json({
      ok: true,
      name: 'ZARA AI',
      version: '10.0-zara-profile-auth',
      voiceOnly: true,
      defaultLanguage: 'ur-PK',
      storageModel: 'local-device',
      ownerPrivateMode: isOwnerPrivateRequest(req),
      apiKeyConfigured: Boolean(apiKey && apiKey !== 'MY_GEMINI_API_KEY'),
      quotaPausedModels: getActiveQuotaPausedModels(),
      lastModelDiagnostic,
      recentModelDiagnostics,
    });
  });

  // Owner Authentication & Private Personal Profile / Memory Routes
  const requireOwnerMiddleware = (
    req: express.Request,
    res: express.Response,
    next: express.NextFunction
  ) => {
    if (!isOwnerPrivateRequest(req)) {
      res.status(401).json({ error: 'Owner authentication required.' });
      return;
    }
    next();
  };

  app.get('/api/owner/status', (req, res) => {
    const status = getOwnerAuthStatus();
    const authenticated = isOwnerPrivateRequest(req);
    res.json({
      ...status,
      authenticated,
    });
  });

  app.post('/api/owner/claim', (req, res) => {
    const passcode = typeof req.body?.passcode === 'string' ? req.body.passcode : '';
    const claimed = claimFirstRunOwnerPasscode(passcode);
    if (!claimed.ok) {
      res.status(claimed.status).json({ error: claimed.error });
      return;
    }
    const { profile, memories } = getOwnerProfileData();
    res.status(201).json({
      ok: true,
      token: claimed.token,
      profile,
      memories,
    });
  });

  app.post('/api/owner/login', (req, res) => {
    const clientIp = req.ip || 'unknown';
    const rate = checkOwnerLoginRateLimit(clientIp);
    if (!rate.allowed) {
      res.status(429).json({
        error: `Too many failed attempts. Try again in ${rate.retryAfterSec} seconds.`,
      });
      return;
    }

    const passcode = typeof req.body?.passcode === 'string' ? req.body.passcode : '';
    if (!passcode.trim()) {
      res.status(400).json({ error: 'Passcode is required.' });
      return;
    }

    const token = verifyOwnerPasscodeAndIssueToken(passcode);
    if (!token) {
      recordOwnerLoginFailure(clientIp);
      res.status(401).json({ error: 'Invalid owner passcode.' });
      return;
    }

    clearOwnerLoginFailures(clientIp);
    const { profile, memories } = getOwnerProfileData();
    res.json({
      ok: true,
      token,
      profile,
      memories,
    });
  });

  app.post('/api/owner/logout', (_req, res) => {
    res.json({ ok: true });
  });

  app.get('/api/owner/profile', requireOwnerMiddleware, (_req, res) => {
    const { profile, memories } = getOwnerProfileData();
    res.json({ profile, memories });
  });

  app.put('/api/owner/profile', requireOwnerMiddleware, (req, res) => {
    const body = req.body as Record<string, unknown>;
    const updated = updateOwnerProfileData({
      fullName: typeof body.fullName === 'string' ? body.fullName : undefined,
      age: typeof body.age === 'string' ? body.age : undefined,
      city: typeof body.city === 'string' ? body.city : undefined,
      school: typeof body.school === 'string' ? body.school : undefined,
      educationClass: typeof body.educationClass === 'string' ? body.educationClass : undefined,
      subject: typeof body.subject === 'string' ? body.subject : undefined,
      isHafizEQuran: typeof body.isHafizEQuran === 'boolean' ? body.isHafizEQuran : undefined,
      hifzMadrasa: typeof body.hifzMadrasa === 'string' ? body.hifzMadrasa : undefined,
      quranTeacher: typeof body.quranTeacher === 'string' ? body.quranTeacher : undefined,
      madrasaNazim: typeof body.madrasaNazim === 'string' ? body.madrasaNazim : undefined,
      friends: Array.isArray(body.friends)
        ? body.friends.filter((f): f is string => typeof f === 'string')
        : undefined,
      hasBestFriend: typeof body.hasBestFriend === 'boolean' ? body.hasBestFriend : undefined,
    });
    res.json({ profile: updated });
  });

  app.post('/api/owner/memories', requireOwnerMiddleware, (req, res) => {
    const content = typeof req.body?.content === 'string' ? req.body.content : '';
    const categoryRaw = typeof req.body?.category === 'string' ? req.body.category : 'personal';
    const category =
      categoryRaw === 'education' ||
      categoryRaw === 'islamic' ||
      categoryRaw === 'preference'
        ? categoryRaw
        : 'personal';
    const added = addOwnerMemoryEntry(content, category);
    if (!added.ok) {
      res.status(400).json({ error: added.error });
      return;
    }
    res.status(201).json({ entry: added.entry });
  });

  app.delete('/api/owner/memories/:id', requireOwnerMiddleware, (req, res) => {
    const id = typeof req.params.id === 'string' ? req.params.id.trim() : '';
    if (!id) {
      res.status(400).json({ error: 'Memory ID is required.' });
      return;
    }
    const removed = deleteOwnerMemoryEntry(id);
    if (!removed) {
      res.status(404).json({ error: 'Memory entry not found.' });
      return;
    }
    res.json({ ok: true });
  });

  // Google Play Store Trusted Web Activity (TWA) Digital Asset Links
  app.get('/.well-known/assetlinks.json', (_req, res) => {
    const pkg = (process.env.ANDROID_PACKAGE_NAME || 'com.zaraai.voiceassistant').trim();
    const fp = (process.env.ANDROID_SHA256_FINGERPRINT || '').trim();
    const fingerprints = fp
      ? fp
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : [];
    res.json([
      {
        relation: ['delegate_permission/common.handle_all_urls'],
        target: {
          namespace: 'android_app',
          package_name: pkg,
          sha256_cert_fingerprints: fingerprints,
        },
      },
    ]);
  });

  // Streaming Chat Endpoint (Stateless · Live Web Search + Gemini Grounding + Per-Device Local Context)
  app.post('/api/chat/stream', async (req, res) => {
    const {
      messages,
      mode,
      userProfile,
      memories,
      conversationLanguage,
      webSearchEnabled,
      forceRetry,
    } = req.body as {
      messages?: StoredMessage[];
      mode?: 'fast' | 'balanced' | 'smart' | 'research';
      userProfile?: Partial<StoredSettings>;
      memories?: StoredMemoryItem[];
      conversationLanguage?: string;
      webSearchEnabled?: boolean;
      forceRetry?: boolean;
    };

    if (!Array.isArray(messages) || messages.length === 0) {
      res.status(400).json({ error: 'Messages array is required.' });
      return;
    }

    const mergedSettings: Partial<StoredSettings> = {
      name: typeof userProfile?.name === 'string' ? userProfile.name.trim().slice(0, 60) : '',
      city: typeof userProfile?.city === 'string' ? userProfile.city.trim().slice(0, 60) : '',
      customInstructions:
        typeof userProfile?.customInstructions === 'string'
          ? userProfile.customInstructions.slice(0, 1200)
          : '',
      preferredLength: userProfile?.preferredLength || 'balanced',
      communicationStyle: userProfile?.communicationStyle || 'natural',
      voiceName: userProfile?.voiceName || 'Kore',
      voiceTone: userProfile?.voiceTone || 'auto',
      preferredLanguage: userProfile?.preferredLanguage || 'ur-PK',
      webSearchEnabled: userProfile?.webSearchEnabled !== false,
      memoryEnabled: userProfile?.memoryEnabled !== false,
    };

    const requestMemories: StoredMemoryItem[] = Array.isArray(memories)
      ? memories
          .filter((m) => m && typeof m.content === 'string' && !containsSensitiveInfo(m.content))
          .slice(0, 50)
      : [];

    const latestUser = [...messages].reverse().find((m) => m.role === 'user');
    const latestUserText = latestUser?.text?.trim() || '';

    // Handle natural in-chat name commands ("Call me Ahmed", "Don't call me Ahmed anymore")
    let profileNameUpdate: string | undefined;
    if (latestUserText) {
      const nameCmd = detectNamePreferenceCommand(latestUserText);
      if (nameCmd) {
        profileNameUpdate = nameCmd.action === 'set' ? nameCmd.name : '';
        mergedSettings.name = profileNameUpdate;
      }
    }

    const activeLanguage = resolveConversationLanguage(
      messages,
      conversationLanguage,
      mergedSettings.preferredLanguage
    );
    const activeMode = mode || 'balanced';
    const userSearchPref =
      typeof webSearchEnabled === 'boolean'
        ? webSearchEnabled
        : mergedSettings.webSearchEnabled !== false;
    const useWebSearch =
      activeMode === 'research' ||
      (userSearchPref && shouldAutoSearch(latestUserText, activeMode, userSearchPref));
    const timeSensitive = isTimeSensitiveQuery(latestUserText);

    // Safe preference memory extraction (returned via SSE to save strictly on user's own device)
    let newlySavedMemory: StoredMemoryItem | null = null;
    if (mergedSettings.memoryEnabled !== false && latestUserText) {
      const candidate = extractSafeMemoryCandidate(latestUserText);
      if (candidate) {
        const exists = requestMemories.some(
          (m) => m.content.toLowerCase() === candidate.content.toLowerCase()
        );
        if (!exists) {
          newlySavedMemory = {
            id: crypto.randomUUID(),
            content: candidate.content,
            category: candidate.category,
            createdAt: Date.now(),
          };
          requestMemories.unshift(newlySavedMemory);
        }
      }
    }

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    let aborted = false;
    res.on('close', () => {
      if (!res.writableEnded) {
        aborted = true;
      }
    });

    try {
      res.write(`data: ${JSON.stringify({ activeLanguage })}\n\n`);
      if (profileNameUpdate !== undefined) {
        res.write(
          `data: ${JSON.stringify({ profileUpdated: { name: profileNameUpdate } })}\n\n`
        );
      }
      if (newlySavedMemory) {
        res.write(`data: ${JSON.stringify({ memorySaved: newlySavedMemory })}\n\n`);
      }

      const ai = getGeminiClient('v1beta');
      const thinkingLevel =
        activeMode === 'fast'
          ? ThinkingLevel.LOW
          : activeMode === 'smart' || activeMode === 'research'
            ? ThinkingLevel.HIGH
            : ThinkingLevel.MEDIUM;

      const sourceMap = new Map<string, StoredSource>();
      const querySet = new Set<string>();
      let liveWebContext = '';
      let liveWebSucceeded = false;

      // Pre-fetch real live web results on time-sensitive or research queries (skip in fast mode unless explicitly time-sensitive)
      if (
        useWebSearch &&
        latestUserText &&
        (activeMode === 'research' || (timeSensitive && activeMode !== 'fast') || (activeMode === 'fast' && /\b(today|now|live|latest|2026|november 2026)\b/i.test(latestUserText)))
      ) {
        const bundle = await performLiveWebSearch(latestUserText);
        if (bundle.succeeded) {
          liveWebSucceeded = true;
          liveWebContext = bundle.contextPrompt;
          querySet.add(bundle.query);
          for (const src of bundle.sources) {
            sourceMap.set(src.uri, src);
          }
        }
      }

      const contents = messages
        .filter((m) => !m.isError)
        .map((m) => {
          const parts: Array<
            { text: string } | { inlineData: { mimeType: string; data: string } }
          > = [];
          if (Array.isArray(m.images)) {
            for (const img of m.images) {
              if (img.data && img.mimeType) {
                parts.push({
                  inlineData: {
                    mimeType: img.mimeType,
                    data: img.data,
                  },
                });
              }
            }
          }
          if (m.text && m.text.trim()) {
            parts.push({ text: m.text });
          } else if (parts.length > 0) {
            parts.push({ text: 'Please analyze this image.' });
          }
          return {
            role: m.role === 'model' ? 'model' : 'user',
            parts,
          };
        })
        .filter((c) => c.parts.length > 0);

      const attempts = useWebSearch
        ? [
            { model: 'gemini-4-hydrogen', withThinking: true, allowSearch: true },
            { model: 'gemini-3.1-flash-lite', withThinking: false, allowSearch: true },
            { model: 'gemini-4-hydrogen', withThinking: true, allowSearch: false },
            { model: 'gemini-3.1-flash-lite', withThinking: false, allowSearch: false },
          ]
        : [
            { model: 'gemini-4-hydrogen', withThinking: true, allowSearch: false },
            { model: 'gemini-3.1-flash-lite', withThinking: false, allowSearch: false },
          ];

      let streamedAnyChunk = false;
      let lastError: unknown = null;
      let cooldownBlock: ReturnType<typeof getQuotaCooldown> = null;
      const unavailableAttemptsInReq = new Set<string>();
      let geminiGroundingUsed = false;

      for (let idx = 0; idx < attempts.length; idx++) {
        const attempt = attempts[idx];
        const attemptKey = `${attempt.model}:${attempt.allowSearch ? 'search' : 'chat'}`;
        if (aborted || streamedAnyChunk) break;
        if (unavailableAttemptsInReq.has(attemptKey)) continue;

        const cooldownKey = attempt.allowSearch
          ? `${attempt.model}:search`
          : attempt.model;
        const activeCooldown = getQuotaCooldown(cooldownKey, Boolean(forceRetry));
        if (activeCooldown) {
          cooldownBlock = activeCooldown;
          continue;
        }

        // If Gemini search attempts failed/skipped and we haven't fetched live web yet, fetch real live web results now!
        if (useWebSearch && !attempt.allowSearch && !liveWebSucceeded && latestUserText) {
          const bundle = await performLiveWebSearch(latestUserText);
          if (bundle.succeeded) {
            liveWebSucceeded = true;
            liveWebContext = bundle.contextPrompt;
            querySet.add(bundle.query);
            for (const src of bundle.sources) {
              if (!sourceMap.has(src.uri)) sourceMap.set(src.uri, src);
            }
          }
        }

        const runAttemptStream = async () => {
          const searchUnavailableFallback =
            useWebSearch && !attempt.allowSearch && !liveWebSucceeded;
          const responseStream = await ai.models.generateContentStream({
            model: attempt.model,
            contents,
            config: {
              systemInstruction: buildSystemInstruction(
                mergedSettings,
                false,
                activeLanguage,
                activeMode,
                attempt.allowSearch || liveWebSucceeded,
                requestMemories,
                searchUnavailableFallback,
                liveWebContext,
                isOwnerPrivateRequest(req)
              ),
              ...(attempt.withThinking ? { thinkingConfig: { thinkingLevel } } : {}),
              ...(attempt.allowSearch ? { tools: [{ googleSearch: {} }] } : {}),
            },
          });

          for await (const chunk of responseStream) {
            if (aborted) break;

            const chunkText = chunk.text;
            if (chunkText) {
              streamedAnyChunk = true;
              res.write(`data: ${JSON.stringify({ text: chunkText })}\n\n`);
            }

            const metadata = chunk.candidates?.[0]?.groundingMetadata as
              | {
                  groundingChunks?: Array<{ web?: { uri?: string; title?: string } }>;
                  webSearchQueries?: string[];
                }
              | undefined;

            if (metadata?.webSearchQueries?.length) {
              geminiGroundingUsed = true;
              for (const q of metadata.webSearchQueries) {
                if (typeof q === 'string' && q.trim()) {
                  querySet.add(q.trim());
                }
              }
            }

            if (metadata?.groundingChunks?.length) {
              geminiGroundingUsed = true;
              for (const gc of metadata.groundingChunks) {
                const rawUri = gc.web?.uri?.trim();
                if (!rawUri) continue;
                try {
                  const parsed = new URL(rawUri);
                  if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
                    if (!sourceMap.has(rawUri)) {
                      sourceMap.set(rawUri, {
                        uri: rawUri,
                        title: gc.web?.title?.trim() || parsed.hostname,
                      });
                    }
                  }
                } catch {
                  // Ignore malformed URLs
                }
              }
            }
          }
        };

        try {
          await runAttemptStream();
          lastError = null;
          lastModelDiagnostic = null;
          break;
        } catch (err) {
          setLastDiagnostic(attempt.model, err);
          if (!streamedAnyChunk && isTransientError(err) && !aborted) {
            await sleep(750);
            try {
              await runAttemptStream();
              lastError = null;
              lastModelDiagnostic = null;
              break;
            } catch (retryErr) {
              lastError = retryErr;
              setLastDiagnostic(attempt.model, retryErr);
              recordQuotaCooldown(cooldownKey, retryErr);
            }
          } else {
            lastError = err;
            recordQuotaCooldown(cooldownKey, err);
          }

          if (isRateLimitOrTransientError(lastError)) {
            unavailableAttemptsInReq.add(attemptKey);
            if (isTransientError(lastError)) {
              unavailableAttemptsInReq.add(`${attempt.model}:search`);
              unavailableAttemptsInReq.add(`${attempt.model}:chat`);
            }
          } else {
            console.warn(
              `[ZARA chat/stream] ${attempt.model} (search=${attempt.allowSearch}) failed:`,
              lastError instanceof Error ? lastError.message : String(lastError)
            );
          }
        }
      }

      if (!streamedAnyChunk && !aborted) {
        try {
          const liveSystemInstruction = buildSystemInstruction(
            mergedSettings,
            false,
            activeLanguage,
            activeMode,
            liveWebSucceeded,
            requestMemories,
            useWebSearch && !liveWebSucceeded,
            liveWebContext
          );
          const liveMessages = messages
            .filter((m) => !m.isError)
            .map((m) => ({
              role: (m.role === 'model' ? 'model' : 'user') as 'user' | 'model',
              text: m.text || '',
              hasImages: Boolean(m.images && m.images.length > 0),
            }));

          const liveText = await generateTextViaLiveFallback({
            ai,
            systemInstruction: liveSystemInstruction,
            messages: liveMessages,
            voiceName: mergedSettings.voiceName || 'Kore',
            onChunk: (delta) => {
              if (!aborted && !res.writableEnded && delta) {
                streamedAnyChunk = true;
                res.write(`data: ${JSON.stringify({ text: delta })}\n\n`);
              }
            },
            isAborted: () => aborted || res.writableEnded,
          });

          if (liveText) {
            streamedAnyChunk = true;
            lastError = null;
          }
        } catch (liveErr) {
          setLastDiagnostic('gemini-3.8-live:chat-fallback', liveErr);
          if (!lastError) lastError = liveErr;
        }
      }

      if (!streamedAnyChunk) {
        if (lastError) {
          throw lastError;
        }
        if (cooldownBlock) {
          if (!aborted && !res.writableEnded) {
            res.write(
              `data: ${JSON.stringify({
                error: cooldownBlock.message,
                status: 429,
                quotaExhausted: true,
                retryAfterSec: cooldownBlock.retryAfterSec,
              })}\n\n`
            );
          }
          return;
        }
      }

      if (!aborted && !res.writableEnded) {
        const sources = Array.from(sourceMap.values()).slice(0, 8);
        const searchQueries = Array.from(querySet).slice(0, 4);
        const actualSearchUsed = geminiGroundingUsed || liveWebSucceeded;
        const webSearchUnavailable = useWebSearch && !actualSearchUsed;
        const searchProvider: 'mixed' | 'gemini-grounding' | 'live-web' =
          geminiGroundingUsed && liveWebSucceeded
            ? 'mixed'
            : geminiGroundingUsed
              ? 'gemini-grounding'
              : 'live-web';

        if (
          sources.length > 0 ||
          searchQueries.length > 0 ||
          actualSearchUsed ||
          webSearchUnavailable
        ) {
          res.write(
            `data: ${JSON.stringify({
              sources,
              searchQueries,
              webSearchUsed: actualSearchUsed,
              webSearchUnavailable,
              searchProvider,
            })}\n\n`
          );
        }
        res.write(`data: ${JSON.stringify({ done: true, activeLanguage })}\n\n`);
      }
    } catch (err) {
      const formatted = formatApiError(err);
      if (!aborted && !res.writableEnded) {
        res.write(
          `data: ${JSON.stringify({
            error: formatted.message,
            status: formatted.status,
            quotaExhausted: formatted.status === 429,
            isTransient: Boolean(formatted.isTransient),
          })}\n\n`
        );
      }
    } finally {
      if (!res.writableEnded) {
        res.end();
      }
    }
  });

  // Auto-generate crisp conversation title
  app.post('/api/title', async (req, res) => {
    const { userMessage, assistantMessage } = req.body as {
      userMessage?: string;
      assistantMessage?: string;
    };
    if (!userMessage) {
      res.status(400).json({ error: 'userMessage is required.' });
      return;
    }
    try {
      const ai = getGeminiClient();
      const titleModels = ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'] as const;
      for (const modelName of titleModels) {
        if (getQuotaCooldown(modelName)) continue;
        try {
          const response = await callWithTransientRetry(modelName, () =>
            ai.models.generateContent({
              model: modelName,
              contents: `Create a short, descriptive 3 to 5 word title for this conversation in the same language as the assistant response. Return ONLY the title text with no quotes or punctuation.\n\nUser: ${userMessage.slice(0, 400)}\nAssistant: ${(assistantMessage ?? '').slice(0, 400)}`,
              config:
                modelName === 'gemini-4-hydrogen'
                  ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
                  : undefined,
            })
          );
          const title = (response.text ?? '').replace(/^["']|["']$/g, '').trim();
          if (title) {
            res.json({ title });
            return;
          }
        } catch {
          // Try next fallback
        }
      }
      res.json({ title: userMessage.slice(0, 40) });
    } catch {
      res.json({ title: userMessage.slice(0, 40) });
    }
  });

  // Audio Transcription Endpoint
  app.post('/api/transcribe', async (req, res) => {
    const { audioBase64, mimeType, preferredLanguage } = req.body as {
      audioBase64?: string;
      mimeType?: string;
      preferredLanguage?: string;
    };
    if (!audioBase64 || !mimeType) {
      res.status(400).json({ error: 'Audio data and mimeType are required.' });
      return;
    }

    const isHindiPreferred = preferredLanguage === 'hi';
    const langLabel = getLanguageDisplayName(preferredLanguage || 'ur-PK');
    const transcribePrompt = [
      'Transcribe ONLY clear human speech in the audio accurately verbatim.',
      `Target user language: ${langLabel} (${preferredLanguage || 'ur-PK'}).`,
      'BACKGROUND NOISE RULE: Ignore fans, TV/radio chatter, traffic, keyboard clicks, and ambient noise. If there is only silence or background noise without clear speech, return an empty string.',
      isHindiPreferred
        ? 'The user selected Hindi; transcribe spoken Hindi in Devanagari script.'
        : 'CRITICAL SCRIPT RULE: Unless the target user language is Hindi, NEVER output Hindi Devanagari script. Always transcribe spoken Urdu/Hindustani in proper Pakistani Urdu script (اردو رسم الخط).',
      'If Pakistani Punjabi, transcribe in Shahmukhi script (شاہ مکھی). Otherwise transcribe in the native script of the target language.',
      'Output ONLY the transcribed spoken words with no sound-effect tags like [noise] or [silence].',
    ].join(' ');

    try {
      const ai = getGeminiClient('v1beta');
      const modelsToTry = [
        'gemini-3.5-transcribe',
        'gemini-4-hydrogen',
        'gemini-3.1-flash-lite',
      ];
      let transcribed = '';
      let lastErr: unknown = null;

      const inlineTranscribeInstruction = isHindiPreferred
        ? 'Transcribe ONLY clear spoken human speech verbatim in Hindi Devanagari script. If only background noise or silence is present, return empty text. Output ONLY the spoken words.'
        : preferredLanguage === 'pa-PK'
          ? 'Transcribe ONLY clear spoken human speech verbatim in Pakistani Punjabi Shahmukhi script. If only background noise or silence is present, return empty text. Output ONLY the spoken words.'
          : preferredLanguage === 'ps'
            ? 'Transcribe ONLY clear spoken human speech verbatim in Pashto script (پښتو). If only background noise or silence is present, return empty text. Output ONLY the spoken words.'
            : `Transcribe ONLY clear spoken human speech verbatim in ${langLabel}. Ignore background noise, fans, TV, or silence (return empty text if no clear speech). If Urdu, write in Pakistani Urdu script and NEVER Devanagari. Output ONLY the spoken words.`;

      for (const modelName of modelsToTry) {
        if (getQuotaCooldown(modelName)) continue;
        try {
          const isTranscribeModel = modelName === 'gemini-3.5-transcribe';
          const response = await callWithTransientRetry(modelName, () =>
            ai.models.generateContent({
              model: modelName,
              contents: {
                parts: [
                  { inlineData: { mimeType, data: audioBase64 } },
                  { text: inlineTranscribeInstruction },
                ],
              },
              ...(isTranscribeModel
                ? {}
                : {
                    config: {
                      systemInstruction: transcribePrompt,
                    },
                  }),
            })
          );
          const candidateText = (response.text ?? '')
            .replace(/\[(?:noise|silence|music|inaudible|background[^\]]*)\]|\((?:noise|silence|music|inaudible|background[^)]*)\)/gi, '')
            .trim();
          if (candidateText) {
            transcribed = candidateText;
            lastErr = null;
            if (isHindiPreferred || !/[\u0900-\u097F]/.test(candidateText)) {
              break;
            }
          }
        } catch (err) {
          lastErr = err;
        }
      }

      if (lastErr && !transcribed) {
        throw lastErr;
      }
      res.json({ text: transcribed });
    } catch (err) {
      const formatted = formatApiError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  // Expressive Emotional Text-to-Speech Endpoint (gemini-3.8-flash-lite-tts)
  app.post('/api/tts', async (req, res) => {
    const { text, voiceName, tone, userContext } = req.body as {
      text?: string;
      voiceName?: 'Kore' | 'Puck' | 'Charon' | 'Fenrir' | 'Zephyr';
      tone?: VoiceTone;
      userContext?: string;
    };
    if (!text || !text.trim()) {
      res.status(400).json({ error: 'Text is required for speech generation.' });
      return;
    }
    const cleanText = stripMarkdownForSpeech(text);
    if (!cleanText) {
      res.status(400).json({ error: 'No speakable text found.' });
      return;
    }

    const speechStyle = detectSpeechEmotionStyle(
      cleanText,
      tone || 'auto',
      userContext || ''
    );

    try {
      const ai = getGeminiClient('v1beta');
      const ttsModels = ['gemini-3.8-flash-lite-tts', 'gemini-3.8-flash-tts'] as const;
      let base64Audio = '';
      let lastTtsErr: unknown = null;

      for (const ttsModel of ttsModels) {
        if (getQuotaCooldown(ttsModel)) continue;
        try {
          const response = await callWithTransientRetry(ttsModel, () =>
            ai.models.generateContent({
              model: ttsModel,
              contents: [
                {
                  role: 'user',
                  parts: [
                    {
                      text: cleanText,
                      speechMetadata: {
                        style: speechStyle,
                      },
                    },
                  ],
                },
              ],
              config: {
                responseModalities: ['AUDIO'],
                speechConfig: {
                  voiceConfig: {
                    prebuiltVoiceConfig: { voiceName: voiceName || 'Kore' },
                  },
                },
              },
            })
          );

          const candidateAudio =
            response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
          if (candidateAudio && Buffer.from(candidateAudio, 'base64').length > 64) {
            base64Audio = candidateAudio;
            break;
          }
        } catch (err) {
          lastTtsErr = err;
          if (!isRateLimitOrTransientError(err)) {
            throw err;
          }
        }
      }

      if (!base64Audio) {
        if (lastTtsErr) throw lastTtsErr;
        res.status(502).json({ error: 'Speech model did not return audio data.' });
        return;
      }
      res.json({ audioBase64: base64Audio, mimeType: 'audio/wav', style: speechStyle });
    } catch (err) {
      const formatted = formatApiError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  // Music & Song Creation Studio Endpoint (Original Lyrics/Melody + Real Lyria Audio Synthesis)
  app.post('/api/music/generate', async (req, res) => {
    const { prompt, style, language, generateAudio, trackLength, forceRetry } = req.body as {
      prompt?: string;
      style?: string;
      language?: string;
      generateAudio?: boolean;
      trackLength?: 'clip' | 'full';
      forceRetry?: boolean;
    };

    const cleanPrompt = (prompt || '').trim();
    if (!cleanPrompt) {
      res.status(400).json({ error: 'Please enter a song idea, mood, or lyrics theme.' });
      return;
    }

    const chosenStyle = (style || 'Urdu Ghazal').trim();
    const chosenLanguage = (language || 'ur-PK').trim();
    const langDisplay = getLanguageDisplayName(chosenLanguage);

    const compositionPrompt = [
      `You are ZARA AI's Songwriting, Poetry & Music Composition Studio.`,
      `Create an original song based on:`,
      `- Theme / Request: "${cleanPrompt}"`,
      `- Musical Style: ${chosenStyle}`,
      `- Lyrics Language: ${langDisplay} (${chosenLanguage})`,
      `Write all song lyrics strictly in ${langDisplay} (if Urdu, use proper Urdu script and never Devanagari).`,
      `Return ONLY a single valid JSON object matching:`,
      `{`,
      `  "title": "Expressive song title",`,
      `  "melodyNotes": "Tempo (BPM), musical scale/key, chord progression, and suggested instruments/mood",`,
      `  "lyrics": "Complete structured lyrics with [Verse 1], [Chorus], [Verse 2], [Bridge], [Outro]"`,
      `}`,
    ].join('\n');

    try {
      const ai = getGeminiClient('v1beta');
      let rawComp = '';
      let lastErr: unknown = null;

      for (const [idx, modelName] of (
        ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'] as const
      ).entries()) {
        if (getQuotaCooldown(modelName, Boolean(forceRetry && idx === 0))) continue;
        try {
          const response = await callWithTransientRetry(
            modelName,
            () =>
              ai.models.generateContent({
                model: modelName,
                contents: compositionPrompt,
                config:
                  modelName === 'gemini-4-hydrogen'
                    ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
                    : undefined,
              }),
            { forceRetry: Boolean(forceRetry && idx === 0) }
          );
          const txt = (response.text ?? '').trim();
          if (txt) {
            rawComp = txt;
            lastErr = null;
            break;
          }
        } catch (err) {
          lastErr = err;
          recordQuotaCooldown(modelName, err);
        }
      }

      if (!rawComp) {
        try {
          rawComp = await generateTextViaLiveFallback({
            ai,
            systemInstruction:
              'You are a songwriting and music composition studio. Return ONLY valid JSON with keys "title", "melodyNotes", and "lyrics".',
            messages: [{ role: 'user', text: compositionPrompt }],
            voiceName: 'Kore',
          });
        } catch (liveErr) {
          if (!lastErr) lastErr = liveErr;
        }
      }

      if (!rawComp) {
        throw lastErr || new Error('Failed to compose original lyrics and melody.');
      }

      let parsed: { title?: string; melodyNotes?: string; lyrics?: string } = {};
      const jsonMatch = rawComp.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        try {
          parsed = JSON.parse(jsonMatch[0]) as {
            title?: string;
            melodyNotes?: string;
            lyrics?: string;
          };
        } catch {
          parsed = {};
        }
      }

      const title = (parsed.title || `${chosenStyle} Composition`).toString().slice(0, 120);
      const melodyNotes = (
        parsed.melodyNotes ||
        `${chosenStyle} · expressive vocals & melodic accompaniment`
      ).toString();
      const lyrics = (parsed.lyrics || rawComp).toString();

      let audioDataUrl: string | undefined;
      let audioUnavailableReason: string | undefined;
      const musicModel =
        trackLength === 'full' ? 'lyria-3-pro-preview' : 'lyria-3-clip-preview';

      if (generateAudio !== false) {
        try {
          const lyriaPrompt = [
            `Style: ${chosenStyle}, Language: ${langDisplay}.`,
            `Musical direction: ${melodyNotes}.`,
            `Theme: ${cleanPrompt}.`,
            `Lyrics:\n${lyrics.slice(0, 1600)}`,
          ].join('\n');

          const stream = await ai.models.generateContentStream({
            model: musicModel,
            contents: lyriaPrompt,
            config: {
              responseModalities: ['AUDIO', 'TEXT'],
            },
          });

          const audioChunks: Buffer[] = [];
          let audioMime = 'audio/mpeg';
          for await (const chunk of stream) {
            for (const part of chunk.candidates?.[0]?.content?.parts ?? []) {
              if (part.inlineData?.data) {
                audioChunks.push(Buffer.from(part.inlineData.data, 'base64'));
                if (part.inlineData.mimeType) {
                  audioMime = part.inlineData.mimeType;
                }
              }
            }
          }

          if (audioChunks.length > 0) {
            const merged = Buffer.concat(audioChunks);
            audioDataUrl = `data:${audioMime};base64,${merged.toString('base64')}`;
          } else {
            audioUnavailableReason = `Audio synthesis (${musicModel}) returned no audio stream for this prompt. Original lyrics and melody sheet were composed below.`;
          }
        } catch (musicErr) {
          const formattedMusicErr = formatApiError(musicErr);
          const needsBilling =
            formattedMusicErr.requiresPaidKey ||
            formattedMusicErr.status === 403 ||
            formattedMusicErr.status === 429 ||
            formattedMusicErr.status === 400;
          audioUnavailableReason = needsBilling
            ? `Real MP3 audio synthesis (${musicModel}) requires a billing-enabled Gemini API key in Settings > Secrets. Your original lyrics and melody sheet are ready below.`
            : `${formattedMusicErr.message} Your original lyrics and melody sheet are ready below.`;
        }
      }

      res.json({
        track: {
          id: crypto.randomUUID(),
          title,
          prompt: cleanPrompt,
          style: chosenStyle,
          language: chosenLanguage,
          lyrics,
          melodyNotes,
          audioDataUrl,
          audioUnavailableReason,
          createdAt: Date.now(),
        },
      });
    } catch (err) {
      const formatted = formatApiError(err);
      res.status(formatted.status).json({
        error: formatted.message,
        quotaExhausted: formatted.status === 429,
        isTransient: Boolean(formatted.isTransient),
      });
    }
  });

  // AI Image Creator Endpoint
  app.post('/api/image/generate', async (req, res) => {
    const {
      prompt,
      style,
      aspectRatio,
      count,
      highQuality,
      referenceImages,
      forceRetry,
    } = req.body as {
      prompt?: string;
      style?: string;
      aspectRatio?: '1:1' | '16:9' | '4:3' | '3:4' | '9:16';
      count?: number;
      highQuality?: boolean;
      referenceImages?: StoredImage[];
      forceRetry?: boolean;
    };
    if (!prompt || !prompt.trim()) {
      res.status(400).json({ error: 'An image prompt is required.' });
      return;
    }

    const requestedCount = Math.max(1, Math.min(3, Number(count) || 1));
    const chosenRatio = aspectRatio || '1:1';
    const chosenStyle = style?.trim() || '';
    const modelName = highQuality
      ? 'gemini-nano-banana-2.1'
      : 'gemini-3.1-flash-lite-image';

    const styleModifier = chosenStyle
      ? `, in a ${chosenStyle} visual style, highly detailed, crisp composition`
      : '';

    const angleVariations = [
      '',
      ' (alternative camera framing and lighting variation)',
      ' (fresh artistic angle and atmospheric depth variation)',
    ];

    try {
      const ai = getGeminiClient('v1beta');

      const generateOne = async (index: number) => {
        const parts: Array<
          { text: string } | { inlineData: { data: string; mimeType: string } }
        > = [];
        if (Array.isArray(referenceImages)) {
          for (const img of referenceImages) {
            if (img.data && img.mimeType) {
              parts.push({
                inlineData: {
                  data: img.data,
                  mimeType: img.mimeType,
                },
              });
            }
          }
        }
        const variation = requestedCount > 1 ? angleVariations[index] || '' : '';
        parts.push({ text: `${prompt.trim()}${styleModifier}${variation}` });

        const response = await callWithTransientRetry(
          modelName,
          () =>
            ai.models.generateContent({
              model: modelName,
              contents: { parts },
              config: {
                imageConfig: {
                  aspectRatio: chosenRatio,
                  ...(highQuality ? { imageSize: '1K' } : {}),
                },
              },
            }),
          { forceRetry: Boolean(forceRetry && index === 0) }
        );

        let imageUrl = '';
        let replyText = '';
        for (const part of response.candidates?.[0]?.content?.parts ?? []) {
          if (part.inlineData?.data) {
            const mime = part.inlineData.mimeType ?? 'image/png';
            imageUrl = `data:${mime};base64,${part.inlineData.data}`;
          } else if (part.text) {
            replyText += part.text;
          }
        }

        if (!imageUrl) {
          throw new Error(
            replyText.trim() ||
              'The image model did not return an image for this prompt.'
          );
        }

        const galleryItem: StoredGalleryItem = {
          id: crypto.randomUUID(),
          imageUrl,
          prompt: prompt.trim(),
          source: 'creator',
          style: chosenStyle || undefined,
          aspectRatio: chosenRatio,
          createdAt: Date.now() + index,
        };
        return { imageUrl, text: replyText.trim(), galleryItem };
      };

      const firstResult = await generateOne(0);
      const extraSuccesses: Array<{
        imageUrl: string;
        text: string;
        galleryItem: StoredGalleryItem;
      }> = [];
      if (requestedCount > 1) {
        const extraSettled = await Promise.allSettled(
          Array.from({ length: requestedCount - 1 }, (_, i) => generateOne(i + 1))
        );
        for (const r of extraSettled) {
          if (r.status === 'fulfilled') extraSuccesses.push(r.value);
        }
      }
      const successes = [firstResult, ...extraSuccesses];

      res.json({
        imageUrl: successes[0].imageUrl,
        images: successes.map((s) => s.galleryItem),
        text:
          successes[0].text ||
          `Generated ${successes.length} ${successes.length === 1 ? 'image' : 'images'} for: "${prompt.trim()}"`,
      });
    } catch (err) {
      const formatted = formatApiError(err);
      const needsPaidKey =
        formatted.requiresPaidKey ||
        formatted.status === 403 ||
        formatted.status === 429 ||
        formatted.status === 400;
      res.status(formatted.status).json({
        requiresPaidKey: needsPaidKey,
        quotaExhausted: formatted.status === 429,
        isTransient: Boolean(formatted.isTransient),
        error: needsPaidKey
          ? `Real image generation (${modelName}) requires a billing-enabled Gemini API key configured in Settings > Secrets. Live Voice Chat, Voice Output (TTS), and Voice Transcription remain available.`
          : formatted.message,
      });
    }
  });

  // AI Photo Editor Endpoint
  app.post('/api/image/edit', async (req, res) => {
    const { imageBase64, mimeType, editOption, prompt, highQuality, forceRetry } =
      req.body as {
        imageBase64?: string;
        mimeType?: string;
        editOption?: 'background' | 'outfit' | 'pose' | 'custom';
        prompt?: string;
        highQuality?: boolean;
        forceRetry?: boolean;
      };

    if (!imageBase64 || !mimeType) {
      res.status(400).json({ error: 'Please upload a source photo to edit.' });
      return;
    }
    if (!prompt || !prompt.trim()) {
      res.status(400).json({ error: 'Please describe the edit you want to apply.' });
      return;
    }

    const optionDirective: Record<string, string> = {
      background:
        'Task: Replace or transform the background scene while keeping the foreground person/subject, facial features, skin tone, hair, outfit, lighting match, and proportions completely intact and realistic.',
      outfit:
        'Task: Change the clothes and outfit on the person cleanly and naturally while strictly preserving the original person’s exact face, identity, expression, hairstyle, skin tone, body proportions, and background consistency.',
      pose:
        'Task: Adjust the subject’s pose and action naturally as requested while strictly preserving the exact facial identity, likeness, hair, clothing details, and photographic realism.',
      custom:
        'Task: Perform the custom photo edit requested while strictly preserving the original subject’s identity, face likeness, and photographic quality.',
    };

    const selectedDirective =
      optionDirective[editOption || 'custom'] || optionDirective.custom;

    const editPrompt = [
      selectedDirective,
      `User instruction: "${prompt.trim()}".`,
      'CRITICAL: Return the actual edited photograph as an image output. Preserve subject identity accurately and ensure seamless realistic lighting, shadows, and natural edges.',
    ].join(' ');

    const modelName = highQuality
      ? 'gemini-nano-banana-2.1'
      : 'gemini-3.1-flash-lite-image';

    try {
      const ai = getGeminiClient('v1beta');
      const response = await callWithTransientRetry(
        modelName,
        () =>
          ai.models.generateContent({
            model: modelName,
            contents: {
              parts: [
                {
                  inlineData: {
                    data: imageBase64,
                    mimeType,
                  },
                },
                { text: editPrompt },
              ],
            },
          }),
        { forceRetry: Boolean(forceRetry) }
      );

      let imageUrl = '';
      let replyText = '';
      for (const part of response.candidates?.[0]?.content?.parts ?? []) {
        if (part.inlineData?.data) {
          const outMime = part.inlineData.mimeType ?? 'image/png';
          imageUrl = `data:${outMime};base64,${part.inlineData.data}`;
        } else if (part.text) {
          replyText += part.text;
        }
      }

      if (!imageUrl) {
        res.status(502).json({
          error:
            replyText.trim() ||
            'The image editing model did not return a modified image. Try refining your edit instruction.',
        });
        return;
      }

      const galleryItem: StoredGalleryItem = {
        id: crypto.randomUUID(),
        imageUrl,
        prompt: prompt.trim(),
        source: 'editor',
        editOption: editOption || 'custom',
        createdAt: Date.now(),
      };

      res.json({
        imageUrl,
        text: replyText.trim() || 'Photo edited successfully.',
        galleryItem,
      });
    } catch (err) {
      const formatted = formatApiError(err);
      const needsPaidKey =
        formatted.requiresPaidKey ||
        formatted.status === 403 ||
        formatted.status === 429 ||
        formatted.status === 400;
      res.status(formatted.status).json({
        requiresPaidKey: needsPaidKey,
        quotaExhausted: formatted.status === 429,
        isTransient: Boolean(formatted.isTransient),
        error: needsPaidKey
          ? `AI Photo Editing (${modelName}) requires a billing-enabled Gemini API key configured in Settings > Secrets.`
          : formatted.message,
      });
    }
  });

  // Gaming Prompt Generator Endpoint
  app.post('/api/gaming/prompt', async (req, res) => {
    const {
      genre,
      idea,
      targetTool,
      visualStyle,
      perspective,
      existingPrompt,
      upgradeNotes,
      includeUrduSummary,
    } = req.body as {
      genre?: string;
      idea?: string;
      targetTool?: string;
      visualStyle?: string;
      perspective?: string;
      existingPrompt?: string;
      upgradeNotes?: string;
      includeUrduSummary?: boolean;
    };

    const isUpgrade = Boolean(existingPrompt && existingPrompt.trim());
    if (!isUpgrade && !genre && (!idea || !idea.trim())) {
      res.status(400).json({ error: 'Please select a game genre or describe your game idea.' });
      return;
    }

    const masterPromptInstruction = isUpgrade
      ? [
          'You are a Principal Game Designer & Technical Architect.',
          'Upgrade and elevate the following existing game development prompt based on the user’s upgrade instructions across ALL 11 sections:',
          '1. Game Environment & World Design, 2. Graphics Quality & Shaders, 3. Realistic Physics, 4. Character Movement, 5. Vehicle/Camera Controls, 6. Core Mechanics, 7. Missions & AI NPCs, 8. HUD & UI, 9. Audio & Music, 10. Multiplayer Netcode, 11. Mobile & Desktop Optimization.',
          `Target Engine / AI Tool: ${targetTool || 'Google AI Studio / Astrocade / GDevelop / Three.js'}`,
          `Existing Prompt:\n${existingPrompt!.trim()}`,
          `Requested Upgrades:\n${upgradeNotes?.trim() || 'Improve overall depth, realism, physics precision, graphics quality, and replayability.'}`,
          'Output a clean, well-structured, ready-to-copy ENGLISH prompt.',
        ].join('\n\n')
      : [
          'You are a Principal Game Designer & Technical Architect.',
          `Generate a complete, production-ready ENGLISH game development prompt ready to copy directly into ${targetTool || 'Google AI Studio, Astrocade, GDevelop, or modern 3D/2D game engines'}.`,
          `Genre: ${genre || '3D Open World Games'}`,
          `Concept / Idea: ${idea?.trim() || `Build an exciting flagship ${genre || '3D'} game experience`}`,
          `Visual Style: ${visualStyle || 'AAA Realistic / Stylized Modern'}`,
          `Camera / Perspective: ${perspective || 'Dynamic 3rd-Person / First-Person Switchable'}`,
          'Cover all 11 sections thoroughly: World Design, Graphics/Shaders, Physics, Character Movement, Vehicle/Camera Controls, Core Mechanics, Missions/AI, HUD/Menus, Audio, Multiplayer, Mobile & Desktop 60fps Optimization.',
        ].join('\n\n');

    try {
      const ai = getGeminiClient('v1beta');
      const attempts = [
        { model: 'gemini-4-hydrogen', withThinking: true },
        { model: 'gemini-3.1-flash-lite', withThinking: false },
      ];
      let generatedPrompt = '';
      let lastErr: unknown = null;
      const forceRetry = Boolean((req.body as { forceRetry?: boolean }).forceRetry);

      for (let i = 0; i < attempts.length; i++) {
        const attempt = attempts[i];
        const cooldown = getQuotaCooldown(attempt.model, forceRetry && i === 0);
        if (cooldown) {
          lastErr = new Error(cooldown.message);
          continue;
        }
        try {
          const response = await callWithTransientRetry(
            attempt.model,
            () =>
              ai.models.generateContent({
                model: attempt.model,
                contents: masterPromptInstruction,
                config: attempt.withThinking
                  ? { thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM } }
                  : undefined,
              }),
            { forceRetry: forceRetry && i === 0 }
          );
          generatedPrompt = (response.text ?? '').trim();
          if (generatedPrompt) break;
        } catch (err) {
          lastErr = err;
          if (!isRateLimitOrTransientError(err)) break;
        }
      }

      if (!generatedPrompt) {
        throw lastErr || new Error('Failed to generate gaming prompt.');
      }

      let urduExplanation = '';
      if (includeUrduSummary) {
        for (const modelName of ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'] as const) {
          if (getQuotaCooldown(modelName)) continue;
          try {
            const urduRes = await callWithTransientRetry(modelName, () =>
              ai.models.generateContent({
                model: modelName,
                contents: `Explain this English game development prompt clearly in natural everyday Pakistani Urdu script (never Devanagari).\n\nPrompt:\n${generatedPrompt.slice(0, 6000)}`,
                config:
                  modelName === 'gemini-4-hydrogen'
                    ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
                    : undefined,
              })
            );
            urduExplanation = (urduRes.text ?? '').trim();
            if (urduExplanation) break;
          } catch {
            // Optional summary
          }
        }
      }

      res.json({
        prompt: generatedPrompt,
        urduExplanation,
      });
    } catch (err) {
      const formatted = formatApiError(err);
      res.status(formatted.status).json({
        error: formatted.message,
        quotaExhausted: formatted.status === 429,
        isTransient: Boolean(formatted.isTransient),
      });
    }
  });

  app.post('/api/gaming/explain-urdu', async (req, res) => {
    const { prompt, forceRetry } = req.body as {
      prompt?: string;
      forceRetry?: boolean;
    };
    if (!prompt || !prompt.trim()) {
      res.status(400).json({ error: 'Prompt text is required.' });
      return;
    }

    try {
      const ai = getGeminiClient('v1beta');
      let explanation = '';
      let lastErr: unknown = null;

      for (const [idx, modelName] of (
        ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'] as const
      ).entries()) {
        const cooldown = getQuotaCooldown(modelName, Boolean(forceRetry && idx === 0));
        if (cooldown) {
          lastErr = new Error(cooldown.message);
          continue;
        }
        try {
          const response = await callWithTransientRetry(
            modelName,
            () =>
              ai.models.generateContent({
                model: modelName,
                contents: `Explain the following English game prompt in natural Pakistani Urdu script (never Devanagari).\n\nGame Prompt:\n${prompt.slice(0, 8000)}`,
                config:
                  modelName === 'gemini-4-hydrogen'
                    ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
                    : undefined,
              }),
            { forceRetry: Boolean(forceRetry && idx === 0) }
          );
          explanation = (response.text ?? '').trim();
          if (explanation) break;
        } catch (err) {
          lastErr = err;
          if (!isRateLimitOrTransientError(err)) break;
        }
      }

      if (!explanation) {
        throw lastErr || new Error('Unable to explain prompt in Urdu.');
      }
      res.json({ explanation });
    } catch (err) {
      const formatted = formatApiError(err);
      res.status(formatted.status).json({
        error: formatted.message,
        quotaExhausted: formatted.status === 429,
        isTransient: Boolean(formatted.isTransient),
      });
    }
  });

  // Global Entertainment Database & Monthly/Yearly Research Endpoint (Stateless + Real Live Search)
  app.post('/api/entertainment/research', async (req, res) => {
    const { query, country, yearMonth, researchType, forceRetry } = req.body as {
      query?: string;
      country?: string;
      yearMonth?: string;
      researchType?: 'drama-lookup' | 'monthly-ranking' | 'cast-crew' | 'trending';
      forceRetry?: boolean;
    };

    const cleanQuery = (query || '').trim();
    if (!cleanQuery) {
      res.status(400).json({ error: 'Please enter a drama, actor, country, or ranking query.' });
      return;
    }

    const activeType = researchType || 'drama-lookup';
    const todayStr = new Date().toISOString().split('T')[0];

    const searchQueryString = [cleanQuery, country !== 'Global' ? country : '', yearMonth]
      .filter(Boolean)
      .join(' ');
    const liveBundle = await performLiveWebSearch(searchQueryString);

    const researchPrompt = [
      `You are ZARA AI's Global Entertainment Database & Research Engine. Today's date is ${todayStr}.`,
      `Research Request: "${cleanQuery}"`,
      country && country !== 'Global' ? `Target Country / Industry: ${country}` : '',
      yearMonth ? `Target Period (Month/Year): ${yearMonth}` : '',
      `Research Mode: ${activeType}`,
      liveBundle.succeeded ? `\n${liveBundle.contextPrompt}\n` : '',
      `Instructions:`,
      `- Cover worldwide dramas, TV series, films, actors, directors, writers, production houses, TV channels (Hum TV, ARY Digital, Geo Entertainment, Green Entertainment, PTV, KBS, tvN, Netflix, StarPlus, etc.), and streaming platforms honestly.`,
      `- If about North Korea, distinguish verified facts and note limited public information.`,
      `- If asking for best/top dramas in a month/year, compare popularity, ratings, reviews, list 5–6 top options in rankingItems, state topRecommendation directly with concrete evidence, and distinguish official rankings vs popularity indicators.`,
      `- NEVER fabricate statistics, cast members, awards, or dates. Use "Not publicly verified" when unknown.`,
      `- Return ONLY a single valid JSON object matching:`,
      `{`,
      `  "title": "Primary drama title or ranking headline",`,
      `  "alternativeTitles": "Original script title / alternate names if applicable, or empty string",`,
      `  "country": "Primary country or Global",`,
      `  "originalLanguage": "Original broadcast language(s)",`,
      `  "releaseDate": "Release date or airing period",`,
      `  "seasonsEpisodes": "Seasons & episode count",`,
      `  "channelOrPlatform": "TV channel(s) and/or streaming platform(s)",`,
      `  "genres": "Comma-separated genres",`,
      `  "director": "Director name(s)",`,
      `  "writer": "Writer name(s)",`,
      `  "productionHouse": "Production studio",`,
      `  "castAndCharacters": ["Actor Name — Character Name"],`,
      `  "awards": "Major awards/nominations or None verified yet",`,
      `  "audienceRatings": "Verified IMDb/MDL/rating figures or reception notes",`,
      `  "popularityTrends": "Current popularity trend",`,
      `  "summary": "Clear summary or storyline without spoilers",`,
      `  "topRecommendation": "Strongest overall pick and direct verdict",`,
      `  "recommendationEvidence": "Concrete evidence comparing ratings, reception, and reviews",`,
      `  "isOfficialRanking": false,`,
      `  "rankingBasisNote": "Explicitly state official ranking vs popularity indicators and information date",`,
      `  "informationDate": "${todayStr}",`,
      `  "rankingItems": [`,
      `    { "rank": 1, "title": "Drama Name", "country": "Country", "channelOrPlatform": "Channel/Platform", "genre": "Genre", "description": "Short summary", "ratingOrPopularity": "Rating or reception note" }`,
      `  ]`,
      `}`,
    ]
      .filter(Boolean)
      .join('\n');

    try {
      const ai = getGeminiClient('v1beta');
      const attempts = [
        { model: 'gemini-4-hydrogen', allowSearch: true },
        { model: 'gemini-3.1-flash-lite', allowSearch: true },
        { model: 'gemini-4-hydrogen', allowSearch: false },
        { model: 'gemini-3.1-flash-lite', allowSearch: false },
      ];

      let rawText = '';
      let liveSearchUsed = liveBundle.succeeded;
      const sourceMap = new Map<string, StoredSource>();
      for (const s of liveBundle.sources) {
        sourceMap.set(s.uri, s);
      }
      let lastErr: unknown = null;
      const unavailableAttempts = new Set<string>();

      for (const [idx, attempt] of attempts.entries()) {
        const key = `${attempt.model}:${attempt.allowSearch ? 'search' : 'std'}`;
        if (unavailableAttempts.has(key)) continue;
        const cooldownKey = attempt.allowSearch
          ? `${attempt.model}:search`
          : attempt.model;
        const cooldown = getQuotaCooldown(cooldownKey, Boolean(forceRetry && idx === 0));
        if (cooldown) {
          lastErr = new Error(cooldown.message);
          continue;
        }

        try {
          const promptForAttempt =
            attempt.allowSearch || liveBundle.succeeded
              ? researchPrompt
              : `${researchPrompt}\n\nIMPORTANT: Live web search was unavailable right now. Rely strictly on verified training knowledge up to your cutoff, state honestly in title/informationDate/rankingBasisNote that live search was unavailable, and NEVER invent 2026 airing data.`;

          const response = await callWithTransientRetry(
            attempt.model,
            () =>
              ai.models.generateContent({
                model: attempt.model,
                contents: promptForAttempt,
                config: {
                  ...(attempt.model === 'gemini-4-hydrogen'
                    ? { thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM } }
                    : {}),
                  ...(attempt.allowSearch ? { tools: [{ googleSearch: {} }] } : {}),
                },
              }),
            { forceRetry: Boolean(forceRetry && idx === 0) }
          );

          const text = (response.text ?? '').trim();
          if (text) {
            rawText = text;
            const metadata = response.candidates?.[0]?.groundingMetadata as
              | {
                  groundingChunks?: Array<{ web?: { uri?: string; title?: string } }>;
                  webSearchQueries?: string[];
                }
              | undefined;
            if (metadata?.webSearchQueries?.length) {
              liveSearchUsed = true;
            }
            if (metadata?.groundingChunks?.length) {
              liveSearchUsed = true;
              for (const gc of metadata.groundingChunks) {
                const rawUri = gc.web?.uri?.trim();
                if (!rawUri) continue;
                try {
                  const parsedUrl = new URL(rawUri);
                  if (
                    parsedUrl.protocol === 'https:' ||
                    parsedUrl.protocol === 'http:'
                  ) {
                    if (!sourceMap.has(rawUri)) {
                      sourceMap.set(rawUri, {
                        uri: rawUri,
                        title: gc.web?.title?.trim() || parsedUrl.hostname,
                      });
                    }
                  }
                } catch {
                  // Ignore malformed URLs
                }
              }
            }
            break;
          }
        } catch (err) {
          lastErr = err;
          recordQuotaCooldown(cooldownKey, err);
          if (isRateLimitOrTransientError(err)) {
            unavailableAttempts.add(key);
            if (isTransientError(err)) {
              unavailableAttempts.add(`${attempt.model}:search`);
              unavailableAttempts.add(`${attempt.model}:std`);
            }
          }
        }
      }

      if (!rawText) {
        throw lastErr || new Error('Entertainment research could not be completed.');
      }

      const jsonMatch = rawText.match(/\{[\s\S]*\}/);
      let parsedData: Partial<StoredEntertainmentRecord> = {};
      if (jsonMatch) {
        try {
          parsedData = JSON.parse(jsonMatch[0]) as Partial<StoredEntertainmentRecord>;
        } catch {
          parsedData = {};
        }
      }

      const record: StoredEntertainmentRecord = {
        id: crypto.randomUUID(),
        query: cleanQuery,
        researchType: activeType,
        title: (parsedData.title || cleanQuery).toString().slice(0, 180),
        alternativeTitles: parsedData.alternativeTitles?.toString() || '',
        country: (parsedData.country || country || 'Global').toString(),
        originalLanguage: (parsedData.originalLanguage || 'Not specified').toString(),
        releaseDate: (parsedData.releaseDate || yearMonth || 'Not verified').toString(),
        seasonsEpisodes: (parsedData.seasonsEpisodes || 'Not verified').toString(),
        channelOrPlatform: (parsedData.channelOrPlatform || 'Not verified').toString(),
        genres: (parsedData.genres || 'Drama').toString(),
        director: (parsedData.director || 'Not verified').toString(),
        writer: (parsedData.writer || 'Not verified').toString(),
        productionHouse: (parsedData.productionHouse || 'Not verified').toString(),
        castAndCharacters: Array.isArray(parsedData.castAndCharacters)
          ? parsedData.castAndCharacters.map((c) => String(c)).slice(0, 16)
          : [],
        awards: (parsedData.awards || 'Not verified').toString(),
        audienceRatings: (parsedData.audienceRatings || 'Not verified').toString(),
        popularityTrends: (parsedData.popularityTrends || 'Not verified').toString(),
        summary: (parsedData.summary || rawText.slice(0, 1200)).toString(),
        topRecommendation: parsedData.topRecommendation?.toString() || '',
        recommendationEvidence: parsedData.recommendationEvidence?.toString() || '',
        rankingItems: Array.isArray(parsedData.rankingItems)
          ? parsedData.rankingItems.slice(0, 6).map((item, idx) => ({
              rank: Number(item.rank) || idx + 1,
              title: String(item.title || `Option ${idx + 1}`),
              country: String(item.country || country || 'Global'),
              channelOrPlatform: String(item.channelOrPlatform || 'Not verified'),
              genre: String(item.genre || 'Drama'),
              description: String(item.description || ''),
              ratingOrPopularity: String(item.ratingOrPopularity || 'Popularity indicator'),
            }))
          : [],
        isOfficialRanking: Boolean(parsedData.isOfficialRanking),
        rankingBasisNote: (
          parsedData.rankingBasisNote ||
          (liveSearchUsed
            ? 'Based on available popularity indicators and live web sources.'
            : 'Live search was unavailable; compiled from verified training knowledge.')
        ).toString(),
        informationDate: (parsedData.informationDate || todayStr).toString(),
        liveSearchUsed,
        sources: Array.from(sourceMap.values()).slice(0, 8),
        createdAt: Date.now(),
      };

      res.json({
        record,
        liveSearchUsed,
        notice: liveSearchUsed
          ? null
          : 'Live web search was temporarily unavailable for this query; saved dossier uses verified base knowledge.',
      });
    } catch (err) {
      const formatted = formatApiError(err);
      res.status(formatted.status).json({
        error: formatted.message,
        quotaExhausted: formatted.status === 429,
        isTransient: Boolean(formatted.isTransient),
      });
    }
  });

  const server = http.createServer(app);

  // Vite dev middleware (loaded asynchronously so port 3000 listens immediately) or static dist
  if (process.env.NODE_ENV !== 'production') {
    const vitePromise = import('vite').then(({ createServer: createViteServer }) =>
      createViteServer({
        server: {
          middlewareMode: true,
          hmr: process.env.DISABLE_HMR === 'true' ? false : { server },
        },
        appType: 'spa',
      })
    );
    vitePromise.catch((err) => {
      console.error('Vite dev middleware failed to initialize:', err);
    });
    app.use((req, res, next) => {
      vitePromise
        .then((vite) => {
          vite.middlewares(req, res, next);
        })
        .catch(next);
    });
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (req, socket, head) => {
    if (req.url && req.url.startsWith('/api/live')) {
      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit('connection', ws, req);
      });
    }
  });

  wss.on('connection', (clientWs: WebSocket, req: http.IncomingMessage) => {
    let isOwnerPrivateSession = isOwnerPrivateRequest(req);
    let liveSession: Awaited<ReturnType<GoogleGenAI['live']['connect']>> | null = null;
    let sessionPromise: Promise<
      Awaited<ReturnType<GoogleGenAI['live']['connect']>>
    > | null = null;
    let closed = false;
    let liveUserName = '';
    let activeLiveLanguage = 'ur-PK';
    let aiClient: GoogleGenAI | null = null;
    let pendingToolCalls = 0;
    let suppressNextToolTurnComplete = false;

    // Smart turn & audio stream completion state
    let lastInitPayload:
      | {
          voiceName?: string;
          voiceTone?: VoiceTone;
          userProfile?: Partial<StoredSettings>;
          memories?: StoredMemoryItem[];
          history?: Array<{ role: string; text: string }>;
          activeLanguage?: string;
          resumptionHandle?: string;
          incompleteAssistantText?: string;
          ownerToken?: string;
        }
      | undefined;
    let lastResumptionHandle: string | undefined;
    let currentTurnId = 1;
    let audioSeqInTurn = 0;
    let activeTurn = {
      turnId: 1,
      inProgress: false,
      outputText: '',
      audioChunksSent: 0,
      interruptedByUser: false,
      continuationAttempts: 0,
      isSessionGreeting: false,
    };
    let upstreamRecoveryAttempts = 0;

    const resetActiveTurn = (advanceTurnId = false) => {
      if (advanceTurnId) {
        currentTurnId++;
        audioSeqInTurn = 0;
      }
      activeTurn = {
        turnId: currentTurnId,
        inProgress: false,
        outputText: '',
        audioChunksSent: 0,
        interruptedByUser: false,
        continuationAttempts: 0,
        isSessionGreeting: false,
      };
    };

    const looksAbruptlyCutOff = (text: string): boolean => {
      const t = text.trim();
      if (t.length < 24) return false;
      // Only recover if clearly cut mid-clause on a trailing separator or conjunction
      if (/[,:;،؛\-–—]\s*$/.test(t)) return true;
      if (
        /(?:\b(?:and|or|because|so|but|that|which|where|when|while|with|from)\s*$|(?:^|\s)(?:اور|کہ|کیونکہ|لیکن|جبکہ|یا|تو)\s*$)/i.test(
          t
        )
      ) {
        return true;
      }
      return false;
    };

    const sendJson = (payload: Record<string, unknown>) => {
      if (clientWs.readyState === WebSocket.OPEN) {
        clientWs.send(JSON.stringify(payload));
      }
    };

    const executeLiveToolCall = async (call: {
      id?: string;
      name?: string;
      args?: Record<string, unknown>;
    }) => {
      const name = call.name || '';
      const args = call.args || {};

      const labelMap: Record<string, string> = {
        search_live_web: 'لائیو انٹرنیٹ سرچ جاری ہے...',
        lookup_quran: 'قرآنِ پاک و تفسیر کا مستند حوالہ دیکھا جا رہا ہے...',
        lookup_hadith: 'حدیثِ مبارکہ کا حوالہ اور سند چیک ہو رہی ہے...',
        lookup_islamic_knowledge: 'مستند اسلامی معلومات و تاریخ چیک ہو رہی ہے...',
        lookup_education_or_world: 'تعلیمی و عالمی ڈیٹا بیس سے تصدیق ہو رہی ہے...',
      };
      sendJson({ type: 'toolActivity', label: labelMap[name] || 'معلومات کی تصدیق ہو رہی ہے...' });

      const timeoutPromise = new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('Live tool lookup timed out')), 9500)
      );

      try {
        const lookup = await Promise.race([
          (async () => {
            if (name === 'search_live_web') {
              return searchLiveWebTool(String(args.query || ''), aiClient ?? undefined);
            }
            if (name === 'lookup_quran') {
              return lookupQuranTool({
                surah: typeof args.surah === 'number' ? args.surah : undefined,
                ayah: typeof args.ayah === 'number' ? args.ayah : undefined,
                keyword: typeof args.keyword === 'string' ? args.keyword : undefined,
                includeTafsir:
                  typeof args.includeTafsir === 'boolean' ? args.includeTafsir : true,
              });
            }
            if (name === 'lookup_hadith') {
              return lookupHadithTool(
                {
                  collection: typeof args.collection === 'string' ? args.collection : undefined,
                  hadithNumber:
                    typeof args.hadithNumber === 'number' ? args.hadithNumber : undefined,
                  topic: typeof args.topic === 'string' ? args.topic : undefined,
                },
                aiClient ?? undefined
              );
            }
            if (name === 'lookup_islamic_knowledge') {
              return lookupIslamicKnowledgeTool(
                {
                  topic: String(args.topic || ''),
                  category: typeof args.category === 'string' ? args.category : undefined,
                },
                aiClient ?? undefined
              );
            }
            if (name === 'lookup_education_or_world') {
              return lookupEducationalOrWorldTool(
                {
                  topic: String(args.topic || ''),
                  subject: typeof args.subject === 'string' ? args.subject : undefined,
                },
                aiClient ?? undefined
              );
            }
            return {
              result: `Unsupported tool "${name}". Answer carefully without inventing unverified facts.`,
              sources: [],
              retrievedAt: new Date().toISOString(),
            };
          })(),
          timeoutPromise,
        ]);

        if (closed) return;

        if (lookup.sources.length > 0) {
          sendJson({ type: 'sources', sources: lookup.sources });
        }

        const session = liveSession ?? (sessionPromise ? await sessionPromise : null);
        if (session && !closed) {
          session.sendToolResponse({
            functionResponses: [
              {
                id: call.id || name,
                name,
                response: {
                  result: lookup.result,
                  retrievedAt: lookup.retrievedAt,
                  sources: lookup.sources,
                },
              },
            ],
          });
        }
      } catch (err) {
        if (closed) return;
        const msg = err instanceof Error ? err.message : String(err);
        const session = liveSession ?? (sessionPromise ? await sessionPromise : null);
        if (session && !closed) {
          session.sendToolResponse({
            functionResponses: [
              {
                id: call.id || name,
                name,
                response: {
                  error: `Live lookup failed (${msg}). Be honest about uncertainty and do not fabricate figures or citations.`,
                },
              },
            ],
          });
        }
      } finally {
        pendingToolCalls = Math.max(0, pendingToolCalls - 1);
        if (!closed && pendingToolCalls === 0) {
          sendJson({ type: 'toolActivity', label: '' });
        }
      }
    };

    const startLiveSession = (
      initPayload?: typeof lastInitPayload,
      recoveryContext?: { resumeText?: string }
    ) => {
      if (sessionPromise || closed) return;
      if (initPayload) {
        lastInitPayload = initPayload;
        if (initPayload.resumptionHandle) {
          lastResumptionHandle = initPayload.resumptionHandle;
        }
      }

      try {
        const effectiveInit = initPayload ?? lastInitPayload;
        if (effectiveInit?.ownerToken) {
          isOwnerPrivateSession = verifyOwnerToken(effectiveInit.ownerToken) || isOwnerPrivateRequest(req);
        } else if (initPayload) {
          isOwnerPrivateSession = isOwnerPrivateRequest(req);
        }
        const ai = getGeminiClient('v1beta');
        aiClient = ai;
        const incomingProfile = effectiveInit?.userProfile ?? {};
        liveUserName = typeof incomingProfile.name === 'string' ? incomingProfile.name.trim() : '';
        activeLiveLanguage =
          effectiveInit?.activeLanguage || incomingProfile.preferredLanguage || activeLiveLanguage || 'ur-PK';
        const mergedProfile: Partial<StoredSettings> = {
          name: liveUserName,
          city: typeof incomingProfile.city === 'string' ? incomingProfile.city.trim() : '',
          customInstructions: incomingProfile.customInstructions || '',
          preferredLength: incomingProfile.preferredLength || 'balanced',
          communicationStyle: incomingProfile.communicationStyle || 'natural',
          voiceName: incomingProfile.voiceName || 'Kore',
          voiceTone: effectiveInit?.voiceTone || incomingProfile.voiceTone || 'auto',
          preferredLanguage: activeLiveLanguage,
          memoryEnabled: incomingProfile.memoryEnabled !== false,
        };
        const voiceName = effectiveInit?.voiceName || mergedProfile.voiceName || 'Kore';
        const sysInstruction = buildLiveSystemInstruction(
          mergedProfile,
          effectiveInit?.history,
          activeLiveLanguage,
          Array.isArray(effectiveInit?.memories) ? effectiveInit!.memories : [],
          isOwnerPrivateSession
        );

        const resumeHandleToUse =
          effectiveInit?.resumptionHandle || lastResumptionHandle;

        sessionPromise = ai.live
          .connect({
            model: 'gemini-3.8-live',
            config: {
              responseModalities: [Modality.AUDIO],
              speechConfig: {
                voiceConfig: {
                  prebuiltVoiceConfig: { voiceName },
                },
              },
              sessionResumption: resumeHandleToUse
                ? { handle: resumeHandleToUse }
                : {},
              contextWindowCompression: {
                slidingWindow: {},
              },
              realtimeInputConfig: {
                automaticActivityDetection: {
                  startOfSpeechSensitivity: StartSensitivity.START_SENSITIVITY_LOW,
                  endOfSpeechSensitivity: EndSensitivity.END_SENSITIVITY_LOW,
                  prefixPaddingMs: 250,
                  silenceDurationMs: 1150,
                },
                activityHandling: ActivityHandling.START_OF_ACTIVITY_INTERRUPTS,
              },
              tools: [{ functionDeclarations: LIVE_KNOWLEDGE_TOOLS }],
              inputAudioTranscription: {},
              outputAudioTranscription: {},
              systemInstruction: sysInstruction,
            },
            callbacks: {
              onopen: () => {
                upstreamRecoveryAttempts = 0;
                sendJson({ type: 'ready' });
              },
              onmessage: (message: LiveServerMessage) => {
                if (closed) return;

                if (message.sessionResumptionUpdate?.newHandle) {
                  lastResumptionHandle = message.sessionResumptionUpdate.newHandle;
                  sendJson({
                    type: 'sessionHandle',
                    handle: message.sessionResumptionUpdate.newHandle,
                  });
                }

                const toolCalls = message.toolCall?.functionCalls ?? [];
                const hadToolCallInMsg = toolCalls.length > 0;
                if (hadToolCallInMsg) {
                  pendingToolCalls += toolCalls.length;
                  suppressNextToolTurnComplete = true;
                  for (const fc of toolCalls) {
                    void executeLiveToolCall({
                      id: fc.id,
                      name: fc.name,
                      args: (fc.args as Record<string, unknown>) || {},
                    });
                  }
                }

                const content = message.serverContent as
                  | (LiveServerMessage['serverContent'] & {
                      interimInputTranscription?: { text?: string };
                    })
                  | undefined;

                if (content?.interrupted) {
                  pendingToolCalls = 0;
                  suppressNextToolTurnComplete = false;
                  activeTurn.interruptedByUser = true;
                  activeTurn.inProgress = false;
                  sendJson({ type: 'toolActivity', label: '' });
                  sendJson({ type: 'interrupted', turnId: activeTurn.turnId });
                  resetActiveTurn(true);
                }

                if (content?.interimInputTranscription?.text) {
                  sendJson({
                    type: 'inputTranscript',
                    text: content.interimInputTranscription.text,
                    isFinal: false,
                  });
                }

                if (content?.inputTranscription?.text) {
                  const finalTranscript = content.inputTranscription.text;
                  const nameCmd = detectNamePreferenceCommand(finalTranscript);
                  if (nameCmd) {
                    const nextName = nameCmd.action === 'set' ? nameCmd.name : '';
                    liveUserName = nextName;
                    sendJson({
                      type: 'profileUpdated',
                      name: nextName,
                    });
                  }
                  const switchedLang = detectExplicitLanguageSwitch(finalTranscript);
                  if (switchedLang && switchedLang !== activeLiveLanguage) {
                    activeLiveLanguage = switchedLang;
                    sendJson({
                      type: 'languageUpdated',
                      activeLanguage: switchedLang,
                    });
                  }
                  if (isOwnerPrivateSession) {
                    const memoryCandidate = extractSafeMemoryCandidate(finalTranscript);
                    if (memoryCandidate) {
                      const saved = addOwnerMemoryEntry(
                        memoryCandidate.content,
                        memoryCandidate.category === 'language' || memoryCandidate.category === 'style'
                          ? 'preference'
                          : 'personal'
                      );
                      if (saved.ok) {
                        sendJson({ type: 'ownerMemoryAdded', entry: saved.entry });
                      }
                    }
                  }
                  sendJson({
                    type: 'inputTranscript',
                    text: finalTranscript,
                    isFinal: true,
                  });
                }

                if (content?.outputTranscription?.text) {
                  if (pendingToolCalls === 0) {
                    suppressNextToolTurnComplete = false;
                  }
                  activeTurn.inProgress = true;
                  activeTurn.interruptedByUser = false;
                  activeTurn.outputText += content.outputTranscription.text;
                  sendJson({
                    type: 'outputTranscript',
                    text: content.outputTranscription.text,
                    turnId: activeTurn.turnId,
                  });
                }

                for (const part of content?.modelTurn?.parts ?? []) {
                  if (part.inlineData?.data) {
                    if (pendingToolCalls === 0) {
                      suppressNextToolTurnComplete = false;
                    }
                    activeTurn.inProgress = true;
                    activeTurn.interruptedByUser = false;
                    activeTurn.audioChunksSent++;
                    const seq = audioSeqInTurn++;
                    sendJson({
                      type: 'audio',
                      data: part.inlineData.data,
                      turnId: activeTurn.turnId,
                      seq,
                    });
                  }
                }

                if (content?.turnComplete) {
                  if (hadToolCallInMsg) {
                    suppressNextToolTurnComplete = false;
                  } else if (pendingToolCalls > 0 || suppressNextToolTurnComplete) {
                    suppressNextToolTurnComplete = false;
                  } else if (
                    !activeTurn.interruptedByUser &&
                    !activeTurn.isSessionGreeting &&
                    activeTurn.continuationAttempts < 1 &&
                    looksAbruptlyCutOff(activeTurn.outputText) &&
                    liveSession &&
                    !closed
                  ) {
                    // Seamlessly finish an abruptly truncated mid-clause sentence before finalizing turn
                    activeTurn.continuationAttempts++;
                    const tail = activeTurn.outputText.trim().slice(-160);
                    try {
                      liveSession.sendRealtimeInput({
                        text: `[CONTINUE_SENTENCE] You paused mid-sentence right after "${tail}". Finish that exact sentence and complete your answer naturally without repeating what you already said.`,
                      });
                    } catch {
                      const finishedTurnId = activeTurn.turnId;
                      resetActiveTurn(true);
                      sendJson({ type: 'toolActivity', label: '' });
                      sendJson({ type: 'turnComplete', turnId: finishedTurnId });
                    }
                  } else {
                    const finishedTurnId = activeTurn.turnId;
                    resetActiveTurn(true);
                    sendJson({ type: 'toolActivity', label: '' });
                    sendJson({ type: 'turnComplete', turnId: finishedTurnId });
                  }
                }
              },
              onerror: (err: unknown) => {
                // Attempt transparent recovery if an active spoken answer was interrupted by network error
                if (
                  !closed &&
                  activeTurn.inProgress &&
                  !activeTurn.interruptedByUser &&
                  activeTurn.audioChunksSent > 0 &&
                  upstreamRecoveryAttempts < 1
                ) {
                  upstreamRecoveryAttempts++;
                  const partialText = activeTurn.outputText.trim();
                  try {
                    liveSession?.close();
                  } catch {
                    // Ignore
                  }
                  liveSession = null;
                  sessionPromise = null;
                  sendJson({ type: 'resumingResponse', turnId: activeTurn.turnId });
                  startLiveSession(undefined, { resumeText: partialText });
                  return;
                }
                const formatted = formatApiError(err);
                sendJson({ type: 'error', message: formatted.message });
              },
              onclose: () => {
                if (closed) return;
                if (
                  activeTurn.inProgress &&
                  !activeTurn.interruptedByUser &&
                  activeTurn.audioChunksSent > 0 &&
                  upstreamRecoveryAttempts < 1
                ) {
                  upstreamRecoveryAttempts++;
                  const partialText = activeTurn.outputText.trim();
                  liveSession = null;
                  sessionPromise = null;
                  sendJson({ type: 'resumingResponse', turnId: activeTurn.turnId });
                  startLiveSession(undefined, { resumeText: partialText });
                  return;
                }
                sendJson({ type: 'closed' });
              },
            },
          })
          .then((session) => {
            liveSession = session;
            if (closed) {
              try {
                session.close();
              } catch {
                // Ignore
              }
              return session;
            }
            const textToContinue =
              recoveryContext?.resumeText ?? effectiveInit?.incompleteAssistantText;
            if (textToContinue && textToContinue.trim()) {
              const snippet = textToContinue.trim().slice(-220);
              try {
                session.sendRealtimeInput({
                  text: `[RESUME_INCOMPLETE_RESPONSE] Your previous spoken answer was disconnected mid-way after saying: "${snippet}". Continue seamlessly from that exact point and complete the remaining answer naturally without restarting.`,
                });
              } catch {
                // Ignore if closed immediately
              }
            }
            return session;
          })
          .catch((err) => {
            const formatted = formatApiError(err);
            sendJson({ type: 'error', message: formatted.message });
            throw err;
          });
      } catch (err) {
        const formatted = formatApiError(err);
        sendJson({ type: 'error', message: formatted.message });
      }
    };

    clientWs.on('message', (rawData) => {
      if (closed) return;
      try {
        const msg = JSON.parse(rawData.toString()) as {
          type?: string;
          data?: string;
          text?: string;
          turnId?: number;
          reason?: string;
          userName?: string;
          voiceName?: string;
          voiceTone?: VoiceTone;
          userProfile?: Partial<StoredSettings>;
          memories?: StoredMemoryItem[];
          history?: Array<{ role: string; text: string }>;
          activeLanguage?: string;
          resumptionHandle?: string;
          incompleteAssistantText?: string;
          ownerToken?: string;
        };

        if (msg.type === 'init') {
          startLiveSession({
            voiceName: msg.voiceName,
            voiceTone: msg.voiceTone,
            userProfile: msg.userProfile,
            memories: msg.memories,
            history: msg.history,
            activeLanguage: msg.activeLanguage,
            resumptionHandle: msg.resumptionHandle,
            incompleteAssistantText: msg.incompleteAssistantText,
            ownerToken: msg.ownerToken,
          });
          return;
        }

        if (msg.type === 'playbackComplete') {
          // Client confirmed final buffered audio chunk finished playing
          if (activeTurn.turnId === msg.turnId) {
            activeTurn.inProgress = false;
          }
          return;
        }

        if (msg.type === 'interrupt') {
          activeTurn.interruptedByUser = true;
          activeTurn.inProgress = false;
          pendingToolCalls = 0;
          suppressNextToolTurnComplete = false;
          return;
        }

        if (!sessionPromise) {
          startLiveSession();
        }

        if (msg.type === 'audio' && msg.data && sessionPromise) {
          sessionPromise
            .then((session) => {
              if (!closed) {
                session.sendRealtimeInput({
                  audio: {
                    data: msg.data!,
                    mimeType: 'audio/pcm;rate=16000',
                  },
                });
              }
            })
            .catch(() => {});
        } else if (msg.type === 'greet' && sessionPromise) {
          activeTurn.isSessionGreeting = true;
          const greetPrompt =
            `[SESSION_START] Start the voice conversation by saying ONLY this exact warm, polite Pakistani Urdu greeting: "السلام علیکم! آج میں آپ کی کیا مدد کر سکتی ہوں؟" (Assalamu Alaikum! Aaj main aapki kya madad kar sakti hoon?) — do NOT say "I am Fatima", do NOT introduce yourself by name, and stop speaking immediately after the greeting.`;
          sessionPromise
            .then((session) => {
              if (!closed) {
                session.sendRealtimeInput({ text: greetPrompt });
              }
            })
            .catch(() => {});
        } else if (msg.type === 'text' && msg.text && sessionPromise) {
          activeTurn.isSessionGreeting = false;
          const nameCmd = detectNamePreferenceCommand(msg.text);
          if (nameCmd) {
            const nextName = nameCmd.action === 'set' ? nameCmd.name : '';
            liveUserName = nextName;
            sendJson({ type: 'profileUpdated', name: nextName });
          }
          const switchedLang = detectExplicitLanguageSwitch(msg.text);
          if (switchedLang && switchedLang !== activeLiveLanguage) {
            activeLiveLanguage = switchedLang;
            sendJson({ type: 'languageUpdated', activeLanguage: switchedLang });
          }
          sessionPromise
            .then((session) => {
              if (!closed) {
                session.sendRealtimeInput({ text: msg.text! });
              }
            })
            .catch(() => {});
        }
      } catch {
        // Ignore malformed client frames
      }
    });

    clientWs.on('close', () => {
      closed = true;
      if (liveSession) {
        try {
          liveSession.close();
        } catch {
          // Ignore
        }
        liveSession = null;
      }
    });
  });

  server.on('error', (err) => {
    console.error('ZARA AI server error:', err);
    process.exit(1);
  });

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`ZARA AI voice-only server running at http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start ZARA AI server:', err);
  process.exit(1);
});
