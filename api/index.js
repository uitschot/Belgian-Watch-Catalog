*
 * TMDB Belgian Watch Catalog — Nuvio/Stremio-compatible catalog addon
 * ------------------------------------------------------------------
 * Bouwt catalogi op basis van TMDB (The Movie Database), een publieke,
 * stabiele databron. Per dienst (VRT MAX, VTM GO, Play) vraagt de addon
 * via TMDB "discover" welke films/series bij die watch-provider in
 * België (watch_region=BE) beschikbaar zijn, met artwork en
 * beschrijvingen uit TMDB.
 *
 * Deeplinks: per titel een zoek-URL naar de officiële dienst, zodat je
 * met één klik in de juiste app/site terechtkomt. Geen streams, geen
 * login, geen scraping van de diensten zelf.
 *
 * SETUP:
 *   1. Maak een gratis TMDB-account en vraag een API key:
 *      https://www.themoviedb.org/settings/api
 *   2. In Vercel: Project > Settings > Environment Variables >
 *      TMDB_API_KEY = jouw key. Daarna herdeployen.
 *   3. manifest-URL toevoegen in Nuvio.
 *
 * LET OP: de TMDB watch-provider-IDs hieronder zijn de meest gebruikte
 * waarden maar moeten via één API-call geverifieerd worden:
 *   https://api.themoviedb.org/3/watch/providers/tv?watch_region=BE&api_key=KEY
 * Zoek in dat antwoord de provider_id van VRT MAX, VTM GO en Play en
 * pas CONFIG aan.
 */

const express = require('express');
const cors = require('cors');

const app = express();
app.use(cors());

const TMDB_API_KEY = process.env.TMDB_API_KEY; // zet in Vercel env vars
const TMDB = 'https://api.themoviedb.org/3';
const IMG = 'https://image.tmdb.org/t/p/w500';

// KijkWaar-catalogus (Streamz + Play). Zet in Vercel de env var
// KIJKWAAR_CATALOG_URL naar JOUW fork, bv.
//   https://JOUW-NAAM.github.io/kijkwaar/data/catalog.json
// Die file verschijnt daar na de workflow-aanpassing (zie uitleg).
const KIJKWAAR_CATALOG_URL =
  process.env.KIJKWAAR_CATALOG_URL ||
  'https://ferdau.github.io/kijkwaar/data/catalog.json';

// KijkWaar-providers: geen TMDB nodig, data komt uit de catalog.json.
const KIJKWAAR_PROVIDERS = {
  streamz: {
    name: 'Streamz',
    searchLink: (q) => `https://www.streamz.be/zoeken?q=${encodeURIComponent(q)}`,
  },
  play: {
    name: 'Play',
    searchLink: (q) => `https://www.play.be/zoeken?q=${encodeURIComponent(q)}`,
  },
};

// ---------------------------------------------------------------- config

const CONFIG = {
  vrtmax: {
    name: 'VRT MAX',
    // geverifieerd via /watch/providers/tv?watch_region=BE (dec 2026)
    providerId: 312,
    mediaTypes: ['tv'],
    searchLink: (q) => `https://www.vrt.be/vrtnu/zoeken/?q=${encodeURIComponent(q)}`,
  },
  vtmgo: {
    name: 'VTM GO',
    // geverifieerd via /watch/providers/tv?watch_region=BE (dec 2026)
    providerId: 1909,
    mediaTypes: ['tv', 'movie'],
    searchLink: (q) => `https://www.vtmgo.be/zoeken?q=${encodeURIComponent(q)}`,
  },
  // Play (play.be) ontbreekt nog in de TMDB-providerlijst voor BE;
  // check later opnieuw en voeg hier toe, bv.:
  // play: { name: 'Play', providerId: <id>, mediaTypes: ['tv','movie'],
  //   searchLink: (q) => `https://www.play.be/zoeken?q=${encodeURIComponent(q)}` },
};

// ---------------------------------------------------------------- manifest

function manifest() {
  const catalogs = [];
  for (const [key, c] of Object.entries(CONFIG)) {
    for (const mt of c.mediaTypes) {
      const type = mt === 'tv' ? 'series' : 'movie';
      catalogs.push({ id: `${key}-${type}`, type, name: `${c.name}` });
    }
  }
  // KijkWaar-providers (Streamz, Play): film- en serierijen
  for (const [key, c] of Object.entries(KIJKWAAR_PROVIDERS)) {
    for (const type of ['series', 'movie']) {
      catalogs.push({ id: `${key}-${type}`, type, name: `${c.name}` });
    }
  }
  return {
    id: 'tmdb-be-watch-catalog',
    version: '1.0.0',
    name: 'Belgian Streaming Catalog (TMDB)',
    description:
      'Wat staat er bij VRT MAX, VTM GO en Play in België? Catalogi via publieke TMDB-data, deeplinks naar de officiële diensten. Geen streams.',
    types: ['series', 'movie'],
    resources: ['catalog', 'meta'],
    catalogs,
    idPrefixes: [...Object.keys(CONFIG), ...Object.keys(KIJKWAAR_PROVIDERS)],
  };
}

app.get('/manifest.json', (req, res) => res.json(manifest()));

// ---------------------------------------------------------------- helpers

async function tmdb(path, params = {}) {
  const url = new URL(TMDB + path);
  url.searchParams.set('api_key', TMDB_API_KEY);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  const r = await fetch(url);
  if (!r.ok) throw new Error(`TMDB ${r.status}`);
  return r.json();
}

// ---------------------------------------------------------------- kijkwaar

// data/catalog.json-shape (KijkWaar): per item
// { title, type: 'film'|'serie'|..., providers: ['streamz', ...],
//   url, image, synopsis, ... }
// De mapper is defensief: werkt met een array óf een object met .items/.titles.

let kijkwaarCache = { at: 0, items: [] };

async function kijkwaarItems() {
  if (Date.now() - kijkwaarCache.at < 6 * 60 * 60 * 1000 && kijkwaarCache.items.length) {
    return kijkwaarCache.items;
  }
  const r = await fetch(KIJKWAAR_CATALOG_URL, { headers: { Accept: 'application/json' } });
  if (!r.ok) throw new Error(`KijkWaar catalog ${r.status}`);
  const raw = await r.json();
  const items = Array.isArray(raw) ? raw : raw.items || raw.titles || [];
  kijkwaarCache = { at: Date.now(), items };
  return items;
}

async function kijkwaarCatalog(providerKey, type) {
  const c = KIJKWAAR_PROVIDERS[providerKey];
  const items = await kijkwaarItems();
  return items
    .filter((it) => (it.providers || []).includes(providerKey))
    .filter((it) => {
      const t = (it.type || '').toLowerCase();
      const wantMovie = type === 'movie';
      const isMovie = t === 'film' || t === 'movie';
      const isSeries = t === 'serie' || t === 'series' || t === 'tv' || t === 'programma';
      return wantMovie ? isMovie : isSeries;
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

// ---------------------------------------------------------------- catalog

app.get('/catalog/:type/:id.json', async (req, res) => {
  if (!TMDB_API_KEY) return res.status(500).json({ metas: [], error: 'TMDB_API_KEY ontbreekt' });

  const { type, id } = req.params;
  const providerKey = id.replace(/-(series|movie)$/, '');

  // KijkWaar-routes (Streamz, Play)
  if (KIJKWAAR_PROVIDERS[providerKey]) {
    try {
      return res.json({ metas: await kijkwaarCatalog(providerKey, type) });
    } catch (e) {
      return res.status(502).json({ metas: [], error: String(e) });
    }
  }

  const c = CONFIG[providerKey];
  if (!c) return res.json({ metas: [] });

  const mt = type === 'series' ? 'tv' : 'movie';
  const endpoint = mt === 'tv' ? '/discover/tv' : '/discover/movie';

  try {
    const data = await tmdb(endpoint, {
      with_watch_providers: c.providerId,
      watch_region: 'BE',
      sort_by: 'popularity.desc',
      'vote_count.gte': 10,
      language: 'nl-BE',
      page: 1,
    });

    const metas = (data.results || []).slice(0, 100).map((item) => ({
      id: `${providerKey}:${item.id}`,
      type,
      name: mt === 'tv' ? item.name : item.title,
      poster: item.poster_path ? IMG + item.poster_path : undefined,
      description: item.overview,
      releaseInfo: (mt === 'tv' ? item.first_air_date : item.release_date) || '',
      website: c.searchLink(mt === 'tv' ? item.name : item.title),
    }));

    res.json({ metas });
  } catch (e) {
    res.status(502).json({ metas: [], error: String(e) });
  }
});

// ---------------------------------------------------------------- meta

app.get('/meta/:type/:id.json', async (req, res) => {
  if (!TMDB_API_KEY) return res.status(500).json({ meta: null });

  const { type, id } = req.params;
  const [prefix, tmdbId] = id.split(':');
  const c = CONFIG[prefix] || KIJKWAAR_PROVIDERS[prefix];
  if (!c) return res.status(404).json({ meta: null });

  const mt = type === 'series' ? 'tv' : 'movie';

  // KijkWaar-titel: geen TMDB-lookup, zoek het item in de cache
  if (KIJKWAAR_PROVIDERS[prefix] && !CONFIG[prefix]) {
    try {
      const items = await kijkwaarItems();
      const it = items.find(
        (x) => (x.slugHint || x.title) === tmdbId || x.title === tmdbId
      );
      const title = it?.title || tmdbId;
      return res.json({
        meta: {
          id,
          type,
          name: title,
          poster: it?.image || undefined,
          description: it?.synopsis || undefined,
          website: it?.url || c.searchLink(title),
        },
      });
    } catch (e) {
      return res.status(502).json({ meta: null, error: String(e) });
    }
  }

  try {
    const item = await tmdb(`/${mt}/${tmdbId}`, { language: 'nl-BE' });
    const title = mt === 'tv' ? item.name : item.title;
    res.json({
      meta: {
        id,
        type,
        name: title,
        poster: item.poster_path ? IMG + item.poster_path : undefined,
        background: item.backdrop_path ? 'https://image.tmdb.org/t/p/original' + item.backdrop_path : undefined,
        description: item.overview,
        releaseInfo: (mt === 'tv' ? item.first_air_date : item.release_date) || '',
        imdbRating: String(item.vote_average?.toFixed(1) ?? ''),
        website: c.searchLink(title),
      },
    });
  } catch (e) {
    res.status(502).json({ meta: null, error: String(e) });
  }
});

// Geen stream-resource: afspelen gebeurt in de officiële app/site.

// Vercel serverless entrypoint
module.exports = app;
