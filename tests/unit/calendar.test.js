/**
 * The 📅 week and month views (src/calendar.js, src/bot/calendar.js) and the digests that send
 * them (src/cron/digests.js). TMDB and the database are stubbed. Run: npm run test:unit
 */
const { test, describe, mock, beforeEach } = require('node:test');
const assert = require('node:assert/strict');

const tmdb = require('../../src/api/tmdb');
const { Subscription, Watchlist, Chat, SendFailure, SentNotification } = require('../../src/db');

// --- TMDB: one series, seasons 1 and 2; season 2 airs weekly across October 2026 ---
const SEASONS = {
    '1:1': [
        ['2025-03-03', 1, 'Пилот'],
        ['2025-03-10', 2, '']
    ],
    '1:2': [
        ['2026-10-05', 1, 'Начало'],
        ['2026-10-12', 2, 'Эпизод 2'],
        ['2026-10-14', 3, ''],
        ['2026-10-19', 4, 'Эпизод 4'],
        ['2026-11-02', 5, 'Финал']
    ]
};
// English titles, for the episodes TMDB has no Russian one for
const SEASONS_EN = {
    '1:2': [
        ['2026-10-05', 1, 'The Beginning'],
        ['2026-10-12', 2, 'Payback'],
        ['2026-10-14', 3, 'Episode 3'],
        ['2026-10-19', 4, 'Homecoming'],
        ['2026-11-02', 5, 'Finale']
    ]
};
let seasonAsks = [];
let tmdbDown = false;
mock.method(tmdb, 'getSeasonDetailsCached', async (id, season, language = 'ru-RU') => {
    seasonAsks.push(language === 'ru-RU' ? `${id}:${season}` : `${id}:${season}:${language}`);
    if (tmdbDown) throw new Error('TMDB down');
    const table = language === 'ru-RU' ? SEASONS : SEASONS_EN;
    return {
        episodes: (table[`${id}:${season}`] || []).map(([air_date, episode_number, name]) => ({
            air_date,
            episode_number,
            name
        }))
    };
});
mock.method(tmdb, 'getDetailsCached', async () => ({
    seasons: [
        { season_number: 0, episode_count: 3, air_date: '2024-01-01' },
        { season_number: 1, episode_count: 2, air_date: '2025-03-03' },
        { season_number: 2, episode_count: 5, air_date: '2026-10-05' }
    ]
}));

// TVmaze: nothing known unless a test says otherwise
const tvmaze = require('../../src/api/tvmaze');
let airTimes = null;
mock.method(tvmaze, 'airTimesQuick', async () => airTimes);

const calendar = require('../../src/calendar');
const { calendarView, weeklyDigestView, calendarKeyboard, register } = require('../../src/bot/calendar');
const { dueDigests, sentMarkOnEnable, sendDigests } = require('../../src/cron/digests');

const SERIES = {
    tmdb_id: 'tv_1',
    title: 'Пацаны',
    last_season: 2,
    next_episode_season: 2,
    release_seasons: '2025:1;2026:2'
};
const FILMS = [
    {
        id: 71,
        release_status: 'Released',
        tmdb_id: 'movie_7',
        title: 'Дюна',
        premiere_digital: '2026-10-16',
        cinema_date: '2026-10-16'
    },
    { tmdb_id: 'movie_7', title: 'Дюна', premiere_digital: '2026-10-16', cinema_date: '2026-10-16' }, // the same film twice
    { tmdb_id: 'movie_8', title: 'Позже', premiere_digital: '2026-12-01', cinema_date: '2026-12-01' }
];

beforeEach(() => {
    seasonAsks = [];
    tmdbDown = false;
    airTimes = null;
    mock.method(Subscription, 'findAll', async () => [{ Series: SERIES, notify_type: 'season' }]);
    mock.method(Watchlist, 'findAll', async () => FILMS);
});

// Wednesday 14 October 2026, 12:00 in Moscow
const NOW = new Date('2026-10-14T09:00:00Z');
const chat = (fields = {}) => ({ id: 10, timezone: 'Europe/Moscow', ...fields });

test('calendar items carry full-unfollow film ids and the series notification mode', async () => {
    const { items } = await calendar.periodItems(10, '2026-10-01', '2026-11-30');
    assert.equal(items.find((item) => item.kind === 'movie').listId, 71);
    assert.equal(items.find((item) => item.kind === 'tv').mode, 'season');
});

describe("the bot's day for an episode", () => {
    const episodes = (items) => items.filter((i) => i.kind === 'tv').map((i) => [i.episode, i.date, i.tmdbDate]);

    test("an episode is on the chat's day of the message; TMDB's day is kept", async () => {
        const moscow = { local: { chat: { timezone: 'Europe/Moscow' } } };
        const { items } = await calendar.periodItems(10, '2026-10-13', '2026-10-15', moscow);
        assert.deepEqual(episodes(items), [
            [2, '2026-10-13', '2026-10-12'],
            [3, '2026-10-15', '2026-10-14']
        ]);
    });

    test("one just before the period moves into it; one on the period's last TMDB day moves out", async () => {
        const moscow = { local: { chat: { timezone: 'Europe/Moscow' } } };
        const { items } = await calendar.periodItems(10, '2026-11-03', '2026-11-09', moscow);
        assert.deepEqual(episodes(items), [[5, '2026-11-03', '2026-11-02']]);
        const before = await calendar.periodItems(10, '2026-10-26', '2026-11-02', moscow);
        assert.deepEqual(episodes(before.items), []);
    });

    test("without `local` (the year view) TMDB's day stays", async () => {
        const { items } = await calendar.periodItems(10, '2026-10-12', '2026-10-12');
        assert.deepEqual(episodes(items), [[2, '2026-10-12', '2026-10-12']]);
    });

    test("where TVmaze knows the episode: its moment's day in the chat's zone, and when it's out", async () => {
        // E2: 01:00 UTC on the 13th; E3: 18:00 UTC on the 14th (21:00 in Moscow, the same day as TMDB's)
        airTimes = {
            '2:2': { stamp: Date.parse('2026-10-13T01:00:00Z'), date: '2026-10-12', runtime: 50 },
            '2:3': { stamp: Date.parse('2026-10-14T18:00:00Z'), date: '2026-10-14', runtime: null }
        };
        const moscow = { local: { chat: { timezone: 'Europe/Moscow' } } };
        const { items } = await calendar.periodItems(10, '2026-10-12', '2026-10-15', moscow);
        assert.deepEqual(episodes(items), [
            [2, '2026-10-13', '2026-10-12'],
            [3, '2026-10-14', '2026-10-14']
        ]);
        const e3 = items.find((i) => i.episode === 3);
        assert.equal(e3.outAt, Date.parse('2026-10-14T19:00:00Z'));
        // Kaliningrad is an hour behind Moscow: E2 airs at 03:00 there, still the 13th
        const west = await calendar.periodItems(10, '2026-10-12', '2026-10-15', {
            local: { chat: { timezone: 'Europe/Kaliningrad' } }
        });
        assert.deepEqual(episodes(west.items)[0], [2, '2026-10-13', '2026-10-12']);
    });

    test('a TVmaze day a day before TMDB brings an episode from just past the period into it', async () => {
        airTimes = { '2:5': { stamp: Date.parse('2026-11-01T20:00:00Z'), date: '2026-11-01', runtime: 60 } };
        const moscow = { local: { chat: { timezone: 'Europe/Moscow' } } };
        const { items } = await calendar.periodItems(10, '2026-10-26', '2026-11-01', moscow);
        assert.deepEqual(episodes(items), [[5, '2026-11-01', '2026-11-02']]);
    });
});

test('a film always has one cinema Release row, with digital information kept as an addition', async (t) => {
    const film = {
        id: 90,
        tmdb_id: 'movie_9',
        title: 'Как ограбить банк',
        cinema_date: '2026-11-11',
        cinema_country: 'BE',
        release_countries: 'BE,FR',
        premiere_digital: '2026-11-11',
        online_date: '2026-12-26',
        online_estimate: false,
        digital_date: '2026-12-26',
        digital_country: 'US'
    };
    t.mock.method(Watchlist, 'findAll', async () => [film]);
    t.mock.method(Subscription, 'findAll', async () => []);
    for (const digitalAlerts of [false, true]) {
        const { items } = await calendar.periodItems(10, '2026-11-01', '2027-02-28', { digitalAlerts });
        assert.equal(items.length, 1);
        assert.equal(items[0].event, 'release');
        assert.equal(items[0].date, '2026-11-11');
        assert.deepEqual(items[0].countries, ['BE', 'FR']);
        assert.deepEqual(items[0].online, { date: '2026-12-26', country: 'US' });
        assert.equal(items[0].notifyDigital, digitalAlerts);
    }
    film.online_estimate = true;
    assert.equal((await calendar.periodItems(10, '2026-11-01', '2027-02-28')).items[0].online, null);
});

describe('dates', () => {
    test('a week runs Monday to Sunday; offsets go back and ahead, across months and years', () => {
        assert.deepEqual(pick(calendar.period('w', 0, 'Europe/Moscow', NOW)), ['2026-10-12', '2026-10-18']);
        assert.deepEqual(pick(calendar.period('w', -1, 'Europe/Moscow', NOW)), ['2026-10-05', '2026-10-11']);
        assert.deepEqual(pick(calendar.period('w', 11, 'Europe/Moscow', NOW)), ['2026-12-28', '2027-01-03']);
    });

    test('a month is the calendar month; February and year ends come out right', () => {
        assert.deepEqual(pick(calendar.period('m', 0, 'Europe/Moscow', NOW)), ['2026-10-01', '2026-10-31']);
        assert.deepEqual(pick(calendar.period('m', 4, 'Europe/Moscow', NOW)), ['2027-02-01', '2027-02-28']);
        assert.deepEqual(pick(calendar.period('m', -10, 'Europe/Moscow', NOW)), ['2025-12-01', '2025-12-31']);
    });

    test("the panel's one list runs from yesterday with no end; a far-off end asks no extra seasons", () => {
        assert.deepEqual(pick(calendar.listPeriod('Europe/Moscow', NOW)), ['2026-10-13', '9999-12-31']);
        const series = { release_seasons: '2020:1;2026:2', last_season: 2, next_episode_season: null };
        const details = { seasons: [{ season_number: 3, air_date: '2028-07-08' }] };
        assert.deepEqual(calendar.seasonsToAsk(series, details, '2026-10-14', '9999-12-31'), [3, 2]);
    });

    test('calendar keeps minority-year episodes even when Released assigns the season to another year', () => {
        const series = {
            status: 'Ended',
            release_seasons: '2025:2',
            aired_episodes: '2025-12:2=8/80;2026-01:2=2/20',
            last_season: 2
        };
        assert.deepEqual(calendar.seasonsToAsk(series, { seasons: [] }, '2026-01-01', '2026-12-31'), [2]);
    });

    test('an archived row never hides a fresh continuation of its old season', () => {
        const series = { status: 'Ended', release_seasons: '2025:1', last_season: 1 };
        const details = {
            status: 'Returning Series',
            seasons: [{ season_number: 1, air_date: '2025-03-01' }],
            next_episode_to_air: { season_number: 1, episode_number: 9, air_date: '2026-10-15' }
        };
        assert.deepEqual(calendar.seasonsToAsk(series, details, '2026-10-14', '2026-10-20'), [1]);
    });

    test("today is the chat's: late on Sunday in Moscow is Monday in Vladivostok", () => {
        const sunday = new Date('2026-10-18T18:00:00Z');
        assert.equal(calendar.todayIn('Europe/Moscow', sunday), '2026-10-18');
        assert.equal(calendar.todayIn('Asia/Vladivostok', sunday), '2026-10-19');
        assert.equal(calendar.period('w', 0, 'Asia/Vladivostok', sunday).from, '2026-10-19');
    });

    test('ranges and counts in Russian', () => {
        assert.equal(calendar.rangeText('2026-10-12', '2026-10-18'), '12–18 октября');
        assert.equal(calendar.rangeText('2026-10-26', '2026-11-01'), '26 октября – 1 ноября');
        assert.equal(calendar.rangeText('2026-12-28', '2027-01-03'), '28 декабря 2026 – 3 января 2027');
        assert.equal(calendar.plural(1, 'серия', 'серии', 'серий'), '1 серия');
        assert.equal(calendar.plural(3, 'серия', 'серии', 'серий'), '3 серии');
        assert.equal(calendar.plural(12, 'серия', 'серии', 'серий'), '12 серий');
        assert.equal(calendar.plural(22, 'серия', 'серии', 'серий'), '22 серии');
    });
});

const pick = (p) => [p.from, p.to];

describe('the week', () => {
    test('days with something out, past ones ticked, today marked; films once', async () => {
        // Episodes on the day the bot announces them: the day after TMDB's (12th -> 13th, 14th -> 15th)
        const view = await calendarView(chat(), 'w', 0, { now: NOW });
        const text = view.text;
        assert.match(text, /^📅 <b>Неделя 12–18 октября<\/b>/);
        assert.match(text, /<b>Вт, 13 окт<\/b> ✓\n📺 Пацаны — S2E2/);
        assert.match(text, /<b>Чт, 15 окт<\/b>\n📺 Пацаны — S2E3/);
        assert.match(text, /<b>Пт, 16 окт<\/b>\n🎬 Дюна — выход/);
        assert.equal(text.match(/Дюна/g).length, 1);
        assert.equal(view.empty, false);
        const tomorrow = await calendarView(chat(), 'w', 0, { now: new Date('2026-10-15T09:00:00Z') });
        assert.match(tomorrow.text, /<b>Чт, 15 окт<\/b> · сегодня\n📺 Пацаны — S2E3/);
    });

    test('premieres and finales are named', async () => {
        const first = await calendarView(chat(), 'w', -1, { now: NOW });
        assert.match(first.text, /S2E1, премьера сезона/);
        const last = await calendarView(chat(), 'w', 3, { now: NOW });
        assert.match(last.text, /S2E5, финал сезона/);
    });

    test('episode titles: Russian, else English instead of TMDB\'s "Эпизод 2", else none', async () => {
        const { items } = await calendar.periodItems(10, '2026-10-05', '2026-11-02');
        const names = items.filter((i) => i.kind === 'tv').map((i) => i.name);
        assert.deepEqual(names, ['Начало', 'Payback', '', 'Homecoming', 'Финал']);
        assert.ok(seasonAsks.includes('1:2:en-US'));
    });

    test('every episode titled in Russian: English is not asked', async () => {
        await calendar.periodItems(10, '2026-11-01', '2026-11-03');
        assert.ok(!seasonAsks.some((ask) => ask.endsWith('en-US')));
    });

    test('a week far back asks TMDB for the seasons of that year, not the latest', async () => {
        const view = await calendarView(chat(), 'w', -84, { now: NOW });
        assert.match(view.text, /Неделя 3–9 марта/);
        assert.match(view.text, /S1E1, премьера сезона/);
        assert.ok(seasonAsks.includes('1:1'));
    });

    test('nothing that week: says so', async () => {
        const view = await calendarView(chat(), 'w', 20, { now: NOW });
        assert.match(view.text, /ничего не выходит/);
        assert.equal(view.empty, true);
    });

    test('TMDB not answering: the films still, and a note about the series left out', async () => {
        tmdbDown = true;
        const view = await calendarView(chat(), 'w', 0, { now: NOW });
        assert.match(view.text, /🎬 Дюна/);
        assert.match(view.text, /Не удалось получить расписание по 1 сериалу/);
    });
});

describe('the month', () => {
    test('a truncated month keeps each week heading with its first release', () => {
        const p = calendar.period('m', 0, 'Europe/Moscow', new Date('2026-10-01T10:00:00Z'));
        const items = Array.from({ length: 24 }, (_, index) => ({
            kind: 'tv',
            title: 'A'.repeat(136),
            season: 1,
            episode: index + 1,
            date: '2026-10-05'
        }));
        items.push({ kind: 'tv', title: 'B', season: 1, episode: 99, date: '2026-10-12' });
        const text = calendar.calendarText(p, { items, failed: 0 });
        assert.match(text, /5–11 окт/);
        assert.doesNotMatch(text, /📺 B — S1E99/);
        assert.match(text, /…и ещё 1/);

        const retry = calendar.calendarText(p, {
            items: [
                { ...items[0], title: 'A'.repeat(4000) },
                { ...items[0], title: 'C', episode: 2 }
            ],
            failed: 0
        });
        assert.match(retry, /<b>5–11 окт<\/b>\n📺 C — S1E2/);
        assert.match(retry, /…и ещё 1/);
    });

    test('the current one: the days gone in one line, then the rest by week', async () => {
        const view = await calendarView(chat(), 'm', 0, { now: NOW });
        assert.match(view.text, /^📅 <b>Октябрь 2026<\/b>/);
        assert.match(view.text, /<i>1–13 окт: вышло 2 серии ✓<\/i>/);
        // This week from today: the days before it are in the line above, not twice
        assert.match(view.text, /<b>14–18 окт<\/b>\n📺 Пацаны — S2E3\n🎬 Дюна — выход/);
        assert.match(view.text, /<b>19–25 окт<\/b>\n📺 Пацаны — S2E4/);
    });

    test('a past month in full, its weeks ticked', async () => {
        const view = await calendarView(chat(), 'm', -19, { now: NOW });
        assert.match(view.text, /Март 2025/);
        assert.match(view.text, /<b>3–9 мар<\/b> ✓\n📺 Пацаны — S1E1/);
    });
});

describe('the buttons', () => {
    const texts = (p, opts) =>
        calendarKeyboard(p, opts).reply_markup.inline_keyboard.map((r) => r.map((b) => `${b.text}|${b.callback_data}`));

    test('week: only the previous and the next; the tabs; the way back to the subscriptions', () => {
        assert.deepEqual(texts({ kind: 'w', offset: 0, from: '2026-10-12' }), [
            ['◀️ Прошлая|cal_w_-1', 'Следующая ▶️|cal_w_1'],
            ['✅ Неделя|cal_w_0', 'Месяц|cal_m_0', 'Год|hist_0'],
            ['⬅️ К подпискам|subs_o']
        ]);
    });

    test('from a neighbouring week or month only the way back to the current one', () => {
        assert.deepEqual(texts({ kind: 'w', offset: 1, from: '2026-10-19' })[0], ['◀️ Текущая|cal_w_0']);
        assert.deepEqual(texts({ kind: 'w', offset: -1, from: '2026-10-05' })[0], ['Текущая ▶️|cal_w_0']);
        assert.deepEqual(texts({ kind: 'm', offset: -1, from: '2026-09-01' })[0], ['Октябрь ▶️|cal_m_0']);
    });

    test('month: the neighbouring months by name, month ticked; no way back when asked', () => {
        const rows = texts({ kind: 'm', offset: 0, from: '2026-12-01' }, { back: false });
        assert.deepEqual(rows[0], ['◀️ Ноябрь|cal_m_-1', 'Январь ▶️|cal_m_1']);
        assert.deepEqual(rows[1], ['Неделя|cal_w_0', '✅ Месяц|cal_m_0', 'Год|hist_0']);
        assert.equal(rows.length, 2);
    });

    test('a digest: the way back in a private chat and where anyone may press; not where only the owner may', async () => {
        const back = async (fields) =>
            (await calendarView(chat(fields), 'w', 0, { digest: true, now: NOW })).keyboard.reply_markup.inline_keyboard
                .flat()
                .some((b) => b.callback_data === 'subs_o');
        assert.equal(await back({ id: 10 }), true);
        assert.equal(await back({ id: -100, buttons_mode: 'all' }), true);
        assert.equal(await back({ id: -100, buttons_mode: 'owner' }), false);
    });

    test("a button further out than the limit (an old message's) opens the current period", async () => {
        let handler;
        register({ command() {}, action: (trigger, fn) => (handler = fn) });
        const ctx = {
            match: ['cal_m_2', 'm', '2'],
            state: { chatData: chat() },
            callbackQuery: { message: { reply_markup: { inline_keyboard: [[{ callback_data: 'subs_o' }]] } } },
            answered: 0,
            edited: [],
            answerCbQuery() {
                this.answered += 1;
            },
            async editMessageText(text) {
                this.edited.push(text);
            }
        };
        await handler(ctx);
        const current = calendar.period('m', 0, 'Europe/Moscow');
        const title = `${calendar.MONTHS_TITLE[Number(current.from.slice(5, 7)) - 1]} ${current.from.slice(0, 4)}`;
        assert.equal(ctx.answered, 1);
        assert.match(ctx.edited[0], new RegExp(`^📅 <b>${title}</b>`));
    });
});

test('unconfirmed past films stay separate from confirmed releases', async () => {
    mock.method(Subscription, 'findAll', async () => []);
    mock.method(Watchlist, 'findAll', async () => [{ ...FILMS[0], release_status: 'Post Production', notified: true }]);
    const now = new Date('2026-10-19T10:00Z');
    for (const view of [
        await calendarView(chat(), 'w', -1, { now }),
        await calendarView(chat(), 'm', 0, { now }),
        await weeklyDigestView(chat(), now)
    ]) {
        assert.match(view.text, /не подтвержд/);
        assert.doesNotMatch(view.text, /вышел|вышло 1 фильм|Вышло на прошлой неделе|✓/);
    }
});

describe('digests', () => {
    test('a missed Monday and first of month can catch up before ten on Tuesday', () => {
        const c = chat({ digest_week: true, digest_month: true, quiet_start: 10, quiet_end: 8 });
        assert.deepEqual(dueDigests(c, new Date('2026-06-01T05:00Z')), []);
        assert.deepEqual(dueDigests(c, new Date('2026-06-02T05:00Z')), ['w', 'm']);
    });
    // Monday 19 October 2026, 10:30 in Moscow; and 09:30
    const MONDAY = new Date('2026-10-19T07:30:00Z');
    const EARLY = new Date('2026-10-19T06:30:00Z');

    test('an empty schedule caused by an outage is retried after recovery, for week and month', async (t) => {
        t.mock.method(Watchlist, 'findAll', async () => []);
        t.mock.method(SentNotification, 'create', async () => {});
        t.mock.method(SentNotification, 'destroy', async () => 0);
        for (const setting of ['digest_week', 'digest_month']) {
            const c = chat({
                [setting]: true,
                async update(fields) {
                    Object.assign(this, fields);
                }
            });
            t.mock.method(Chat, 'findAll', async () => [c]);
            const sent = [];
            const bot = { telegram: { sendMessage: async (id, text) => sent.push({ id, text }) } };
            tmdbDown = true;
            await sendDigests(bot, MONDAY);
            assert.equal(c[`${setting}_sent`], undefined);
            assert.equal(sent.length, 0);
            tmdbDown = false;
            await sendDigests(bot, MONDAY);
            assert.equal(sent.length, 1);
            assert.equal(c[`${setting}_sent`], setting === 'digest_week' ? '2026-10-19' : '2026-10');
        }
    });

    test('a migrated chat saves both digest marks on its new row and does not repeat', async (t) => {
        const rows = new Map();
        const old = chat({
            id: -123,
            digest_week: true,
            digest_month: true,
            async update(fields) {
                if (rows.has(String(this.id))) Object.assign(rows.get(String(this.id)), fields);
            }
        });
        rows.set('-123', old);
        t.mock.method(Chat, 'findAll', async () => [...rows.values()]);
        t.mock.method(Chat, 'findByPk', async (id) => rows.get(String(id)));
        t.mock.method(require('../../src/chat-migration'), 'migrateChat', async (from, to) => {
            rows.set(String(to), { ...rows.get(String(from)), id: String(to) });
            rows.delete(String(from));
            return true;
        });
        t.mock.method(Subscription, 'findAll', async ({ where }) =>
            rows.has(String(where.chatId)) ? [{ Series: SERIES }] : []
        );
        t.mock.method(Watchlist, 'findAll', async () => []);
        t.mock.method(SentNotification, 'create', async () => {});
        t.mock.method(SentNotification, 'destroy', async () => 0);
        const sent = [];
        const bot = {
            telegram: {
                sendMessage: async (id, text) => {
                    if (String(id) === '-123')
                        throw Object.assign(new Error('moved'), {
                            response: { error_code: 400, parameters: { migrate_to_chat_id: -100999 } }
                        });
                    sent.push({ id, text });
                }
            }
        };
        await sendDigests(bot, MONDAY);
        const moved = rows.get('-100999');
        assert.equal(moved.digest_week_sent, '2026-10-19');
        assert.equal(moved.digest_month_sent, '2026-10');
        assert.equal(sent.length, 2);
        assert.match(sent[1].text, /Сводка месяца/);
        await sendDigests(bot, MONDAY);
        assert.equal(sent.length, 2);
    });

    test('weekly digest includes the previous and upcoming Mon–Sun, even when sent late', async () => {
        for (const now of [MONDAY, new Date('2026-10-21T09:00:00Z')]) {
            const view = await weeklyDigestView(chat(), now);
            assert.equal(view.empty, false);
            assert.match(view.text, /Вышло на прошлой неделе<\/b>\n12–18 октября/);
            assert.match(view.text, /S2E2/);
            assert.match(view.text, /S2E3/);
            assert.match(view.text, /Дюна/);
            assert.match(view.text, /Выйдет на предстоящей неделе<\/b>\n19–25 октября/);
            assert.match(view.text, /S2E4/);
            assert.doesNotMatch(view.text, /S2E1\b|S2E5\b/);
        }
    });

    test('weekly digest is sent for past-only releases; both empty weeks suppress it', async () => {
        mock.method(Subscription, 'findAll', async () => []);
        const pastOnly = await weeklyDigestView(chat(), MONDAY);
        assert.equal(pastOnly.empty, false);
        assert.match(pastOnly.text, /Дюна/);
        assert.match(pastOnly.text, /У подписок ничего не выходит/);
        mock.method(Watchlist, 'findAll', async () => []);
        assert.equal((await weeklyDigestView(chat(), MONDAY)).empty, true);
    });

    test('both weekly sections fit Telegram with escaped titles and one failure warning', () => {
        const p = calendar.period('w', 0, 'Europe/Moscow', new Date('2027-01-04T07:00:00Z'));
        const items = Array.from({ length: 200 }, (_, index) => ({
            kind: 'tv',
            title: '<b>&'.repeat(20),
            season: 1,
            episode: index + 1,
            date: index < 100 ? '2027-01-03' : '2027-01-04'
        }));
        const text = calendar.weeklyDigestText(p, { items, failed: 2 });
        assert.ok(text.length + '📬 <b>Сводка недели</b>\n\n'.length < 4096);
        assert.match(text, /28 декабря 2026 – 3 января 2027/);
        assert.match(text, /4–10 января/);
        assert.equal((text.match(/…и ещё/g) || []).length, 2);
        assert.equal((text.match(/Не удалось получить расписание/g) || []).length, 1);
        assert.match(text, /&lt;b&gt;&amp;/);
        assert.doesNotMatch(text, /<b>&/);
    });

    test('weekly digest uses the chat timezone at the Monday boundary', async () => {
        const now = new Date('2026-10-18T23:30:00Z');
        assert.match((await weeklyDigestView(chat(), now)).text, /19–25 октября/);
        assert.match(
            (await weeklyDigestView(chat({ timezone: 'Europe/Kaliningrad' }), new Date('2026-10-18T21:30:00Z'))).text,
            /12–18 октября/
        );
    });

    test('a truncated weekly section never places the next day under the previous heading', () => {
        const p = calendar.period('w', 0, 'Europe/Moscow', MONDAY);
        const items = [
            ...Array.from({ length: 12 }, (_, index) => ({
                kind: 'tv',
                title: 'A'.repeat(100),
                season: 1,
                episode: index + 1,
                date: '2026-10-19'
            })),
            { kind: 'tv', title: 'C'.repeat(153), season: 1, episode: 13, date: '2026-10-19' },
            { kind: 'tv', title: 'B', season: 1, episode: 14, date: '2026-10-20' }
        ];
        const text = calendar.weeklyDigestText(p, { items, failed: 0 });
        if (text.includes('📺 B')) assert.match(text, /<b>Вт, 20 окт<\/b>\n📺 B/);
        assert.match(text, /…и ещё/);
    });

    test('weekly WebApp follows a migrated group; absent Mini App has no buttons; monthly has no calendar navigation', async (t) => {
        t.mock.method(require('../../src/chat-migration'), 'migrateChat', async () => true);
        t.mock.method(SentNotification, 'create', async () => {});
        t.mock.method(SentNotification, 'destroy', async () => 0);
        for (const scenario of ['moved', 'no-app', 'month']) {
            const c = chat({
                id: -123,
                [scenario === 'month' ? 'digest_month' : 'digest_week']: true,
                async update() {}
            });
            t.mock.method(Chat, 'findAll', async () => [c]);
            t.mock.method(Chat, 'findByPk', async (id) => ({ ...c, id }));
            const sent = [];
            const bot = {
                botInfo: { username: 'notfckbot', has_main_web_app: scenario !== 'no-app' },
                telegram: {
                    sendMessage: async (id, text, extra) => {
                        sent.push({ id, text, extra });
                        if (scenario === 'moved' && id === -123)
                            throw Object.assign(new Error('moved'), {
                                response: { error_code: 400, parameters: { migrate_to_chat_id: -100999 } }
                            });
                    }
                }
            };
            await sendDigests(bot, MONDAY);
            if (scenario === 'moved') {
                assert.deepEqual(
                    sent.map((s) => s.extra.reply_markup.inline_keyboard[0][0].url),
                    ['https://t.me/notfckbot?startapp=c-123', 'https://t.me/notfckbot?startapp=c-100999']
                );
            } else if (scenario === 'no-app') assert.equal(sent[0].extra.reply_markup, undefined);
            else {
                assert.match(sent[0].text, /^📬 <b>Сводка месяца/);
                assert.ok(!sent[0].extra.reply_markup?.inline_keyboard.flat().some((b) => b.callback_data));
            }
        }
    });

    test('due from 10:00 of its day, once per period; a missed one later the same week', () => {
        const c = chat({
            digest_week: true,
            digest_week_sent: '2026-10-12',
            digest_month: true,
            digest_month_sent: '2026-10'
        });
        assert.deepEqual(dueDigests(c, EARLY), []);
        assert.deepEqual(dueDigests(c, MONDAY), ['w']);
        assert.deepEqual(dueDigests({ ...c, digest_week_sent: '2026-10-19' }, MONDAY), []);
        assert.deepEqual(dueDigests({ ...c, digest_week_sent: '2026-10-12' }, new Date('2026-10-21T12:00:00Z')), ['w']);
        assert.deepEqual(dueDigests({ ...c, digest_month_sent: '2026-09' }, MONDAY), ['w', 'm']);
        assert.deepEqual(dueDigests(chat(), MONDAY), [], 'off');
    });

    test('turned on before 10:00 of its day: comes today; any later: with the next period', () => {
        assert.equal(sentMarkOnEnable('w', chat(), EARLY), null);
        assert.equal(sentMarkOnEnable('w', chat(), MONDAY), '2026-10-19');
        assert.equal(sentMarkOnEnable('w', chat(), NOW), '2026-10-12');
        assert.equal(sentMarkOnEnable('m', chat(), NOW), '2026-10');
        assert.equal(sentMarkOnEnable('m', chat(), new Date('2026-11-01T05:00:00Z')), null);
    });

    test('sent and marked; not in quiet hours; an empty one marked unsent; a failed one kept', async (t) => {
        t.mock.method(SentNotification, 'create', async () => {});
        t.mock.method(SentNotification, 'destroy', async () => 0);
        const updates = [];
        const row = (fields) => ({
            ...chat(fields),
            async update(changes) {
                updates.push({ id: this.id, ...changes });
                Object.assign(this, changes);
            }
        });
        const chats = [
            row({ id: 1, digest_week: true, digest_week_sent: '2026-10-12' }),
            row({ id: 2, digest_week: true, quiet_start: 9, quiet_end: 11 }),
            row({ id: 3, digest_month: true, digest_month_sent: '2026-09' })
        ];
        mock.method(Chat, 'findAll', async () => chats);
        // Chat 3's month has nothing: its subscriptions are empty
        mock.method(Subscription, 'findAll', async ({ where }) => (where.chatId === 3 ? [] : [{ Series: SERIES }]));
        mock.method(Watchlist, 'findAll', async ({ where }) => (where.chatId === 3 ? [] : FILMS));
        const sent = [];
        const bot = {
            botInfo: { username: 'notfckbot', has_main_web_app: true },
            telegram: { sendMessage: async (id, text, extra) => sent.push({ id, text, extra }) }
        };

        await sendDigests(bot, MONDAY);
        assert.deepEqual(
            sent.map((s) => s.id),
            [1]
        );
        assert.match(sent[0].text, /^📬 <b>Сводка недели<\/b>\n\n<b>✅ Вышло на прошлой неделе/);
        assert.deepEqual(sent[0].extra.reply_markup.inline_keyboard, [
            [{ text: 'Открыть WebApp', url: 'https://t.me/notfckbot?startapp=c1' }]
        ]);
        assert.deepEqual(updates, [
            { id: 1, digest_week_sent: '2026-10-19' },
            { id: 3, digest_month_sent: '2026-10' }
        ]);
    });

    test('a digest the chat no longer takes is listed for the day as such', async (t) => {
        const c = { ...chat({ id: 1, digest_week: true, digest_week_sent: '2026-10-12' }), async update() {} };
        t.mock.method(Chat, 'findAll', async () => [c]);
        t.mock.method(Subscription, 'findAll', async () => [{ Series: SERIES }]);
        t.mock.method(Watchlist, 'findAll', async () => FILMS);
        const kept = [];
        t.mock.method(SendFailure, 'create', async (fields) => kept.push(fields));
        t.mock.method(SendFailure, 'destroy', async () => 0);
        t.mock.method(SentNotification, 'create', async () => {});
        t.mock.method(SentNotification, 'destroy', async () => 0);
        const bot = {
            telegram: {
                sendMessage: async () => {
                    throw Object.assign(new Error('403: Forbidden: bot was kicked'), { response: { error_code: 403 } });
                }
            }
        };
        await sendDigests(bot, MONDAY);
        assert.deepEqual(
            kept.map((k) => [k.chatId, k.about, k.status]),
            [[1, 'Weekly digest', 'gone']]
        );
    });
});
