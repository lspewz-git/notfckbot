/**
 * How many episodes of each tracked series aired in each month, and how long they ran, for the
 * chats' statistics (src/chat-stats.js). Filled once per series from every season's episode list;
 * after that the update check looks again at a season that has a new episode (one request).
 *
 * JSON keeps the catalog's monthly counts plus overrides for Russia's chat time zones. Each uses
 * "2026-03:2=4/180,3=1/45;2026-04:3=3/135"; legacy plain counts stay readable until rebuilt.
 */
const { Series } = require('../db');
const { getSeasonDetails, titleFacts } = require('../api/tmdb');
const { backfillSeries } = require('./series-backfill');
const { ZONES, zoneOf } = require('../quiet');

/** Monthly counts for a chat zone, or the catalog's original dates when no zone is requested. */
function parseAired(value, zone = null) {
    if (value?.startsWith('{')) {
        const saved = JSON.parse(value);
        value = saved.zones[zone] ?? saved.catalog;
    }
    const byMonth = new Map();
    for (const part of (value || '').split(';')) {
        const [month, seasons = ''] = part.split(':');
        if (!/^\d{4}-\d{2}$/.test(month)) continue;
        const bySeason = new Map();
        for (const item of seasons.split(',')) {
            const match = /^(\d+)=(\d+)\/(\d+)$/.exec(item);
            if (match) bySeason.set(Number(match[1]), { count: Number(match[2]), minutes: Number(match[3]) });
        }
        if (bySeason.size) byMonth.set(month, bySeason);
    }
    return byMonth;
}

/** The reverse of parseAired: months and seasons sorted. */
function formatAired(byMonth) {
    return [...byMonth.keys()]
        .sort()
        .filter((month) => byMonth.get(month).size)
        .map((month) => {
            const bySeason = byMonth.get(month);
            const seasons = [...bySeason.keys()].sort((a, b) => a - b);
            return `${month}:${seasons.map((n) => `${n}=${bySeason.get(n).count}/${bySeason.get(n).minutes}`).join(',')}`;
        })
        .join(';');
}

/**
 * A season's aired episodes by month: { "2026-03" → { count, minutes } }. An episode without a
 * runtime counts the series' usual length (`runtime`), or nothing when that is unknown too.
 */
function seasonMonths(season, runtime, now = new Date(), zone = null) {
    const byMonth = new Map();
    const monthOf = zone
        ? new Intl.DateTimeFormat('en-CA', { timeZone: zoneOf(zone).id, year: 'numeric', month: '2-digit' })
        : null;
    for (const episode of (season && season.episodes) || []) {
        const date = episode.air_date && new Date(episode.air_date);
        if (!date || isNaN(date.getTime()) || (episode.out_at != null ? episode.out_at > now.getTime() : date > now))
            continue;
        const month =
            monthOf && episode.air_at != null ? monthOf.format(new Date(episode.air_at)) : episode.air_date.slice(0, 7);
        const total = byMonth.get(month) || { count: 0, minutes: 0 };
        total.count += 1;
        total.minutes += Number(episode.runtime) || runtime || 0;
        byMonth.set(month, total);
    }
    return byMonth;
}

/** Puts one season's months in place of what was stored for it. */
function replaceSeason(byMonth, seasonNumber, months) {
    for (const bySeason of byMonth.values()) bySeason.delete(seasonNumber);
    for (const [month, total] of months) {
        if (!byMonth.has(month)) byMonth.set(month, new Map());
        byMonth.get(month).set(seasonNumber, total);
    }
}

/** The season to read again: the one whose latest aired episode isn't the one stored yet. */
function seasonsToRescan(series, details) {
    const last = details && details.last_episode_to_air;
    if (!last || !last.season_number) return [];
    const moved = last.season_number !== series.last_season || last.episode_number !== series.last_episode;
    // Notification progress may already be saved when a statistics fetch fails. Retry that gap.
    const counted = [...parseAired(series.aired_episodes).values()].reduce(
        (sum, seasons) => sum + (seasons.get(last.season_number)?.count || 0),
        0
    );
    const behind = series.aired_episodes != null && counted < last.episode_number;
    return moved || behind ? [last.season_number] : [];
}

/**
 * Brings a series' aired episodes up to date. The first time, every season (no specials);
 * afterwards only `seasons`, those with a new episode. A failed scan leaves the column as it was.
 * @param {{ tmdb_id: string, aired_episodes: string | null, runtime?: number | null, update: Function }} series
 * @param {object} details TMDB series details
 * @param {number[]} [seasons]
 */
async function ensureAiredEpisodes(series, details, seasons = [], now = new Date()) {
    const first = !series.aired_episodes?.startsWith('{');
    const savedCounts = new Map();
    if (first) {
        for (const bySeason of parseAired(series.aired_episodes).values()) {
            for (const [number, total] of bySeason)
                savedCounts.set(number, (savedCounts.get(number) || 0) + total.count);
        }
    }
    const todo = first
        ? (details.seasons || []).filter((s) => s.season_number && s.episode_count).map((s) => s.season_number)
        : [...new Set(seasons)].filter(Boolean);
    if ([...savedCounts.keys()].some((number) => !todo.includes(number)))
        throw new Error('Catalog season coverage incomplete; keeping stored history');
    if (!todo.length && !first) return;
    const numericId = String(series.tmdb_id).replace('tv_', '');
    const runtime = series.runtime || titleFacts(details, 'tv').runtime;
    const byMonth = first ? new Map() : parseAired(series.aired_episodes);
    const byZone = new Map(ZONES.map(({ id }) => [id, first ? new Map() : parseAired(series.aired_episodes, id)]));
    for (const number of todo) {
        const season = await getSeasonDetails(numericId, number);
        replaceSeason(byMonth, number, seasonMonths(season, runtime, now));
        for (const [zone, months] of byZone) {
            replaceSeason(months, number, seasonMonths(season, runtime, now, zone));
        }
    }
    if (
        [...savedCounts].some(
            ([number, count]) =>
                [...byMonth.values()].reduce((sum, bySeason) => sum + (bySeason.get(number)?.count || 0), 0) < count
        )
    )
        throw new Error('Catalog episode coverage incomplete; keeping stored history');
    const catalog = formatAired(byMonth);
    const zones = Object.fromEntries(
        [...byZone].map(([zone, months]) => [zone, formatAired(months)]).filter(([, value]) => value !== catalog)
    );
    const value = JSON.stringify({ catalog, zones });
    if (value !== series.aired_episodes) await series.update({ aired_episodes: value });
}

/**
 * After a start, in the background, for every series that hasn't had one: the full scan, and
 * what the series is (genres, channel) when that isn't stored yet. About one request per season.
 */
async function backfillAiredEpisodes() {
    const pending = (await Series.findAll()).filter((series) => !series.aired_episodes?.startsWith('{'));
    await backfillSeries(pending, '[Stats] Aired episodes', async (series, details) => {
        if (!series.genres) await series.update(titleFacts(details, 'tv'));
        await ensureAiredEpisodes(series, details);
    });
}

module.exports = { ensureAiredEpisodes, seasonsToRescan, backfillAiredEpisodes, parseAired, formatAired, seasonMonths };
