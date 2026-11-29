const { test, mock } = require('node:test');
const assert = require('node:assert/strict');
const { setImmediate } = require('node:timers');
const tmdb = require('../../src/api/tmdb');
let seasonLoader;
mock.method(tmdb, 'getSeasonDetails', async (...args) => seasonLoader(...args));
const { computeStats, filmDay, loadChatStats } = require('../../src/chat-stats');
const { recapCards } = require('../../src/recap/cards');
const events = require('../../src/chat-events');
const { Chat, ChatEvent, Subscription, Watchlist } = require('../../src/db');
const aired = require('../../src/cron/aired-episodes');
const { seasonOf } = require('../../src/api/series-data');

const period = { from: '2026-01-01', to: '2026-12-31' };
const now = new Date('2027-01-10T12:00:00Z');
const stats = (data, timezone = 'Europe/Moscow', year = 2026) =>
    computeStats(
        { chat: { timezone }, series: [], films: [], events: [], ...data },
        { from: `${year}-01-01`, to: `${year}-12-31` },
        now
    );
const text = (node) =>
    typeof node === 'string' || typeof node === 'number'
        ? String(node)
        : Array.isArray(node)
          ? node.map(text).join(' ')
          : text(node?.props?.children || []);

test('recap uses the selected main film release for its year, wait and announcements', () => {
    const film = {
        tmdb_id: 'movie_1',
        title: 'Film',
        cinema_date: '2027-01-02',
        premiere_digital: '2027-01-02',
        ru_premiere: '2026-12-28',
        ru_digital: '2026-12-29',
        release_status: 'Released',
        notified: false,
        createdAt: new Date('2026-12-01')
    };
    assert.equal(filmDay(film), '2027-01-02');
    assert.equal(stats({ films: [film] }).films.released.length, 0);
    assert.equal(stats({ films: [film] }).ahead.next[0].day, '2027-01-02');
    assert.equal(stats({ films: [film] }, 'Europe/Moscow', 2027).films.longestWait.waited, 32);
    assert.equal(filmDay({ premiere_digital: '2026-01-05', ru_premiere: '2026-01-01' }), '2026-01-05');
    assert.equal(filmDay({ ru_premiere: '2026-01-01' }), undefined);
});

test('a released film without runtime counts on the cover instead of zero waiting titles', () => {
    const result = stats({
        films: [
            {
                tmdb_id: 'movie_1',
                title: 'Film',
                premiere_digital: '2026-02-01',
                release_status: 'Released',
                notified: true,
                runtime: null
            }
        ]
    });
    const cover = text(recapCards(result, { year: 2026, chatName: 'Chat' })[0]);
    assert.match(cover, /1 тайтл/);
    assert.doesNotMatch(cover, /0 тайтлов|вы ждёте/);
});

test('rare taste describes chat subscriptions, never viewing', () => {
    const result = stats({ films: [{ tmdb_id: 'movie_1', title: 'Film' }], followers: new Map([['movie_1', 1]]) });
    const card = text(recapCards(result, { year: 2026, chatName: 'Chat' })[5]);
    assert.match(card, /только ваш чат подписан/);
    assert.doesNotMatch(card, /смотрит/);
});

test('episode months follow the chat zone while catalog history keeps its own dates', async () => {
    const show = {
        id: 1,
        _embedded: {
            seasons: [{ number: 1 }],
            episodes: [
                {
                    id: 1,
                    season: 1,
                    number: 1,
                    name: 'Episode',
                    airdate: '2026-12-31',
                    airtime: '23:00',
                    airstamp: '2027-01-01T04:00:00Z',
                    runtime: 45
                },
                {
                    id: 2,
                    season: 1,
                    number: 2,
                    airdate: '2027-01-02',
                    airtime: '',
                    airstamp: '2027-01-02T12:00:00Z',
                    runtime: 45
                }
            ]
        }
    };
    seasonLoader = async () => seasonOf(show, 1);
    const row = {
        tmdb_id: 'tv_1',
        title: 'Show',
        aired_episodes: '2026-12:1=1/45',
        async update(changes) {
            Object.assign(this, changes);
        }
    };
    await aired.ensureAiredEpisodes(row, { seasons: [{ season_number: 1, episode_count: 2 }] }, [], now);
    assert.equal(stats({ series: [row] }).episodes.count, 0);
    assert.equal(stats({ series: [row] }, 'Europe/Moscow', 2027).episodes.count, 2);
    assert.equal(stats({ series: [row] }, 'Asia/Kamchatka', 2027).episodes.byMonth[0].count, 2);
    assert.equal(aired.parseAired(row.aired_episodes).get('2026-12').get(1).count, 1);
    const value = row.aired_episodes;
    seasonLoader = async () => {
        throw new Error('offline');
    };
    await assert.rejects(aired.ensureAiredEpisodes(row, {}, [1], now), /offline/);
    assert.equal(row.aired_episodes, value);
});

test('zone totals differ across midnight and date-only episodes keep their catalog day', async () => {
    seasonLoader = async () => ({
        episodes: [
            {
                air_date: '2026-12-31',
                air_at: Date.parse('2026-12-31T20:00:00Z'),
                out_at: Date.parse('2026-12-31T20:45:00Z'),
                runtime: 45
            },
            { air_date: '2026-12-31', air_at: null, out_at: Date.parse('2027-01-01T12:00:00Z'), runtime: 30 }
        ]
    });
    const row = {
        tmdb_id: 'tv_2',
        title: 'Show',
        aired_episodes: null,
        async update(changes) {
            Object.assign(this, changes);
        }
    };
    const details = { seasons: [{ season_number: 1, episode_count: 2 }] };
    await aired.ensureAiredEpisodes(row, details, [], now);
    assert.equal(stats({ series: [row] }).episodes.count, 2);
    assert.equal(stats({ series: [row] }, 'Asia/Kamchatka').episodes.count, 1);
    assert.equal(stats({ series: [row] }, 'Asia/Kamchatka', 2027).episodes.count, 1);
    seasonLoader = async () => ({ episodes: [{ air_date: '2026-12-31', runtime: 30 }] });
    await aired.ensureAiredEpisodes(row, details, [1], now);
    assert.equal(stats({ series: [row] }, 'Asia/Kamchatka').episodes.count, 1);
    assert.equal(stats({ series: [row] }, 'Asia/Kamchatka', 2027).episodes.count, 0);
});

test('a known completed airing counts before its catalog day starts in UTC', () => {
    const episode = {
        air_date: '2027-01-01',
        air_at: Date.parse('2026-12-31T15:00:00Z'),
        out_at: Date.parse('2026-12-31T15:45:00Z'),
        runtime: 45
    };
    const beforeMidnight = new Date('2026-12-31T20:00:00Z');
    assert.deepEqual(
        [...aired.seasonMonths({ episodes: [episode] }, 45, beforeMidnight, 'Europe/Moscow')],
        [['2026-12', { count: 1, minutes: 45 }]]
    );
    assert.equal(aired.seasonMonths({ episodes: [episode] }, 45, new Date('2026-12-31T15:30:00Z')).size, 0);
    assert.equal(aired.seasonMonths({ episodes: [{ ...episode, out_at: null }] }, 45, beforeMidnight).size, 0);
});

test('legacy rebuild keeps saved history when catalog season coverage is incomplete', async () => {
    const before = '2025-12:1=1/45;2026-12:2=1/30';
    const row = {
        tmdb_id: 'tv_3',
        aired_episodes: before,
        async update(changes) {
            Object.assign(this, changes);
        }
    };
    seasonLoader = async (id, number) => ({
        episodes: [{ air_date: number === 1 ? '2025-12-01' : '2026-12-01', runtime: number === 1 ? 45 : 30 }]
    });
    for (const seasons of [
        [],
        [{ season_number: 2, episode_count: 1 }],
        [
            { season_number: 1, episode_count: 0 },
            { season_number: 2, episode_count: 1 }
        ]
    ]) {
        await assert.rejects(aired.ensureAiredEpisodes(row, { seasons }, [], now), /season.*incomplete/i);
        assert.equal(row.aired_episodes, before);
    }
    const complete = {
        seasons: [
            { season_number: 1, episode_count: 1 },
            { season_number: 2, episode_count: 1 }
        ]
    };
    const fullSeasonLoader = seasonLoader;
    seasonLoader = async (id, number) => (number === 1 ? { episodes: [] } : fullSeasonLoader(id, number));
    await assert.rejects(aired.ensureAiredEpisodes(row, complete, [], now), /episode.*incomplete/i);
    assert.equal(row.aired_episodes, before);
    seasonLoader = fullSeasonLoader;
    row.aired_episodes = '2025-11:1=1/45;2025-12:1=1/45;2026-12:2=1/30';
    const twoEpisodes = row.aired_episodes;
    await assert.rejects(aired.ensureAiredEpisodes(row, complete, [], now), /episode.*incomplete/i);
    assert.equal(row.aired_episodes, twoEpisodes);
    row.aired_episodes = before;
    await aired.ensureAiredEpisodes(
        row,
        {
            seasons: [
                { season_number: 1, episode_count: 1 },
                { season_number: 2, episode_count: 1 }
            ]
        },
        [],
        now
    );
    assert.equal(aired.formatAired(aired.parseAired(row.aired_episodes)), before);
});

for (const timing of ['before', 'during']) {
    test(`stats retain events when a flush starts ${timing} the database read`, async (t) => {
        t.mock.method(Chat, 'findAll', async () => []);
        t.mock.method(Chat, 'findByPk', async () => ({ id: 1, timezone: 'Europe/Moscow' }));
        t.mock.method(Subscription, 'findAll', async () => []);
        t.mock.method(Watchlist, 'findAll', async () => []);
        let saved = [];
        let release;
        let flushing;
        const blocked = new Promise((resolve) => {
            release = resolve;
        });
        t.mock.method(ChatEvent, 'bulkCreate', async (batch) => {
            await blocked;
            saved = batch;
        });
        t.mock.method(ChatEvent, 'min', async () => saved[0]?.createdAt || null);
        let triggered = false;
        t.mock.method(ChatEvent, 'findAll', async ({ where }) => {
            if (where.kind) return [];
            const snapshot = saved.map((e) => ({ get: () => e }));
            if (timing === 'during' && !triggered) {
                triggered = true;
                flushing = events.flushEvents();
                await new Promise((resolve) => setImmediate(resolve));
                release();
                await flushing;
            }
            return snapshot;
        });
        for (let i = 0; i < 3; i += 1)
            events.record(
                1,
                {
                    kind: 'subscribed',
                    userId: 10,
                    userName: 'Alice'
                },
                new Date('2026-11-01')
            );
        if (timing === 'before') {
            flushing = events.flushEvents();
            await new Promise((resolve) => setImmediate(resolve));
        }
        try {
            const reading = loadChatStats(1, period, now);
            await new Promise((resolve) => setImmediate(resolve));
            release();
            const result = await reading;
            assert.equal(result.members.added[0]?.name, 'Alice');
            assert.equal(result.members.added[0]?.n, 3);
            assert.equal(result.members.leader, true);
        } finally {
            release();
            if (flushing) await flushing;
        }
    });
}
