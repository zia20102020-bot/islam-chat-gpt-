import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import type { StoredSource } from './types.ts';
import { performLiveWebSearch } from './webSearch.ts';
import {
  ISLAMIC_MONTHS_URDU,
  formatAsmaUlHusnaLookup,
  getCurrentHijriDateInfo,
} from './islamicData.ts';

export interface ToolLookupOutput {
  result: string;
  sources: StoredSource[];
  retrievedAt: string;
}

const VALID_HADITH_COLLECTIONS: Record<
  string,
  { slug: string; label: string; reliability: string }
> = {
  bukhari: {
    slug: 'bukhari',
    label: 'Sahih al-Bukhari (صحیح بخاری)',
    reliability: 'Muttafaqun / Sahih (Highest authenticity in Sunni Hadith literature)',
  },
  muslim: {
    slug: 'muslim',
    label: 'Sahih Muslim (صحیح مسلم)',
    reliability: 'Sahih (Highest authenticity in Sunni Hadith literature)',
  },
  abudawud: {
    slug: 'abudawud',
    label: 'Sunan Abi Dawud (سنن ابی داؤد)',
    reliability: 'Contains Sahih, Hasan, and Weak narrations — verify individual grading',
  },
  tirmidhi: {
    slug: 'tirmidhi',
    label: 'Jami` at-Tirmidhi (جامع ترمذی)',
    reliability: 'Includes Imam al-Tirmidhi grading per Hadith (Sahih/Hasan/Gharib/Daif)',
  },
  nasai: {
    slug: 'nasai',
    label: "Sunan an-Nasa'i (سنن نسائی)",
    reliability: 'Mostly Sahih/Hasan — verify individual narration grading',
  },
  ibnmajah: {
    slug: 'ibnmajah',
    label: 'Sunan Ibn Majah (سنن ابن ماجہ)',
    reliability: 'Contains Sahih, Hasan, and some weak narrations — verify grading',
  },
};

function sanitizePublicUrl(raw: string): string | null {
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '0.0.0.0' ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      host.startsWith('169.254.') ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
    ) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

export async function searchLiveWebTool(
  query: string,
  ai?: GoogleGenAI
): Promise<ToolLookupOutput> {
  const cleanQuery = (query || '').trim().slice(0, 220);
  const retrievedAt = new Date().toISOString();
  const todayStr = retrievedAt.split('T')[0];

  if (!cleanQuery) {
    return {
      result: 'No search query provided.',
      sources: [],
      retrievedAt,
    };
  }

  const webPromise = performLiveWebSearch(cleanQuery);

  const geminiPromise = ai
    ? ai.models
        .generateContent({
          model: 'gemini-4-hydrogen',
          contents: [
            `Today's date is ${todayStr}. Search live web sources for: "${cleanQuery}".`,
            `Summarize only verified, up-to-date facts, rankings (top 3 if asked for popular dramas/trends), dates, and popularity indicators. Distinguish confirmed facts from estimates. Never invent URLs or stats.`,
          ].join('\n'),
          config: {
            tools: [{ googleSearch: {} }],
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          },
        })
        .catch(() => null)
    : Promise.resolve(null);

  const [webBundle, geminiRes] = await Promise.all([webPromise, geminiPromise]);

  const sourceMap = new Map<string, StoredSource>();
  for (const s of webBundle.sources) {
    const safe = sanitizePublicUrl(s.uri);
    if (safe) sourceMap.set(safe, { ...s, uri: safe });
  }

  let groundedSummary = '';
  if (geminiRes) {
    groundedSummary = (geminiRes.text ?? '').trim();
    const metadata = geminiRes.candidates?.[0]?.groundingMetadata as
      | { groundingChunks?: Array<{ web?: { uri?: string; title?: string } }> }
      | undefined;
    for (const chunk of metadata?.groundingChunks ?? []) {
      const safe = chunk.web?.uri ? sanitizePublicUrl(chunk.web.uri) : null;
      if (safe && !sourceMap.has(safe)) {
        sourceMap.set(safe, {
          uri: safe,
          title: chunk.web?.title?.trim() || new URL(safe).hostname,
        });
      }
    }
  }

  const sources = Array.from(sourceMap.values()).slice(0, 6);
  const parts: string[] = [`Live search executed on ${todayStr} for: "${cleanQuery}"`];

  if (groundedSummary) {
    parts.push(`GOOGLE SEARCH GROUNDED BRIEF:\n${groundedSummary}`);
  }
  if (webBundle.succeeded && webBundle.contextPrompt) {
    parts.push(webBundle.contextPrompt);
  }
  if (!groundedSummary && !webBundle.succeeded) {
    parts.push(
      'STATUS: Live web results were temporarily unreachable. State honestly that current live rankings/stats could not be retrieved right now and do NOT fabricate current figures.'
    );
  }

  return {
    result: parts.join('\n\n'),
    sources,
    retrievedAt,
  };
}

export async function lookupQuranTool(params: {
  surah?: number;
  ayah?: number;
  keyword?: string;
  includeTafsir?: boolean;
}): Promise<ToolLookupOutput> {
  const retrievedAt = new Date().toISOString();
  const surah =
    typeof params.surah === 'number' && Number.isFinite(params.surah)
      ? Math.max(1, Math.min(114, Math.trunc(params.surah)))
      : undefined;
  const ayah =
    typeof params.ayah === 'number' && Number.isFinite(params.ayah)
      ? Math.max(1, Math.min(286, Math.trunc(params.ayah)))
      : undefined;
  const keyword = (params.keyword || '').trim().slice(0, 120);

  try {
    // 1. Direct Surah:Ayah lookup with Tafsir Al-Muyassar
    if (surah && ayah) {
      const editions =
        params.includeTafsir !== false
          ? 'quran-uthmani,ur.jalandhry,en.sahih,ar.muyassar'
          : 'quran-uthmani,ur.jalandhry,en.sahih';
      const url = `https://api.alquran.cloud/v1/ayah/${surah}:${ayah}/editions/${editions}`;
      const res = await fetch(url, { signal: AbortSignal.timeout(5500) });
      if (res.ok) {
        const payload = (await res.json()) as {
          data?: Array<{
            text?: string;
            numberInSurah?: number;
            surah?: { number?: number; englishName?: string; name?: string };
          }>;
        };
        const [ar, ur, en, tafsir] = payload.data ?? [];
        if (ar?.text) {
          const sNum = ar.surah?.number ?? surah;
          const aNum = ar.numberInSurah ?? ayah;
          const quranComUrl = `https://quran.com/${sNum}/${aNum}`;
          return {
            result: [
              `Verified Quran Reference: Surah ${ar.surah?.englishName || sNum} (${ar.surah?.name || ''}), Ayah ${sNum}:${aNum}`,
              `Arabic (Original Uthmani Text — preserve exactly): ${ar.text}`,
              ur?.text ? `Urdu Translation (Fateh Muhammad Jalandhry): ${ur.text}` : '',
              en?.text ? `English Translation (Saheeh International): ${en.text}` : '',
              tafsir?.text ? `Tafsir Al-Muyassar (Arabic Commentary): ${tafsir.text}` : '',
            ]
              .filter(Boolean)
              .join('\n'),
            sources: [
              {
                title: `Surah ${ar.surah?.englishName || sNum} ${sNum}:${aNum} — Quran.com`,
                uri: quranComUrl,
              },
            ],
            retrievedAt,
          };
        }
      }
    }

    // 2. Whole Surah summary lookup (first 5 ayahs)
    if (surah && !ayah) {
      const url = `https://api.alquran.cloud/v1/surah/${surah}/editions/quran-uthmani,ur.jalandhry`;
      const res = await fetch(url, { signal: AbortSignal.timeout(5500) });
      if (res.ok) {
        const payload = (await res.json()) as {
          data?: Array<{
            number?: number;
            name?: string;
            englishName?: string;
            numberOfAyahs?: number;
            revelationType?: string;
            ayahs?: Array<{ numberInSurah?: number; text?: string }>;
          }>;
        };
        const [arSurah, urSurah] = payload.data ?? [];
        if (arSurah?.ayahs?.length) {
          const preview = arSurah.ayahs
            .slice(0, 5)
            .map((a, idx) => {
              const urText = urSurah?.ayahs?.[idx]?.text || '';
              return `(${arSurah.number}:${a.numberInSurah}) Arabic: ${a.text}${urText ? `\nUrdu: ${urText}` : ''}`;
            })
            .join('\n\n');
          return {
            result: [
              `Verified Surah: ${arSurah.englishName} (${arSurah.name}), Surah #${arSurah.number}, Total Ayahs: ${arSurah.numberOfAyahs}, Revelation: ${arSurah.revelationType}`,
              preview,
            ].join('\n\n'),
            sources: [
              {
                title: `Surah ${arSurah.englishName} — Quran.com`,
                uri: `https://quran.com/${arSurah.number}`,
              },
            ],
            retrievedAt,
          };
        }
      }
    }

    // 3. Keyword search in Quran API
    if (keyword) {
      const searchUrl = `https://api.alquran.cloud/v1/search/${encodeURIComponent(keyword)}/all/en.sahih`;
      const sRes = await fetch(searchUrl, { signal: AbortSignal.timeout(5500) });
      if (sRes.ok) {
        const sData = (await sRes.json()) as {
          data?: {
            matches?: Array<{
              numberInSurah?: number;
              text?: string;
              surah?: { number?: number; englishName?: string };
            }>;
          };
        };
        const matches = sData.data?.matches?.slice(0, 3) ?? [];
        if (matches.length > 0) {
          const detailed = await Promise.all(
            matches.map(async (m) => {
              const sNum = m.surah?.number;
              const aNum = m.numberInSurah;
              if (!sNum || !aNum) return '';
              const ayahRes = await fetch(
                `https://api.alquran.cloud/v1/ayah/${sNum}:${aNum}/editions/quran-uthmani,ur.jalandhry`,
                { signal: AbortSignal.timeout(4500) }
              ).catch(() => null);
              if (ayahRes?.ok) {
                const ad = (await ayahRes.json()) as {
                  data?: Array<{ text?: string }>;
                };
                const arTxt = ad.data?.[0]?.text || '';
                const urTxt = ad.data?.[1]?.text || '';
                return `Surah ${m.surah?.englishName} (${sNum}:${aNum})\nArabic: ${arTxt}\nUrdu: ${urTxt}\nEnglish: ${m.text}`;
              }
              return `Surah ${m.surah?.englishName} (${sNum}:${aNum}): ${m.text}`;
            })
          );
          const cleanDetailed = detailed.filter(Boolean);
          if (cleanDetailed.length > 0) {
            const first = matches[0];
            return {
              result: `Verified Quran Search Results for "${keyword}":\n\n${cleanDetailed.join('\n\n')}`,
              sources: [
                {
                  title: `Quran Search (${first.surah?.number}:${first.numberInSurah}) — Quran.com`,
                  uri: `https://quran.com/${first.surah?.number}/${first.numberInSurah}`,
                },
              ],
              retrievedAt,
            };
          }
        }
      }
    }
  } catch {
    // Fall through to web lookup if AlQuran API times out
  }

  const fallbackSearch = await performLiveWebSearch(
    `Quran ${surah ? `Surah ${surah}` : ''} ${ayah ? `Ayah ${ayah}` : ''} ${keyword} Tafsir translation`
  );
  return {
    result:
      fallbackSearch.contextPrompt ||
      'Unable to fetch the live Quran database entry right now. Ask the user for exact Surah and Ayah number or state carefully without inventing any Quranic text.',
    sources: fallbackSearch.sources.slice(0, 4),
    retrievedAt,
  };
}

export async function lookupHadithTool(
  params: { collection?: string; hadithNumber?: number; topic?: string },
  ai?: GoogleGenAI
): Promise<ToolLookupOutput> {
  const retrievedAt = new Date().toISOString();
  const rawCol = (params.collection || '').toLowerCase().replace(/[^a-z]/g, '');
  const colEntry =
    VALID_HADITH_COLLECTIONS[rawCol] ||
    Object.values(VALID_HADITH_COLLECTIONS).find((c) => rawCol.includes(c.slug));

  const hadithNumber =
    typeof params.hadithNumber === 'number' && Number.isFinite(params.hadithNumber)
      ? Math.max(1, Math.min(8500, Math.trunc(params.hadithNumber)))
      : undefined;
  const topic = (params.topic || '').trim().slice(0, 140);

  if (colEntry && hadithNumber) {
    try {
      const [urdRes, engRes, araRes] = await Promise.all([
        fetch(
          `https://cdn.jsdelivr.net/gh/fawazahmed0/hadith-api@1/editions/urd-${colEntry.slug}/${hadithNumber}.min.json`,
          { signal: AbortSignal.timeout(5000) }
        ).catch(() => null),
        fetch(
          `https://cdn.jsdelivr.net/gh/fawazahmed0/hadith-api@1/editions/eng-${colEntry.slug}/${hadithNumber}.min.json`,
          { signal: AbortSignal.timeout(5000) }
        ).catch(() => null),
        fetch(
          `https://cdn.jsdelivr.net/gh/fawazahmed0/hadith-api@1/editions/ara-${colEntry.slug}/${hadithNumber}.min.json`,
          { signal: AbortSignal.timeout(5000) }
        ).catch(() => null),
      ]);

      const urdJson = urdRes?.ok ? ((await urdRes.json()) as { hadiths?: Array<{ text?: string; grades?: Array<{ name?: string; grade?: string }> }> }) : null;
      const engJson = engRes?.ok ? ((await engRes.json()) as { hadiths?: Array<{ text?: string; grades?: Array<{ name?: string; grade?: string }> }> }) : null;
      const araJson = araRes?.ok ? ((await araRes.json()) as { hadiths?: Array<{ text?: string }> }) : null;

      const urdHadith = urdJson?.hadiths?.[0];
      const engHadith = engJson?.hadiths?.[0];
      const araHadith = araJson?.hadiths?.[0];

      if (urdHadith?.text || engHadith?.text) {
        const grades = (engHadith?.grades || urdHadith?.grades || [])
          .map((g) => `${g.name || 'Scholar'}: ${g.grade || 'Verified'}`)
          .join('; ');
        return {
          result: [
            `Verified Hadith Reference: ${colEntry.label}, Hadith #${hadithNumber}`,
            `Collection Authenticity Note: ${colEntry.reliability}`,
            grades ? `Recorded Hadith Grading: ${grades}` : '',
            araHadith?.text ? `Arabic Text: ${araHadith.text}` : '',
            urdHadith?.text ? `Urdu Text: ${urdHadith.text}` : '',
            engHadith?.text ? `English Text: ${engHadith.text}` : '',
          ]
            .filter(Boolean)
            .join('\n'),
          sources: [
            {
              title: `${colEntry.label} #${hadithNumber} — Sunnah.com`,
              uri: `https://sunnah.com/${colEntry.slug}:${hadithNumber}`,
            },
          ],
          retrievedAt,
        };
      }
    } catch {
      // Fall through to grounded search
    }
  }

  // Topic or un-numbered Hadith lookup using real grounded search
  const query = [
    'authentic hadith reference sunnah.com',
    colEntry?.label || '',
    hadithNumber ? `hadith ${hadithNumber}` : '',
    topic || '',
  ]
    .filter(Boolean)
    .join(' ');

  return searchLiveWebTool(query, ai);
}

export async function lookupEducationalOrWorldTool(
  params: { topic: string; subject?: string },
  ai?: GoogleGenAI
): Promise<ToolLookupOutput> {
  const topic = (params.topic || '').trim().slice(0, 180);
  const subject = (params.subject || '').trim().slice(0, 80);
  const query = subject ? `${topic} ${subject}` : topic;
  return searchLiveWebTool(query, ai);
}

export async function lookupIslamicKnowledgeTool(
  params: { topic: string; category?: string },
  ai?: GoogleGenAI
): Promise<ToolLookupOutput> {
  const retrievedAt = new Date().toISOString();
  const topic = (params.topic || '').trim().slice(0, 180);
  const category = (params.category || '').trim().toLowerCase();
  const lower = `${category} ${topic}`.toLowerCase();

  if (
    category === 'asma-ul-husna' ||
    /(?:asma[- ]?ul[- ]?husna|99\s*names|names of allah|اسماء الحسنی|اللہ کے ننانوے نام)/i.test(
      lower
    )
  ) {
    return {
      result: formatAsmaUlHusnaLookup(topic),
      sources: [
        {
          title: 'Asma-ul-Husna — Verified Reference',
          uri: 'https://quran.com/names-of-allah',
        },
      ],
      retrievedAt,
    };
  }

  if (
    category === 'hijri-calendar' ||
    /(?:hijri|islamic\s*(?:date|calendar|month)|ہجری|اسلامی\s*(?:تاریخ|کیلنڈر|مہینہ))/i.test(
      lower
    )
  ) {
    const hijri = getCurrentHijriDateInfo();
    return {
      result: [
        `Current Verified Hijri Date (Umm al-Qura): ${hijri.urdu} (${hijri.english})`,
        `12 Islamic Hijri Months in Order: ${ISLAMIC_MONTHS_URDU.map((m, i) => `${i + 1}. ${m}`).join(', ')}`,
      ].join('\n'),
      sources: [],
      retrievedAt,
    };
  }

  const query = [
    'authentic Islamic reference',
    category ? category.replace(/-/g, ' ') : '',
    topic,
    'Quran Sunnah reliable scholars',
  ]
    .filter(Boolean)
    .join(' ');

  return searchLiveWebTool(query, ai);
}
