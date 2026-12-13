/**
 * The release history: seasons with >70% of their episodes out in a year and the films that
 * came out, each with its genres and Kinopoisk link. For the whole database (the admin panel) or
 * for one chat's subscriptions and watchlist (the bot). For the bot also the year ahead: what
 * TMDB already lists for it.
 */
const { Series, Watchlist } = require('./db');
const { getDetailsCached, peekDetails } = require('./api/tmdb');
const { knownKinopoiskId } = require('./api/kinopoisk');
const { getWatchLinks } = require('./constants');
const { parseSeasons, airedYear } = require('./cron/release-seasons');
const { periodItems, todayIn, chatTitles, inBatches } = require('./calendar');
const { releaseDate, onlineDate, confirmedRelease } = require('./film-release');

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
async function soon(promise, waitMs) {
    let timer;
    try {
        return await Promise.race([
            promise,
            new Promise((_, reject) => {
                timer = setTimeout(() => reject(new Error('TMDB is slow')), waitMs);
            })
        ]);
    } finally {
        clearTimeout(timer);
    }
}

/** Genres and season dates from the same cached details request; empty if TMDB doesn't answer. */
async function metadataOf(numericId, type, cached, deadline) {
    try {
        const waitMs = deadline == null ? GENRES_WAIT_MS : deadline - Date.now();
        const details =
            cached !== undefined
                ? cached
                : waitMs > 0
                  ? await soon(getDetailsCached(numericId, type), waitMs)
                  : peekDetails(numericId, type);
        return { genres: (details?.genres || []).slice(0, GENRES_SHOWN).map((g) => g.name.toLowerCase()), details };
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
    cached,
    deadline,
    networks = ''
}) {
    const [type, numericId] = tmdbId.split('_');
    const mediaType = type === 'tv' ? 'tv' : 'movie';
    const { genres, details } = await metadataOf(numericId, mediaType, cached, deadline);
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
 * @param {{ chatId?: number | string | null, year?: number | null, now?: Date, timezone?: string, titles?: object }} [options]
 *   chatId: one chat's titles only; year: which year (default: the latest one with releases).
 *   Only the last YEARS_KEPT years count.
 * @returns {Promise<{ years: number[], year: number | null, series: object[], films: object[] }>}
 *   years newest first; series and films sorted by title; a serial also has `seasons`
 */
async function releaseHistory({ chatId = null, year = null, now = new Date(), timezone, titles } = {}) {
    const { series: seriesRows, films: filmRows } = chatId
        ? titles || (await chatTitles(chatId))
        : await Promise.all([Series.findAll(), Watchlist.findAll({ where: {} })]).then(([series, films]) => ({
              series,
              films
          }));
    // A date-only release belongs to the chat's day. Global admin history stays on UTC.
    const cutoff = chatId ? new Date(todayIn(timezone, now) + 'T00:00:00Z') : now;

    // One film per title, whichever chats have it; a film counts in the year it came out
    const films = new Map();
    for (const f of filmRows) {
        if (!confirmedRelease(f)) continue;
        const filmYear = airedYear(f.premiere_digital, cutoff);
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

    const oldest = cutoff.getUTCFullYear() - (YEARS_KEPT - 1);
    const years = [
        ...new Set([...series.flatMap((s) => [...s.byYear.keys()]), ...[...films.values()].map((f) => f.year)])
    ]
        .filter((y) => y >= oldest)
        .sort((a, b) => b - a);
    const shown = years.includes(Number(year)) ? Number(year) : (years[0] ?? null);

    const deadline = Date.now() + GENRES_WAIT_MS;
    const selected = series
        .filter((s) => shown !== null && s.byYear.has(shown))
        .map((s) => ({ ...s, seasons: s.byYear.get(shown) }));
    const movies = [...films.values()].filter((f) => shown !== null && f.year === shown);
    const rows = await inBatches([...selected, ...movies], (row) => entry({ ...row, deadline }));
    const seriesOut = rows.slice(0, selected.length),
        filmsOut = rows.slice(selected.length);
    return { years, year: shown, series: seriesOut.sort(byTitle), films: filmsOut.sort(byTitle) };
}

/**
 * What is still to come in a year for one chat (from `from`, by default the year's start): the
 * series with episodes or a season announced in it (with those seasons) and the films whose
 * main release falls in it. Episode dates from TMDB's season lists (src/calendar.js); a season
 * TMDB dates but has no episodes for yet counts by its date.
 * @param {{ chatId: number | string, year: number, from?: string, timezone?: string, titles?: object }} options from: "YYYY-MM-DD"
 * @returns {Promise<{ series: object[], films: object[], failed: number }>} failed: series TMDB
 *   didn't answer for
 */
async function upcomingHistory({ chatId, timezone, year, from = `${year}-01-01`, titles }) {
    const to = `${year}-12-31`;
    const inYear = (date) => Boolean(date) && String(date).slice(0, 10) >= from && String(date).slice(0, 10) <= to;
    titles ||= await chatTitles(chatId);
    const catalog = new Map();
    const { items, failed } = await periodItems(chatId, from, to, { titles, local: { chat: { timezone }, catalog } });

    const seasons = new Map();
    const addSeason = (tmdbId, season) => {
        if (!seasons.has(tmdbId)) seasons.set(tmdbId, new Set());
        if (season) seasons.get(tmdbId).add(season);
    };
    for (const item of items) if (item.kind === 'tv') addSeason(item.tmdbId, item.season);
    // A dated episode already had its day converted by the calendar. Only fall back
    // to the raw season or next-episode date if no matching episode was listed.
    const seriesRows = new Map();
    for (const s of titles.series) {
        seriesRows.set(s.tmdb_id, s);
        const info = catalog.get(s.tmdb_id);
        const announced = (season, date) => {
            if (season > 0 && inYear(date) && !info?.dated.has(season + ':' + date)) addSeason(s.tmdb_id, season);
        };
        // The stored next date may already be in Moscow time. Prefer the matched episode.
        if (!info?.hasNext) announced(s.next_episode_season, s.next_episode_date);
        for (const season of info?.details?.seasons || []) announced(season.season_number, season.air_date);
    }
    const films = items.filter((item) => item.kind === 'movie');
    const deadline = Date.now() + GENRES_WAIT_MS;
    const [seriesOut, filmsOut] = await Promise.all([
        inBatches([...seasons], ([tmdbId, numbers]) => {
            const s = seriesRows.get(tmdbId);
            return entry({
                tmdbId,
                title: s.title,
                kinopoiskId: s.kinopoisk_id,
                cached: catalog.get(tmdbId)?.details ?? null,
                seasons: [...numbers].sort((a, b) => a - b)
            });
        }),
        inBatches(films, (f) => entry({ tmdbId: f.tmdbId, title: f.title, deadline }))
    ]);
    return { series: seriesOut.sort(byTitle), films: filmsOut.sort(byTitle), failed };
}

module.exports = { releaseHistory, upcomingHistory };
