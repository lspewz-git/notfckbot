const { test } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../../src/db');
const sequelize = require('../../src/database');
const events = require('../../src/chat-events');
const ops = require('../../src/chat-ops');
const { computeStats } = require('../../src/chat-stats');
const ready = require('../../src/recap/ready');
const send = require('../../src/recap/send');
const store = require('../../src/recap/store');
const backgrounds = require('../../src/recap/backgrounds');

const period = { from: '2026-01-01', to: '2026-12-31' };
const chat = { id: '1', timezone: 'Europe/Moscow' };
const series = {
    tmdb_id: 'tv_1',
    title: 'Series',
    subscribedAt: '2026-02-01',
    subscriptionId: 7,
    aired_episodes: '2026-03:1=2/90',
    genres: 'Drama',
    rating: 8,
    status: 'Ended'
};
const film = {
    id: 8,
    tmdb_id: 'movie_1',
    title: 'Film',
    createdAt: '2026-01-02',
    cinema_date: '2026-03-01',
    release_status: 'Released',
    notified: true,
    runtime: 120
};
const removed = (snapshot, createdAt = '2026-12-01') => ({
    chatId: '1',
    kind: 'unsubscribed',
    createdAt,
    snapshot
});

test('deleted titles retain year statistics, without becoming current subscriptions or future releases', () => {
    const stats = computeStats(
        { chat, series: [], films: [], events: [removed({ series: [series], films: [film] })] },
        period
    );
    assert.equal(stats.episodes.count, 2);
    assert.equal(stats.episodes.minutes, 90);
    assert.equal(stats.films.released.length, 1);
    assert.equal(stats.films.minutes, 120);
    assert.equal(stats.added.series, 1);
    assert.equal(stats.added.films, 1);
    assert.deepEqual(stats.following, { series: 0, running: 0, films: 0 });
    assert.deepEqual(stats.ahead, { series: 0, films: 0, next: [] });
});

test('deletion after New Year keeps the previous year; earlier deletions and later additions do not leak into it', () => {
    const rows = [removed({ series: [series] }, '2027-01-02'), removed({ films: [film] }, '2025-12-31')];
    const stats = computeStats({ chat, series: [], films: [], events: rows }, period);
    assert.equal(stats.episodes.count, 2);
    assert.equal(stats.films.released.length, 0);
    assert.equal(
        computeStats({ chat, series: [], films: [], events: rows }, { from: '2028-01-01', to: '2028-12-31' }).episodes
            .count,
        0
    );
});

test('repeated subscriptions and deletion snapshots never duplicate a title or its release counts', () => {
    const latest = {
        ...series,
        subscriptionId: 9,
        subscribedAt: '2026-10-01',
        aired_episodes: '2026-03:1=2/90;2026-11:2=1/50'
    };
    const stats = computeStats(
        { chat, series: [latest], films: [film], events: [removed({ series: [series], films: [film] })] },
        period
    );
    assert.equal(stats.episodes.count, 3);
    assert.equal(stats.films.released.length, 1);
    assert.equal(stats.added.series, 2);
    assert.equal(stats.added.films, 1);
    assert.equal(stats.following.series, 1);
});

test('a chat with only year history stays in the ready list and sending audience', async (t) => {
    t.mock.method(db.Chat, 'findAll', async () => [chat, { id: '2' }]);
    t.mock.method(db.Subscription, 'findAll', async () => []);
    t.mock.method(db.Watchlist, 'findAll', async () => []);
    t.mock.method(db.ChatEvent, 'findAll', async () => [
        { chatId: '1', kind: 'film_added', createdAt: new Date('2026-03-01') }
    ]);
    t.mock.method(db.RecapSend, 'findAll', async () => []);
    t.mock.method(store, 'listSets', async () => []);
    t.mock.method(backgrounds, 'cardLooks', async () => []);
    assert.deepEqual(
        (await ready.readiness(2026)).map((r) => r.id),
        ['1']
    );
    assert.deepEqual((await send.audience(2026)).eligible, ['1']);
    assert.deepEqual((await send.audience(2025)).eligible, []);
});

test('series removal saves its statistics in the same transaction before destroying the subscription', async (t) => {
    const transaction = { LOCK: { UPDATE: 'UPDATE' } };
    t.mock.method(sequelize, 'transaction', async (work) => work(transaction));
    t.mock.method(db.Subscription, 'findOne', async () => ({
        id: 7,
        chatId: '1',
        createdAt: series.subscribedAt,
        notify_type: 'episode'
    }));
    t.mock.method(db.Series, 'findByPk', async () => ({ ...series, get: () => series }));
    const writes = [];
    t.mock.method(db.ChatEvent, 'create', async (row, options) => {
        assert.equal(options.transaction, transaction);
        writes.push(row);
    });
    t.mock.method(db.Subscription, 'destroy', async (options) => {
        assert.equal(options.transaction, transaction);
        assert.equal(writes.length, 1);
        return 1;
    });
    t.mock.method(events, 'record', () => {});
    assert.equal(await ops.unsubscribe('1', 'tv_1'), true);
    assert.equal(writes[0].snapshot.series[0].aired_episodes, series.aired_episodes);
});

test('failed history storage prevents film deletion, and a foreign chat cannot archive or delete it', async (t) => {
    const transaction = { LOCK: { UPDATE: 'UPDATE' } };
    t.mock.method(sequelize, 'transaction', async (work) => work(transaction));
    t.mock.method(db.Chat, 'findByPk', async () => chat);
    let destroyed = 0;
    const entry = {
        ...film,
        chatId: '1',
        get: () => ({ ...film, chatId: '1' }),
        destroy: async () => {
            destroyed++;
        }
    };
    t.mock.method(db.Watchlist, 'findByPk', async () => entry);
    t.mock.method(db.ChatEvent, 'create', async () => {
        throw new Error('history unavailable');
    });
    t.mock.method(events, 'record', () => {});
    assert.equal(await ops.removeFilm(8, { chatId: '2' }), false);
    await assert.rejects(ops.removeFilm(8, { chatId: '1' }), /history unavailable/);
    assert.equal(destroyed, 0);
});

test('year eligibility uses local dates, ignores other years and respects blocked/left/sent chats', async (t) => {
    const chats = [
        chat,
        { ...chat, id: '2', blockedUntil: '2099-01-01' },
        { ...chat, id: '3', bot_status: 'removed' },
        { ...chat, id: '4' }
    ];
    t.mock.method(db.Chat, 'findAll', async () => chats);
    t.mock.method(db.Subscription, 'findAll', async () => []);
    t.mock.method(db.Watchlist, 'findAll', async () => []);
    t.mock.method(db.RecapSend, 'findAll', async () => [{ chatId: '4', status: 'sent' }]);
    t.mock.method(db.ChatEvent, 'findAll', async () =>
        chats.map((c) => ({ chatId: c.id, kind: 'film_added', createdAt: '2025-12-31T22:00:00Z' }))
    );
    const result = await send.audience(2026);
    assert.deepEqual(result.eligible, ['1']);
    assert.equal(result.blocked, 1);
    assert.equal(result.left, 1);
    assert.equal(result.sent, 1);
    assert.deepEqual((await send.audience(2025)).eligible, []);
});

test('statistics load deletion snapshots after the selected year and after live rows are read', async (t) => {
    t.mock.method(db.Chat, 'findByPk', async () => chat);
    let readLive = false;
    t.mock.method(db.Subscription, 'findAll', async () => []);
    t.mock.method(db.Watchlist, 'findAll', async () => {
        readLive = true;
        return [];
    });
    const event = removed({ series: [series], films: [film] }, '2027-01-02');
    t.mock.method(db.ChatEvent, 'findAll', async ({ where }) => {
        assert.equal(readLive, true);
        if (where.kind) return [];
        return [{ get: () => event }];
    });
    t.mock.method(db.ChatEvent, 'min', async () => '2026-02-01');
    const stats = await require('../../src/chat-stats').loadChatStats('1', period);
    assert.equal(stats.episodes.count, 2);
    assert.equal(stats.films.minutes, 120);
});

test('a removed newer duplicate cannot hide a still-followed film from current or upcoming counts', () => {
    const live = { ...film, notified: false, cinema_date: '2027-03-01', updatedAt: '2026-03-01' };
    const archived = { ...live, id: 9, updatedAt: '2026-11-01' };
    const stats = computeStats({ chat, series: [], films: [live], events: [removed({ films: [archived] })] }, period);
    assert.equal(stats.following.films, 1);
    assert.equal(stats.ahead.films, 1);
});

test('old retained additions and known deleted additions are combined without counting matching events twice', () => {
    const rows = [series, { ...series, tmdb_id: 'tv_2', subscriptionId: 9 }];
    const history = [
        { kind: 'subscribed', tmdb_id: 'tv_2', createdAt: '2026-02-01' },
        { kind: 'subscribed', tmdb_id: 'tv_3', createdAt: '2026-03-01' }
    ];
    const stats = computeStats({ chat, series: rows, films: [], events: history }, period);
    assert.equal(stats.added.series, 3);
});

test('a surviving released film is not limited by the removal date of a newer duplicate', () => {
    const live = { ...film, updatedAt: '2026-01-02' };
    const archived = { ...film, id: 9, updatedAt: '2026-02-01' };
    const stats = computeStats(
        { chat, series: [], films: [live], events: [removed({ films: [archived] }, '2026-02-02')] },
        period
    );
    assert.equal(stats.films.released.length, 1);
    assert.equal(stats.films.minutes, 120);
});

test('distinct legacy additions of the same title survive, while a matching addition event counts once', () => {
    const rows = [
        { ...film, createdAt: '2026-06-01' },
        { ...film, id: 9, createdAt: '2026-07-01' }
    ];
    const history = [
        { kind: 'film_added', tmdb_id: film.tmdb_id, createdAt: '2026-10-24' },
        { kind: 'film_removed', tmdb_id: film.tmdb_id, createdAt: '2026-10-25' }
    ];
    assert.equal(computeStats({ chat, series: [], films: rows, events: history }, period).added.films, 3);
    history.push({ kind: 'film_added', tmdb_id: film.tmdb_id, createdAt: '2026-07-01T00:00:01Z' });
    assert.equal(computeStats({ chat, series: [], films: rows, events: history }, period).added.films, 3);
});

test('exact membership links match before legacy events and preserve the original addition year', () => {
    const rows = [
        { ...film, createdAt: '2026-07-01' },
        { ...film, id: 9, createdAt: '2026-07-01' }
    ];
    const events = [
        { kind: 'film_added', tmdb_id: film.tmdb_id, createdAt: '2026-07-01' },
        {
            kind: 'film_added',
            tmdb_id: film.tmdb_id,
            createdAt: '2026-07-01',
            snapshot: { membershipId: film.id, addedAt: '2026-07-01' }
        }
    ];
    assert.equal(computeStats({ chat, series: [], films: rows, events }, period).added.films, 2);
    events.push({ ...events[1] });
    assert.equal(computeStats({ chat, series: [], films: rows, events }, period).added.films, 2);
    const boundary = {
        kind: 'film_added',
        tmdb_id: film.tmdb_id,
        createdAt: '2027-01-01T00:00:01Z',
        snapshot: { membershipId: film.id, addedAt: '2026-12-31T20:59:59Z' }
    };
    assert.equal(
        computeStats(
            { chat, series: [], films: [{ ...film, createdAt: boundary.snapshot.addedAt }], events: [boundary] },
            period
        ).added.films,
        1
    );
});
