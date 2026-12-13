/**
 * Fills the TMDB details cache in the background after a start. The cache lives in memory,
 * so every restart (a deploy, a crash) empties it, and until the next update check (up to
 * UPDATE_INTERVAL_HOURS away) each card the panel opens would wait for TMDB through the proxy.
 *
 * One title at a time: a burst of parallel requests through the proxy would hold up the bot's
 * own TMDB calls (searches, cards) that arrive meanwhile. An update check starting at the same
 * moment is no problem: concurrent requests for a title share one fetch (see tmdb.js).
 */
const { Series, Watchlist } = require('./db');
const { getDetailsCached, getPanelText } = require('./api/tmdb');
const { warmSeasons } = require('./calendar');
const { findKinopoiskId } = require('./api/kinopoisk');
const tvmaze = require('./api/tvmaze');
const { log } = require('./log');

/** Every title the panel can show a card for: the tracked series (rows) and the films on any list. */
async function trackedTitles() {
    const [series, films] = await Promise.all([
        Series.findAll(),
        Watchlist.findAll({ attributes: ['tmdb_id'], group: ['tmdb_id'] })
    ]);
    const rows = new Map(series.map((row) => [row.tmdb_id, row]));
    for (const row of series) require('./api/series-data').seed(row);
    return { ids: [...new Set([...series, ...films].map((row) => row.tmdb_id))], rows };
}

async function warmDetailsCache() {
    const started = Date.now();
    const { ids, rows } = await trackedTitles();
    // One background lane for panel translations, independent of the bot's factual cache.
    warmPanelText(ids).catch((err) => log.warn('[Cache] Panel warm-up: ' + err.message));
    let failed = 0;
    for (const tmdbId of ids) {
        const [mediaType, numericId] = String(tmdbId).split('_');
        if (!numericId) continue;
        try {
            const details = await getDetailsCached(numericId, mediaType);
            // Films keep no Kinopoisk ID in the database (series do): find it now, so the
            // History page links straight to their pages from the first view
            if (mediaType === 'movie') await findKinopoiskId(tmdbId, details.imdb_id);
            // The calendars (the panel's list, the bot's 📅 week and month) read episode dates
            // from the seasons: the first view after a start shouldn't wait for TMDB
            if (mediaType === 'tv' && rows.has(tmdbId)) {
                await warmSeasons(rows.get(tmdbId), details).catch(() => {});
                // And TVmaze's air times for those dates: queued, paced, in the background
                if (!details.tvmaze_primary) tvmaze.warm(tmdbId, tvmaze.externalsOf(details));
            }
        } catch {
            // Already logged by tmdb.js; that card will just ask TMDB when opened
            failed += 1;
        }
    }
    const seconds = Math.round((Date.now() - started) / 1000);
    log.info(
        `[Cache] Warmed TMDB details for ${ids.length - failed} of ${ids.length} titles in ${seconds} s` +
            (failed ? ` (${failed} failed)` : '')
    );
}

async function warmPanelText(ids) {
    let filled = 0;
    for (const key of ids) {
        const [kind, id] = String(key).split('_');
        if (!/^(movie|tv)_[1-9]\d{0,9}$/.test(key)) continue;
        for (const lang of ['ru-RU', 'en-US']) {
            if (await getPanelText(id, kind, lang).catch(() => null)) filled++;
        }
    }
    log.info('[Cache] Panel translations ready: ' + filled);
}

module.exports = { warmDetailsCache };
