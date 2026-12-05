import type { StoredSource } from './types.ts';

export interface LiveWebResult {
  title: string;
  uri: string;
  snippet: string;
  publishedAt?: string;
  engine: 'google-news' | 'duckduckgo' | 'wikipedia';
}

export interface LiveWebSearchBundle {
  query: string;
  results: LiveWebResult[];
  sources: StoredSource[];
  contextPrompt: string;
  succeeded: boolean;
}

const TIME_SENSITIVE_PATTERN =
  /\b(current|currently|latest|today|trending|popular|recent|ongoing|airing|right\s+now|now|this\s+week|this\s+month|this\s+year|2025|2026|2027|january|february|march|april|may|june|july|august|september|october|november|december|news|update|updates|richest|most\s+expensive|top\s*5|top\s*6|best\s+.*drama|what\s+happened|hum\s*tv|ary\s*digital|geo\s*entertainment|green\s*entertainment|k-?drama|korean\s+drama|c-?drama|indian\s+drama|viral|box\s*office|rating|trp)\b|آج|تازہ\s*ترین|ابھی|مقبول|کون\s*سا\s*ڈرامہ|ٹاپ/i;

export function shouldAutoSearch(
  userQuery: string,
  mode: string,
  webSearchEnabled: boolean
): boolean {
  if (mode === 'research') return true;
  if (!webSearchEnabled) return false;
  return TIME_SENSITIVE_PATTERN.test(userQuery) || userQuery.trim().length > 0;
}

export function isTimeSensitiveQuery(userQuery: string): boolean {
  return TIME_SENSITIVE_PATTERN.test(userQuery);
}

function decodeHtmlEntities(str: string): string {
  return str
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function sanitizeHttpUrl(rawUrl: string): string | null {
  try {
    let candidate = rawUrl.trim();
    if (candidate.startsWith('//')) {
      candidate = `https:${candidate}`;
    }
    if (candidate.includes('duckduckgo.com/l/?') || candidate.startsWith('/l/?')) {
      const full = candidate.startsWith('http')
        ? candidate
        : `https://duckduckgo.com${candidate}`;
      const u = new URL(full);
      const uddg = u.searchParams.get('uddg');
      if (uddg) candidate = uddg;
    }
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

async function fetchGoogleNewsRss(query: string): Promise<LiveWebResult[]> {
  const isPakistanQuery = /pakistan|pakistani|hum\s*tv|ary|geo|green\s*entertainment|ptv|urdu|پاکستان/i.test(
    query
  );
  const gl = isPakistanQuery ? 'PK' : 'US';
  const ceid = isPakistanQuery ? 'PK:en' : 'US:en';
  const url = `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=en&gl=${gl}&ceid=${encodeURIComponent(ceid)}`;

  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; ZARA-AI-Voice/2.0)',
        Accept: 'application/rss+xml, application/xml, text/xml',
      },
      signal: AbortSignal.timeout(5500),
    });
    if (!res.ok) return [];
    const xml = await res.text();
    const items = xml.match(/<item>[\s\S]*?<\/item>/g) ?? [];
    const results: LiveWebResult[] = [];

    for (const item of items.slice(0, 6)) {
      const titleMatch = item.match(/<title>([\s\S]*?)<\/title>/);
      const linkMatch = item.match(/<link>([\s\S]*?)<\/link>/);
      const pubMatch = item.match(/<pubDate>([\s\S]*?)<\/pubDate>/);
      const descMatch = item.match(/<description>([\s\S]*?)<\/description>/);
      const sourceMatch = item.match(/<source[^>]*>([\s\S]*?)<\/source>/);

      const cleanUrl = linkMatch?.[1] ? sanitizeHttpUrl(linkMatch[1]) : null;
      const cleanTitle = titleMatch?.[1] ? decodeHtmlEntities(titleMatch[1]) : '';
      if (!cleanUrl || !cleanTitle) continue;

      const sourceName = sourceMatch?.[1] ? decodeHtmlEntities(sourceMatch[1]) : '';
      const rawDesc = descMatch?.[1] ? decodeHtmlEntities(descMatch[1]) : '';
      const publishedAt = pubMatch?.[1] ? pubMatch[1].trim() : undefined;

      results.push({
        title: sourceName ? `${cleanTitle} (${sourceName})` : cleanTitle,
        uri: cleanUrl,
        snippet: rawDesc.slice(0, 260) || cleanTitle,
        publishedAt,
        engine: 'google-news',
      });
    }
    return results;
  } catch {
    return [];
  }
}

async function fetchDuckDuckGoHtml(query: string): Promise<LiveWebResult[]> {
  const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        Accept: 'text/html',
      },
      signal: AbortSignal.timeout(5500),
    });
    if (!res.ok) return [];
    const html = await res.text();
    const results: LiveWebResult[] = [];
    const blockRegex =
      /<a[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?(?:<a[^>]*class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>)?/g;

    let match: RegExpExecArray | null;
    while ((match = blockRegex.exec(html)) !== null && results.length < 6) {
      const cleanUrl = sanitizeHttpUrl(decodeHtmlEntities(match[1]));
      const title = decodeHtmlEntities(match[2]);
      const snippet = match[3] ? decodeHtmlEntities(match[3]) : '';
      if (!cleanUrl || !title) continue;
      results.push({
        title,
        uri: cleanUrl,
        snippet: snippet.slice(0, 280) || title,
        engine: 'duckduckgo',
      });
    }
    return results;
  } catch {
    return [];
  }
}

async function fetchWikipediaSearch(query: string): Promise<LiveWebResult[]> {
  const url = `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&srlimit=4&format=json&utf8=1`;
  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'ZARA-AI-Voice/2.0 (voice assistant)',
      },
      signal: AbortSignal.timeout(4500),
    });
    if (!res.ok) return [];
    const data = (await res.json()) as {
      query?: {
        search?: Array<{
          title?: string;
          snippet?: string;
          timestamp?: string;
        }>;
      };
    };
    const items = data.query?.search ?? [];
    const results: LiveWebResult[] = [];
    for (const item of items) {
      if (!item.title) continue;
      const slug = encodeURIComponent(item.title.replace(/ /g, '_'));
      results.push({
        title: `${item.title} — Wikipedia`,
        uri: `https://en.wikipedia.org/wiki/${slug}`,
        snippet: decodeHtmlEntities(item.snippet || '').slice(0, 260),
        publishedAt: item.timestamp,
        engine: 'wikipedia',
      });
    }
    return results;
  } catch {
    return [];
  }
}

export async function performLiveWebSearch(rawQuery: string): Promise<LiveWebSearchBundle> {
  const cleanQuery = rawQuery.trim().slice(0, 220);
  if (!cleanQuery) {
    return {
      query: '',
      results: [],
      sources: [],
      contextPrompt: '',
      succeeded: false,
    };
  }

  const [newsResults, ddgResults, wikiResults] = await Promise.all([
    fetchGoogleNewsRss(cleanQuery),
    fetchDuckDuckGoHtml(cleanQuery),
    fetchWikipediaSearch(cleanQuery),
  ]);

  const combined = [...ddgResults, ...newsResults, ...wikiResults];
  const seenUrls = new Set<string>();
  const deduped: LiveWebResult[] = [];

  for (const r of combined) {
    if (seenUrls.has(r.uri)) continue;
    seenUrls.add(r.uri);
    deduped.push(r);
    if (deduped.length >= 10) break;
  }

  const sources: StoredSource[] = deduped.slice(0, 8).map((r) => ({
    title: r.title,
    uri: r.uri,
    ...(r.publishedAt ? { publishedAt: r.publishedAt } : {}),
  }));

  const todayStr = new Date().toISOString().split('T')[0];
  const contextPrompt =
    deduped.length > 0
      ? [
          `LIVE INTERNET SEARCH RESULTS RETRIEVED ON ${todayStr} FOR QUERY: "${cleanQuery}"`,
          `Use these real retrieved web results (cross-checking dates, multiple sources, and verified facts vs estimates). Include publication dates and cite reliable sources naturally:`,
          ...deduped.map(
            (r, i) =>
              `[${i + 1}] ${r.title}${r.publishedAt ? ` | Published: ${r.publishedAt}` : ''}\nURL: ${r.uri}\nExcerpt: ${r.snippet}`
          ),
        ].join('\n\n')
      : '';

  return {
    query: cleanQuery,
    results: deduped,
    sources,
    contextPrompt,
    succeeded: deduped.length > 0,
  };
}
