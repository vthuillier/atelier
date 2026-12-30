// Recherche et lecture web pour l'agent. Fournisseurs interchangeables (réglage web.provider) :
//  - wikipedia  (défaut) : API publique officielle, sans clé, français puis anglais ;
//  - searxng    : votre instance SearXNG (web.searxngUrl), pour une vraie recherche web générale ;
//  - duckduckgo : page HTML ; souvent bloquée par une vérification anti-robot, signalée telle quelle.
import type { Settings } from '../../config.ts';
import { readableText, stripTags, decodeEntities } from './html.ts';
import { safeFetch } from './safe-fetch.ts';

export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
}

export interface WebTools {
  search(query: string): Promise<SearchResult[]>;
  read(url: string): Promise<{ url: string; title: string; text: string }>;
}

/** Résultats de l'API de recherche de Wikipédia (action=query&list=search). */
export function parseWikipedia(data: unknown, lang: string): SearchResult[] {
  const hits = (data as { query?: { search?: { title: string; snippet?: string }[] } }).query?.search ?? [];
  return hits.map((hit) => ({
    title: hit.title,
    url: `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(hit.title.replaceAll(' ', '_'))}`,
    snippet: decodeEntities(stripTags(hit.snippet ?? '')),
  }));
}

/** Résultats de la page HTML de DuckDuckGo (pas d'API ni de clé). */
export function parseDuckDuckGo(html: string, max: number): SearchResult[] {
  const results: SearchResult[] = [];
  const blocks = html.split(/<div[^>]+class="[^"]*\bresult\b[^"]*"/).slice(1);
  for (const block of blocks) {
    const link = /<a[^>]+class="result__a"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/.exec(block);
    if (!link?.[1]) continue;
    let url = decodeEntities(link[1]);
    const redirect = /[?&]uddg=([^&]+)/.exec(url);
    if (redirect?.[1]) url = decodeURIComponent(redirect[1]);
    if (url.startsWith('//')) url = `https:${url}`;
    if (!/^https?:\/\//.test(url) || /duckduckgo\.com\/y\.js/.test(url)) continue; // publicités
    const snippet = /class="result__snippet"[^>]*>([\s\S]*?)<\/a>/.exec(block)?.[1] ?? '';
    results.push({ title: stripTags(link[2] ?? ''), url, snippet: stripTags(snippet) });
    if (results.length >= max) break;
  }
  return results;
}

export function createWebTools(settings: Settings['web']): WebTools {
  const { timeoutMs, maxResults, maxPageChars } = settings;

  async function search(query: string): Promise<SearchResult[]> {
    if (settings.provider === 'searxng') {
      if (!settings.searxngUrl) throw new Error('web.searxngUrl manquant dans les réglages');
      const url = new URL('/search', settings.searxngUrl);
      url.search = new URLSearchParams({ q: query, format: 'json' }).toString();
      // SearXNG tourne souvent en local : on ne passe pas par safeFetch, l'adresse vient des réglages.
      const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
      const data = (await res.json()) as { results?: { title: string; url: string; content?: string }[] };
      return (data.results ?? []).slice(0, maxResults).map((r) => ({ title: r.title, url: r.url, snippet: r.content ?? '' }));
    }
    if (settings.provider === 'wikipedia') {
      const results: SearchResult[] = [];
      for (const lang of ['fr', 'en']) {
        const url = new URL(`https://${lang}.wikipedia.org/w/api.php`);
        url.search = new URLSearchParams({ action: 'query', list: 'search', srsearch: query, srlimit: String(maxResults), format: 'json', utf8: '1' }).toString();
        const res = await safeFetch(url.toString(), { timeoutMs, headers: { accept: 'application/json' } });
        results.push(...parseWikipedia(JSON.parse(res.body), lang));
        if (results.length >= maxResults) break;
      }
      return results.slice(0, maxResults);
    }
    const res = await safeFetch('https://html.duckduckgo.com/html/', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ q: query, kl: 'fr-fr' }).toString(),
      timeoutMs,
    });
    const results = parseDuckDuckGo(res.body, maxResults);
    if (!results.length && /anomaly|captcha|challenge/i.test(res.body)) {
      throw new Error('DuckDuckGo demande une vérification anti-robot : passez web.provider à "wikipedia" ou "searxng".');
    }
    return results;
  }

  async function read(url: string) {
    // Article Wikipédia : texte propre via l'API d'extraits plutôt que le HTML de la page.
    const wiki = /^https:\/\/([a-z-]+)\.(?:m\.)?wikipedia\.org\/wiki\/([^?#]+)/.exec(url);
    if (wiki) {
      const api = new URL(`https://${wiki[1]}.wikipedia.org/w/api.php`);
      api.search = new URLSearchParams({ action: 'query', prop: 'extracts', explaintext: '1', redirects: '1', titles: decodeURIComponent(wiki[2]!), format: 'json' }).toString();
      const res = await safeFetch(api.toString(), { timeoutMs, headers: { accept: 'application/json' } });
      const pages = (JSON.parse(res.body) as { query?: { pages?: Record<string, { title?: string; extract?: string }> } }).query?.pages ?? {};
      const page = Object.values(pages)[0];
      if (page?.extract) return { url, title: page.title ?? '', text: page.extract.slice(0, maxPageChars) };
    }
    const res = await safeFetch(url, { timeoutMs, maxBytes: 3_000_000 });
    if (!/html|text\/plain|xml|json/.test(res.type)) throw new Error(`Contenu non lisible (${res.type || 'inconnu'})`);
    const { title, text } = /html/.test(res.type) ? readableText(res.body) : { title: '', text: res.body };
    return { url: res.url, title, text: text.slice(0, maxPageChars) };
  }

  return { search, read };
}
