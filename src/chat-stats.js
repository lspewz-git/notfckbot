/**
 * One chat's statistics over a period (a year, a month, everything), for the panel and the year's
 * recap cards: what it follows, what came out of it in the period (episodes by month, films),
 * what it is into (genres, channels, countries), the notifications it got and how it uses the bot.
 *
 * computeStats() is the arithmetic on plain rows, so tests need no database; loadChatStats()
 * reads the rows. Days are the chat's own (its time zone), as "YYYY-MM-DD" strings.
 */
const { Op, fn, col } = require('sequelize');
const { Chat, Series, Subscription, Watchlist, ChatEvent } = require('./db');
const events = require('./chat-events');
const history = require('./chat-history');
const { todayIn } = require('./calendar');
const { DEFAULT_ZONE } = require('./quiet');
const { isFinishedStatus } = require('./constants');
const { parseAired } = require('./cron/aired-episodes');

const TOP = 5;
const DAY_MS = 24 * 60 * 60 * 1000;
// The bot added, removed, blocked or started in the chat (src/bot-status.js): the latest few
const BOT_KINDS = ['bot_on', 'bot_off'];
const BOT_HISTORY = 5;

const inPeriod = (day, { from, to }) => Boolean(day) && day >= from && day <= to;
const monthInPeriod = (month, { from, to }) => month >= from.slice(0, 7) && month <= to.slice(0, 7);
const split = (value, by) =>
    String(value || '')
        .split(by)
        .map((s) => s.trim())
        .filter(Boolean);

/** { name: n } → [{ name, n }], most first, then by name; the first `limit`. */
function ranked(counts, limit = TOP) {
    return Object.entries(counts)
        .map(([name, n]) => ({ name, n }))
        .sort((a, b) => b.n - a.n || a.name.localeCompare(b.name))
        .slice(0, limit);
}

function add(counts, key, n = 1) {
    if (key) counts[key] = (counts[key] || 0) + n;
}

/**
 * Who in the chat did what, from the events that name a member (the bot's buttons and the account
 * pages; the notifications name nobody, and the panel's changes name the admin, not a member): who
 * added the most series and films, who used the bot the most. A member is one Telegram id, under the latest name seen, so a new @username
 * doesn't split them in two.
 */
function membersOf(chatEvents) {
    const people = new Map();
    for (const e of chatEvents) {
        if (!e.userId || e.source === 'panel') continue;
        const id = String(e.userId);
        const person = people.get(id) || { name: id, series: 0, films: 0, used: 0 };
        if (e.userName) person.name = e.userName;
        if (e.kind === 'subscribed') person.series += 1;
        else if (e.kind === 'film_added') person.films += 1;
        else if (e.kind === 'used') person.used += 1;
        people.set(id, person);
    }
    const all = [...people.values()];
    const byName = (a, b) => a.name.localeCompare(b.name);
    const added = all
        .map(({ name, series, films }) => ({ name, series, films, n: series + films }))
        .filter((p) => p.n)
        .sort((a, b) => b.n - a.n || byName(a, b))
        .slice(0, TOP);
    return {
        added,
        // The first of `added` added clearly the most: the panel's ★ and the caption's line
        leader: Boolean(leader({ added })),
        used: all
            .filter((p) => p.used)
            .map(({ name, used }) => ({ name, n: used }))
            .sort((a, b) => b.n - a.n || byName(a, b))
            .slice(0, TOP)
    };
}

/** The member who added clearly the most: at least 3 and more than anyone else; else null. */
function leader(members) {
    const [first, second] = (members && members.added) || [];
    return first && first.n >= 3 && (!second || second.n < first.n) ? first : null;
}

/** The selected main Release, shared with the calendar and release notifications. */
function filmDay(film) {
    return film.cinema_date || film.premiere_digital || undefined;
}

/** Latest facts and earliest addition, once per film, including legacy duplicate rows. */
function uniqueFilms(rows) {
    const titles = new Map();
    for (const film of [...rows].sort(
        (a, b) =>
            new Date(a.updatedAt || a.createdAt || 0).getTime() - new Date(b.updatedAt || b.createdAt || 0).getTime() ||
            (Number(a.id) || 0) - (Number(b.id) || 0)
    )) {
        const previous = titles.get(film.tmdb_id);
        const createdAt =
            previous?.createdAt && (!film.createdAt || new Date(previous.createdAt) < new Date(film.createdAt))
                ? previous.createdAt
                : film.createdAt;
        titles.set(film.tmdb_id, { ...film, createdAt });
    }
    return [...titles.values()];
}

/**
 * The statistics. `series`: the chat's subscriptions, each a Series row with `mode` and
 * `subscribedAt`; `films`: its watchlist rows; `events`: its ChatEvent rows (any period, the
 * rest are skipped); `followers`: tmdb_id → how many chats follow it, for the rare finds;
 * `firstEvent`: when the chat's earliest event was recorded, when `events` holds only the period's.
 * @param {{ chat: { id: any, timezone?: string }, series: object[], films: object[], events: object[],
 *   followers?: Map<string, number> }} data
 * @param {{ from: string, to: string }} period inclusive days
 */
function computeStats(
    { chat, series, films: filmRows, events: chatEvents, followers = new Map(), firstEvent },
    period,
    now = new Date()
) {
    const zone = (chat && chat.timezone) || DEFAULT_ZONE;
    const dayOf = (date) => (date ? todayIn(zone, new Date(date)) : null);
    const today = todayIn(zone, now);
    const currentSeries = series;
    const currentFilms = uniqueFilms(filmRows);
    const currentFilmIds = new Set(currentFilms.map((f) => f.tmdb_id));
    const removed = history.removedTitles(chatEvents, period, zone);
    const memberships = [
        ...new Map(
            [...removed.series, ...series].map((s) => [s.subscriptionId || `${s.tmdb_id}:${s.subscribedAt}`, s])
        ).values()
    ];
    series = [...new Map([...removed.series, ...series].map((s) => [s.tmdb_id, s])).values()];
    filmRows = [
        ...new Map([...removed.films, ...filmRows].map((f) => [f.id || `${f.tmdb_id}:${f.createdAt}`, f])).values()
    ];
    const legacyReleased = new Set(filmRows.filter((film) => film.notified).map((film) => film.tmdb_id));
    const films = uniqueFilms(filmRows);
    const aheadUntil = `${Number(period.to.slice(0, 4)) + 1}-12-31`;
    const coming = (day) => Boolean(day) && day > period.to && day <= aheadUntil;

    // Episodes out in the period, from each series' months
    const byMonth = {};
    const perSeries = [];
    const seasons = new Set();
    const genres = {};
    const networks = {};
    const countries = {};
    const active = [];
    for (const s of series) {
        let count = 0;
        let minutes = 0;
        let lastMonth = null;
        for (const [month, bySeason] of parseAired(s.aired_episodes, zone)) {
            lastMonth = month;
            if (!monthInPeriod(month, period)) continue;
            for (const [season, total] of bySeason) {
                seasons.add(`${s.tmdb_id}:${season}`);
                count += total.count;
                minutes += total.minutes;
                const m = (byMonth[month] = byMonth[month] || { count: 0, minutes: 0 });
                m.count += total.count;
                m.minutes += total.minutes;
            }
        }
        if (!count) continue;
        perSeries.push({
            tmdb_id: s.tmdb_id,
            title: s.title,
            count,
            minutes,
            lastMonth,
            status: s.status,
            poster_url: s.poster_url || null
        });
        active.push({
            title: s.title,
            kind: 'series',
            rating: s.rating || null,
            rating_source: s.rating_source || (s.episode_source === 'tvmaze' ? 'unknown' : 'tmdb'),
            tmdb_id: s.tmdb_id,
            poster_url: s.poster_url || null
        });
        // An interest counts once per title, whatever its number of episodes
        for (const g of split(s.genres, ',')) add(genres, g);
        for (const n of split(s.networks, ',')) add(networks, n);
        for (const c of split(s.countries, ',')) add(countries, c);
    }

    const released = [];
    const services = {};
    for (const f of films) {
        const asOf = f.removedAt && !currentFilmIds.has(f.tmdb_id) ? dayOf(f.removedAt) : today;
        const day = filmDay(f);
        const releaseDay = f.cinema_date || f.premiere_digital;
        const confirmed = f.release_status
            ? f.release_status === 'Released' && releaseDay && releaseDay <= asOf
            : legacyReleased.has(f.tmdb_id);
        if (!confirmed) continue;
        if (!inPeriod(day, period) || day > today || day > asOf) continue;
        const added = dayOf(f.createdAt);
        const waited = added && added < day ? Math.round((Date.parse(day) - Date.parse(added)) / DAY_MS) : 0;
        released.push({
            tmdb_id: f.tmdb_id,
            title: f.title,
            day,
            waited,
            rating: f.rating || null,
            poster_url: f.poster_url || null
        });
        active.push({
            title: f.title,
            kind: 'film',
            rating: f.rating || null,
            rating_source: 'tmdb',
            tmdb_id: f.tmdb_id,
            poster_url: f.poster_url || null
        });
        for (const g of split(f.genres, ',')) add(genres, g);
        for (const c of split(f.countries, ',')) add(countries, c);
        for (const s of split(f.ru_services, ',')) add(services, s);
    }
    released.sort((a, b) => a.day.localeCompare(b.day));

    const months = Object.keys(byMonth).sort();
    const busiest = months.reduce((best, m) => (!best || byMonth[m].count > byMonth[best].count ? m : best), null);

    // Events in the period
    const inside = chatEvents.filter((e) => inPeriod(dayOf(e.createdAt), period));
    const addedCount = (rows, dateKey, kind) => {
        const byName = new Map(rows.map((row) => [row.title, row.tmdb_id]));
        const known = rows.filter((row) => inPeriod(dayOf(row[dateKey]), period));
        const matched = new Set();
        const linked = new Set();
        let count = known.length;
        const additions = chatEvents.filter(
            (event) => event.kind === kind && inPeriod(dayOf(event.snapshot?.addedAt || event.createdAt), period)
        );
        additions.sort((a, b) => Number(b.snapshot?.membershipId != null) - Number(a.snapshot?.membershipId != null));
        for (const event of additions) {
            const titleId = event.tmdb_id || byName.get(event.title) || event.title;
            if (event.snapshot?.membershipId != null) {
                const key = `${titleId}:${event.snapshot.membershipId}`;
                if (linked.has(key)) continue;
                linked.add(key);
            }
            const index = known.findIndex(
                (row, i) =>
                    !matched.has(i) &&
                    row.tmdb_id === titleId &&
                    (event.snapshot?.membershipId != null
                        ? String(row.subscriptionId ?? row.id) === String(event.snapshot.membershipId)
                        : // shortcut: legacy events have no row id; use one match per local day until exact legacy links exist.
                          dayOf(row[dateKey]) === dayOf(event.createdAt))
            );
            if (index >= 0) matched.add(index);
            else count++;
        }
        return count;
    };
    const notified = inside.filter((e) => e.kind === 'notified');
    const outcomes = {};
    const kinds = {};
    const notifyDays = {};
    for (const e of notified) {
        add(outcomes, e.outcome || 'sent');
        add(kinds, e.detail || 'other');
        if (e.outcome !== 'failed') add(notifyDays, dayOf(e.createdAt));
    }
    const busiestDay = ranked(notifyDays, 1)[0] || null;
    const used = inside.filter((e) => e.kind === 'used');
    const features = {};
    for (const e of used) add(features, e.detail);

    const finishedInPeriod = perSeries
        .filter((s) => isFinishedStatus(s.status) && s.lastMonth && monthInPeriod(s.lastMonth, period))
        .map((s) => ({ tmdb_id: s.tmdb_id, title: s.title, status: s.status }));

    const best = active
        .filter((t) => t.rating)
        .sort((a, b) => b.rating - a.rating || a.title.localeCompare(b.title))
        .slice(0, TOP);

    const rare = [
        ...currentSeries.map((s) => ({ ...s, kind: 'series' })),
        ...currentFilms.map((f) => ({ ...f, kind: 'film' }))
    ]
        .filter((t) => (followers.get(t.tmdb_id) || 0) === 1)
        .map((t) => ({ tmdb_id: t.tmdb_id, title: t.title, kind: t.kind }));

    return {
        period: { from: period.from, to: period.to },
        // What the chat follows now
        following: {
            series: currentSeries.length,
            running: currentSeries.filter((s) => !isFinishedStatus(s.status)).length,
            films: currentFilms.filter((f) => !f.notified).length
        },
        added: {
            series: addedCount(memberships, 'subscribedAt', 'subscribed'),
            films: addedCount(filmRows, 'createdAt', 'film_added'),
            unsubscribed: inside.filter((e) => e.kind === 'unsubscribed').length,
            filmsRemoved: inside.filter((e) => e.kind === 'film_removed').length
        },
        episodes: {
            count: perSeries.reduce((n, s) => n + s.count, 0),
            minutes: perSeries.reduce((n, s) => n + s.minutes, 0),
            series: perSeries.length,
            seasons: seasons.size,
            byMonth: months.map((month) => ({ month, ...byMonth[month] })),
            busiestMonth: busiest ? { month: busiest, ...byMonth[busiest] } : null,
            top: [...perSeries]
                .sort((a, b) => b.count - a.count || a.title.localeCompare(b.title))
                .slice(0, TOP)
                .map(({ tmdb_id, title, count, minutes, poster_url }) => ({
                    tmdb_id,
                    title,
                    count,
                    minutes,
                    poster_url
                }))
        },
        films: {
            released,
            minutes: films
                .filter((f) => released.some((r) => r.tmdb_id === f.tmdb_id))
                .reduce((n, f) => n + (f.runtime || 0), 0),
            longestWait: [...released].sort((a, b) => b.waited - a.waited)[0] || null,
            services: ranked(services)
        },
        favourites: { genres: ranked(genres), networks: ranked(networks), countries: ranked(countries) },
        best,
        finished: finishedInPeriod,
        ahead: {
            series: currentSeries.filter((s) => coming(s.next_episode_date)).length,
            films: currentFilms.filter((f) => !f.notified && coming(filmDay(f))).length,
            // What comes first after the period, with a date: the next episode or the film's release
            next: [
                ...currentSeries
                    .filter((s) => coming(s.next_episode_date))
                    .map((s) => ({ title: s.title, day: s.next_episode_date, kind: 'series' })),
                ...currentFilms
                    .filter((f) => !f.notified && coming(filmDay(f)))
                    .map((f) => ({ title: f.title, day: filmDay(f), kind: 'film' }))
            ]
                .sort((a, b) => a.day.localeCompare(b.day))
                .slice(0, TOP)
        },
        notifications: {
            total: notified.length,
            outcomes,
            kinds,
            busiestDay: busiestDay && { day: busiestDay.name, n: busiestDay.n }
        },
        usage: { total: used.length, features: ranked(features, 20) },
        members: membersOf(inside),
        rare,
        // Since when the events (notifications, use) are counted: the earliest one recorded
        since:
            firstEvent !== undefined ? dayOf(firstEvent) : chatEvents.map((e) => dayOf(e.createdAt)).sort()[0] || null
    };
}

/** The chat's statistics from the database, or null for a chat that isn't there. */
async function loadChatStats(chatId, period, now = new Date()) {
    const chat = await Chat.findByPk(chatId);
    if (!chat) return null;
    const [subs, films] = await Promise.all([
        Subscription.findAll({ where: { chatId }, include: [{ model: Series }] }),
        Watchlist.findAll({ where: { chatId } })
    ]);
    // Read history after live rows: an atomic removal can appear in both, but never in neither.
    const eventSnapshot = await events.readSnapshot(() =>
        Promise.all([
            ChatEvent.findAll({ where: { chatId, ...history.wherePeriod(period) }, order: [['id', 'ASC']] }),
            ChatEvent.min('createdAt', { where: { chatId, kind: { [Op.ne]: 'settings' } } }),
            // The bot's own comings and goings, whatever the period
            ChatEvent.findAll({ where: { chatId, kind: BOT_KINDS }, order: [['id', 'DESC']], limit: BOT_HISTORY })
        ])
    );
    const [stored, firstEvent, botEvents] = eventSnapshot.stored;
    // How many chats follow each of its titles
    const [seriesFollowers, filmFollowers] = await Promise.all([
        Subscription.findAll({
            attributes: ['seriesId', [fn('COUNT', col('chatId')), 'n']],
            where: { seriesId: { [Op.in]: subs.map((s) => s.seriesId) } },
            group: ['seriesId'],
            raw: true
        }),
        Watchlist.findAll({
            attributes: ['tmdb_id', [fn('COUNT', fn('DISTINCT', col('chatId'))), 'n']],
            where: { tmdb_id: { [Op.in]: films.map((f) => f.tmdb_id) } },
            group: ['tmdb_id'],
            raw: true
        })
    ]);
    const followers = new Map();
    for (const row of seriesFollowers) followers.set(row.seriesId, Number(row.n));
    for (const row of filmFollowers) followers.set(row.tmdb_id, Number(row.n));
    const series = subs
        .filter((s) => s.Series)
        .map((s) => ({
            ...s.Series.get({ plain: true }),
            mode: s.notify_type,
            subscriptionId: s.id,
            subscribedAt: s.createdAt
        }));
    const unwritten = eventSnapshot.unwritten.filter((e) => String(e.chatId) === String(chatId));
    const stats = computeStats(
        {
            chat,
            series,
            films: films.map((f) => f.get({ plain: true })),
            events: [...stored.map((e) => e.get({ plain: true })), ...unwritten],
            followers,
            firstEvent: firstEvent || (unwritten[0] && unwritten[0].createdAt) || null
        },
        period,
        now
    );
    return { ...stats, bot: botOf(chat, [...botEvents.map((e) => e.get({ plain: true })), ...unwritten]) };
}

/**
 * Whether the bot is still in the chat, when the chat last used it, and the latest times it was
 * added, removed, blocked or started, newest first (src/bot-status.js).
 */
function botOf(chat, chatEvents) {
    const history = chatEvents
        .filter((e) => BOT_KINDS.includes(e.kind))
        .map((e) => ({
            kind: e.kind,
            detail: e.detail,
            by: e.userName || null,
            at: new Date(e.createdAt).toISOString()
        }))
        .sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0))
        .slice(0, BOT_HISTORY);
    return {
        status: chat.bot_status || 'active',
        since: chat.bot_status_at || null,
        lastSeen: chat.last_seen_at || null,
        history
    };
}

module.exports = { computeStats, loadChatStats, filmDay, leader, botOf };
