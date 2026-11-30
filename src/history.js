/**
 * The release history: seasons with >70% of their episodes out in a year and the films that
 * came out, each with its genres and Kinopoisk link. For the whole database (the admin panel) or
 * for one chat's subscriptions and watchlist (the bot). For the bot also the year ahead: what
 * TMDB already lists for it.
 */
const { Series, Subscription, Watchlist } = require('./db');
const { getDetailsCached, peekDetails } = require('./api/tmdb');
const { knownKinopoiskId } = require('./api/kinopoisk');
const { getWatchLinks } = require('./constants');
const { parseSeasons, airedYear } = require('./cron/release-seasons');
const { periodItems } = require('./calendar');
const { releaseDate, onlineDate } = require('./film-release');

// Enough to tell a drama from a cartoon; TMDB lists the main genre first
const GENRES_SHOWN = 2;
// The history covers this year and the two before it: what was missed lately, not a show's
// whole run (a series on air since 1999 would otherwise bring 27 years of buttons)
const YEARS_KEPT = 3;

const byTitle = (a, b) => a.title.localeCompare(b.title, 'ru');

// The update check keeps the details cached; when TMDB is down and the cache has expired, the
// list comes without genres rather than after TMDB's 15-second timeout
const GENRES_WAIT_MS = 3000;

/** The promise, or a rejection once TMDB has kept us waiting GENRES_WAIT_MS. */
async function soon(promise) {
    let timer;
    try {
        return await Promise.race([
            promise,
            new Promise((_, reject) => {
                timer = setTimeout(() => reject(new Error('TMDB is slow')), GENRES_WAIT_MS);
            })
        ]);
    } finally {
        clearTimeout(timer);
    }
}

/** Genres and season dates from the same cached details request; empty if TMDB doesn't answer. */
async function metadataOf(numericId, type) {
    try {
        const details = await soon(getDetailsCached(numericId, type));
        return { genres: (details.genres || []).slice(0, GENRES_SHOWN).map((g) => g.name.toLowerCase()), details };
    } catch {
        return { genres: [], details: null };
    }
}

/** A list entry: what the panel and the bot show for one title. */
async function entry({
    tmdbId,
    title,
    kinopoiskId,
    seasons,
    poster = null,
    date = null,
    ruPremiere = null,
    ruDigital = null,
    ruServices = null,
    releaseCountries = [],
    digitalDate = null,
    digitalCountry = null,
    listId = null,
    networks = ''
}) {
    const [type, numericId] = tmdbId.split('_');
    const mediaType = type === 'tv' ? 'tv' : 'movie';
    const { genres, details } = await metadataOf(numericId, mediaType);
    const id = kinopoiskId || knownKinopoiskId(tmdbId, peekDetails(numericId, mediaType)?.imdb_id || null);
    const links = getWatchLinks({ title, kinopoiskId: id, mediaType });
    const link = links.find((l) => l.kind === 'info');
    const ru = { premiere: ruPremiere, digital: ruDigital };
    const release = details && mediaType === 'movie' ? releaseDate(details, ru) : null;
    const digital = details && mediaType === 'movie' ? onlineDate(details, ru) : null;
    return {
        tmdbId,
        ...(listId != null ? { listId } : {}),
        title,
        overview: details?.overview || '',
        rating: details?.vote_average || null,
        ratingSource:
            details?.rating_source === 'tvmaze' ? 'TVmaze' : details?.rating_source === 'unknown' ? 'Catalog' : 'TMDB',
        source:
            mediaType === 'tv' && details?.data_source === 'tvmaze' && details.source_url
                ? { label: 'TVmaze', url: details.source_url }
                : null,
        status: details?.status || null,
        seasonCount: details?.number_of_seasons || null,
        dates:
            mediaType === 'movie'
                ? {
                      release: date || release?.date || null,
                      releaseCountries: release?.date === date ? release.countries : releaseCountries,
                      digital: digital?.date || digitalDate || null,
                      digitalCountry: digital?.country || digitalCountry || null,
                      ruPremiere,
                      ruDigital,
                      ruServices
                  }
                : null,
        ...(seasons
            ? {
                  seasons,
                  seasonPremieres: seasons.map((season) => ({
                      season,
                      date: details?.seasons?.find((s) => s.season_number === season)?.air_date || null
                  }))
              }
            : {}),
        genres,
        kinopoiskUrl: link.url,
        links,
        poster,
        date,
        ruPremiere,
        ruDigital,
        networks
    };
}

/**
 * @param {{ chatId?: number | string | null, year?: number | null, now?: Date }} [options]
 *   chatId: one chat's titles only; year: which year (default: the latest one with releases).
 *   Only the last YEARS_KEPT years count.
 * @returns {Promise<{ years: number[], year: number | null, series: object[], films: object[] }>}
 *   years newest first; series and films sorted by title; a serial also has `seasons`
 */
async function releaseHistory({ chatId = null, year = null, now = new Date() } = {}) {
    const seriesRows = chatId
        ? (await Subscription.findAll({ where: { chatId }, include: [{ model: Series }] }))
              .map((s) => s.Series)
              .filter(Boolean)
        : await Series.findAll();
    const filmRows = await Watchlist.findAll({ where: chatId ? { chatId } : {} });

    // One film per title, whichever chats have it; a film counts in the year it came out
    const films = new Map();
    for (const f of filmRows) {
        if (f.release_status ? f.release_status !== 'Released' : !f.notified) continue;
        const filmYear = airedYear(f.premiere_digital, now);
        if (filmYear && !films.has(f.tmdb_id))
            films.set(f.tmdb_id, {
                tmdbId: f.tmdb_id,
                ...(chatId ? { listId: f.id } : {}),
                title: f.title,
                year: filmYear,
                poster: f.poster_url || null,
                date: f.premiere_digital,
                ruPremiere: f.ru_premiere,
                ruDigital: f.ru_digital,
                ruServices: f.ru_services,
                releaseCountries: f.release_countries
                    ? f.release_countries.split(',')
                    : [f.cinema_country].filter(Boolean),
                digitalDate: f.online_estimate ? null : f.online_date || f.digital_date,
                digitalCountry: f.digital_country
            });
    }
    const series = seriesRows.map((s) => ({
        tmdbId: s.tmdb_id,
        title: s.title,
        kinopoiskId: s.kinopoisk_id,
        poster: s.poster_url || null,
        networks: s.networks || '',
        byYear: parseSeasons(s.release_seasons)
    }));

    const oldest = now.getUTCFullYear() - (YEARS_KEPT - 1);
    const years = [
        ...new Set([...series.flatMap((s) => [...s.byYear.keys()]), ...[...films.values()].map((f) => f.year)])
    ]
        .filter((y) => y >= oldest)
        .sort((a, b) => b - a);
    const shown = years.includes(Number(year)) ? Number(year) : (years[0] ?? null);

    const [seriesOut, filmsOut] = await Promise.all([
        // A serial with the seasons that passed the majority threshold for that year
        Promise.all(
            series
                .filter((s) => shown !== null && s.byYear.has(shown))
                .map((s) => entry({ ...s, seasons: s.byYear.get(shown) }))
        ),
        Promise.all([...films.values()].filter((f) => shown !== null && f.year === shown).map(entry))
    ]);
    return { years, year: shown, series: seriesOut.sort(byTitle), films: filmsOut.sort(byTitle) };
}

/**
 * What is still to come in a year for one chat (from `from`, by default the year's start): the
 * series with episodes or a season announced in it (with those seasons) and the films whose
 * digital premiere falls in it. Episode dates from TMDB's season lists (src/calendar.js); a season
 * TMDB dates but has no episodes for yet counts by its date.
 * @param {{ chatId: number | string, year: number, from?: string }} options from: "YYYY-MM-DD"
 * @returns {Promise<{ series: object[], films: object[], failed: number }>} failed: series TMDB
 *   didn't answer for
 */
async function upcomingHistory({ chatId, year, from = `${year}-01-01` }) {
    const to = `${year}-12-31`;
    const inYear = (date) => Boolean(date) && String(date).slice(0, 10) >= from && String(date).slice(0, 10) <= to;
    const [{ items, failed }, subs] = await Promise.all([
        periodItems(chatId, from, to, { filmsByRelease: true }),
        Subscription.findAll({ where: { chatId }, include: [{ model: Series }] })
    ]);

    const seasons = new Map();
    const addSeason = (tmdbId, season) => {
        if (!seasons.has(tmdbId)) seasons.set(tmdbId, new Set());
        if (season) seasons.get(tmdbId).add(season);
    };
    for (const item of items) if (item.kind === 'tv') addSeason(item.tmdbId, item.season);
    const seriesRows = subs.map((s) => s.Series).filter(Boolean);
    await Promise.all(
        seriesRows.map(async (s) => {
            if (inYear(s.next_episode_date)) addSeason(s.tmdb_id, s.next_episode_season);
            const details = await soon(getDetailsCached(s.tmdb_id.replace('tv_', ''), 'tv')).catch(() => null);
            for (const season of (details && details.seasons) || []) {
                if (season.season_number > 0 && inYear(season.air_date)) addSeason(s.tmdb_id, season.season_number);
            }
        })
    );

    const films = new Map();
    for (const item of items) if (item.kind === 'movie') films.set(item.tmdbId, item);
    const [seriesOut, filmsOut] = await Promise.all([
        Promise.all(
            seriesRows
                .filter((s, i, all) => seasons.has(s.tmdb_id) && all.findIndex((o) => o.tmdb_id === s.tmdb_id) === i)
                .map((s) =>
                    entry({
                        tmdbId: s.tmdb_id,
                        title: s.title,
                        kinopoiskId: s.kinopoisk_id,
                        seasons: [...seasons.get(s.tmdb_id)].sort((a, b) => a - b)
                    })
                )
        ),
        Promise.all([...films.values()].map((f) => entry({ tmdbId: f.tmdbId, title: f.title })))
    ]);
    return { series: seriesOut.sort(byTitle), films: filmsOut.sort(byTitle), failed };
}

module.exports = { releaseHistory, upcomingHistory };
