/*
 * Belgian Watch Catalog — Vercel-fix zonder dependencies
 * ------------------------------------------------------
 * Vervangt de Express-variant. Geen npm-packages, geen package.json
 * nodig in je repo (alleen dit bestand als api/index.js, plus
 * vercel.json). lost "500 FUNCTION_INVOCATION_FAILED" op bij het
 * starten van de functie.
 *
 * Environment variables in Vercel (Settings > Environment Variables):
 *   TMDB_API_KEY          -> jouw TMDB key
 *   KIJKWAAR_CATALOG_URL  -> https://JOUW-NAAM.github.io/kijkwaar/data/catalog.json
 * Daarna: Deployments > Redeploy.
 */

const TMDB = 'https://api.themoviedb.org/3';
const IMG = 'https://image.tmdb.org/t/p/w500';

const KIJKWAAR_CATALOG_URL =
  process.env.KIJKWAAR_CATALOG_URL ||
  'https://ferdau.github.io/kijkwaar/data/catalog.json';

const KIJKWAAR_PROVIDERS = {
  vrtmax: {
    name: 'VRT MAX',
    searchLink: (q) => `https://www.vrt.be/vrtnu/zoeken/?q=${encodeURIComponent(q)}`,
  },
  vtmgo: {
    name: 'VTM GO',
    searchLink: (q) => `https://www.vtmgo.be/zoeken?q=${encodeURIComponent(q)}`,
  },
  streamz: {
    name: 'Streamz',
    searchLink: (q) => `https://www.streamz.be/zoeken?q=${encodeURIComponent(q)}`,
  },
  play: {
    name: 'Play',
    searchLink: (q) => `https://www.play.be/zoeken?q=${encodeURIComponent(q)}`,
  },
};

const CONFIG = {
  vrtmax: {
    name: 'VRT MAX',
    providerId: 312,
    mediaTypes: ['tv'],
    searchLink: (q) => `https://www.vrt.be/vrtnu/zoeken/?q=${encodeURIComponent(q)}`,
  },
  vtmgo: {
    name: 'VTM GO',
    providerId: 1909,
    mediaTypes: ['tv', 'movie'],
    searchLink: (q) => `https://www.vtmgo.be/zoeken?q=${encodeURIComponent(q)}`,
  },
};

function manifest() {
  const catalogs = [];
  for (const [key, c] of Object.entries(CONFIG)) {
    for (const mt of c.mediaTypes) {
      catalogs.push({ id: `${key}-${mt === 'tv' ? 'series' : 'movie'}`, type: mt === 'tv' ? 'series' : 'movie', name: c.name });
    }
  }
  for (const [key, c] of Object.entries(KIJKWAAR_PROVIDERS)) {
    for (const type of ['series', 'movie']) {
      catalogs.push({ id: `${key}-${type}`, type, name: c.name });
    }
  }
  return {
    id: 'tmdb-be-watch-catalog',
    version: '1.2.0',
    name: 'Belgian Streaming Catalog (TMDB)',
    description: 'VRT MAX, VTM GO, Streamz en Play via publieke TMDB- en KijkWaar-data. Deeplinks, geen streams.',
    types: ['series', 'movie'],
    resources: ['catalog', 'meta'],
    catalogs,
    idPrefixes: [...Object.keys(CONFIG), ...Object.keys(KIJKWAAR_PROVIDERS)],
  };
}

// ------------------------------------------------------------- kijkwaar

let kwCache = { at: 0, items: [] };

async function kijkwaarItems() {
  if (Date.now() - kwCache.at < 6 * 60 * 60 * 1000 && kwCache.items.length) {
    return kwCache.items;
  }
  const r = await fetch(KIJKWAAR_CATALOG_URL, { headers: { Accept: 'application/json' } });
  if (!r.ok) throw new Error(`KijkWaar catalog ${r.status}`);
  const raw = await r.json();
  const items = Array.isArray(raw) ? raw : raw.items || raw.titles || [];
  kwCache = { at: Date.now(), items };
  return items;
}

async function kijkwaarCatalog(providerKey, type) {
  const c = KIJKWAAR_PROVIDERS[providerKey];
  const items = await kijkwaarItems();
  return items
    .filter((it) => (it.providers || []).includes(providerKey))
    .filter((it) => {
      const t = (it.type || '').toLowerCase();
      const isMovie = t === 'film' || t === 'movie';
      const isSeries = t === 'serie' || t === 'series' || t === 'tv' || t === 'programma';
      return type === 'movie' ? isMovie : isSeries;
    })
    .slice(0, 200)
    .map((it) => ({
      id: `${providerKey}:${it.slugHint || it.title}`,
      type,
      name: it.title,
      poster: it.image || undefined,
      description: it.synopsis || undefined,
      website: it.url || c.searchLink(it.title),
    }));
}

async function tmdb(path, params = {}) {
  const url = new URL(TMDB + path);
  url.searchParams.set('api_key', process.env.TMDB_API_KEY || '');
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  const r = await fetch(url);
  if (!r.ok) throw new Error(`TMDB ${r.status}`);
  return r.json();
}

// ------------------------------------------------------------- handler

async function handle(req, res) {
  const url = new URL(req.url, 'https://x');
  const send = (data, status = 200) => {
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.end(JSON.stringify(data));
  };

  if (url.pathname === '/manifest.json') return send(manifest());

  let m = url.pathname.match(/^\/catalog\/(series|movie)\/(.+)\.json$/);
  if (m) {
    const [, type, id] = m;
    const providerKey = id.replace(/-(series|movie)$/, '');
    try {
      if (KIJKWAAR_PROVIDERS[providerKey]) {
        const metas = await kijkwaarCatalog(providerKey, type);
        // KijkWaar is de hoofdborn; TMDB alleen als noodplan bij leeg resultaat
        if (metas.length || !CONFIG[providerKey]) {
          return send({ metas });
        }
      }
      const c = CONFIG[providerKey];
      if (!c) return send({ metas: [] });
      if (!process.env.TMDB_API_KEY) return send({ metas: [], error: 'TMDB_API_KEY ontbreekt' }, 500);
      const mt = type === 'series' ? 'tv' : 'movie';
      const data = await tmdb(mt === 'tv' ? '/discover/tv' : '/discover/movie', {
        with_watch_providers: c.providerId,
        watch_region: 'BE',
        sort_by: 'popularity.desc',
        'vote_count.gte': 10,
        language: 'nl-BE',
        page: 1,
      });
      const metas = (data.results || []).slice(0, 100).map((item) => {
        const title = mt === 'tv' ? item.name : item.title;
        return {
          id: `${providerKey}:${item.id}`,
          type,
          name: title,
          poster: item.poster_path ? IMG + item.poster_path : undefined,
          description: item.overview,
          releaseInfo: (mt === 'tv' ? item.first_air_date : item.release_date) || '',
          website: c.searchLink(title),
        };
      });
      return send({ metas });
    } catch (e) {
      return send({ metas: [], error: String(e) }, 502);
    }
  }

  m = url.pathname.match(/^\/meta\/(series|movie)\/(.+)\.json$/);
  if (m) {
    const [, type, id] = m;
    const [prefix, key] = id.split(':');
    const c = CONFIG[prefix] || KIJKWAAR_PROVIDERS[prefix];
    if (!c) return send({ meta: null }, 404);
    try {
      if (!/^\d+$/.test(key || '')) {
        const items = await kijkwaarItems();
        const it = items.find((x) => (x.slugHint || x.title) === key || x.title === key);
        const title = it?.title || key;
        const link = it?.url || c.searchLink(title);
        return send({
          meta: {
            id, type, name: title,
            poster: it?.image || undefined,
            description: it?.synopsis || undefined,
            website: link,
            links: [{ name: `Kijk op ${c.name}`, category: 'Streaming', url: link }],
          },
        });
      }
      if (!process.env.TMDB_API_KEY) return send({ meta: null, error: 'TMDB_API_KEY ontbreekt' }, 500);
      const mt = type === 'series' ? 'tv' : 'movie';
      const item = await tmdb(`/${mt}/${key}`, { language: 'nl-BE' });
      const title = mt === 'tv' ? item.name : item.title;
      const link = c.searchLink(title);
      return send({
        meta: {
          id, type, name: title,
          poster: item.poster_path ? IMG + item.poster_path : undefined,
          background: item.backdrop_path ? 'https://image.tmdb.org/t/p/original' + item.backdrop_path : undefined,
          description: item.overview,
          releaseInfo: (mt === 'tv' ? item.first_air_date : item.release_date) || '',
          imdbRating: String(item.vote_average?.toFixed(1) ?? ''),
          website: link,
          links: [{ name: `Kijk op ${c.name}`, category: 'Streaming', url: link }],
        },
      });
    } catch (e) {
      return send({ meta: null, error: String(e) }, 502);
    }
  }

  send({ error: 'not found' }, 404);
}

// Vercel serverless entrypoint (geen Express nodig)
export default async function handler(req, res) {
  try {
    await handle(req, res);
  } catch (e) {
    res.statusCode = 500;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ error: String(e) }));
  }
}
