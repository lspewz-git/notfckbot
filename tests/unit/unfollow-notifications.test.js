const { test } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../../src/db');
const events = require('../../src/chat-events');
const tmdb = require('../../src/api/tmdb');
const kp = require('../../src/api/kinopoisk');
const outbox = require('../../src/cron/outbox');

function standIns(t) {
    const sent = [];
    const bot = { telegram: { sendMessage: async (...args) => sent.push(args) } };
    t.mock.method(db.Chat, 'findByPk', async (id) => ({ id, timezone: 'Europe/Moscow' }));
    t.mock.method(db.PendingMessage, 'findAll', async () => []);
    for (const model of [db.SendFailure, db.SentNotification]) {
        t.mock.method(model, 'create', async () => {});
        t.mock.method(model, 'destroy', async () => 0);
    }
    t.mock.method(events, 'record', () => {});
    return { bot, sent };
}

test('a series removed while its catalog was loading gets no episode or status notification', async (t) => {
    const { bot, sent } = standIns(t);
    await outbox.flushPending(bot);
    t.mock.method(db.Subscription, 'findOne', async () => null);
    const item = {
        tmdb_id: 'tv_1',
        title: 'Series',
        last_season: 1,
        last_episode: 1,
        completed_season: 0,
        Chats: [{ id: '1', Subscription: { id: 12, notify_type: 'episode' } }],
        update: async () => {}
    };
    const series = require('../../src/cron/series');
    await series.notifyNewEpisodes(bot, item, {
        last_episode_to_air: { season_number: 1, episode_number: 2, name: 'Episode' },
        seasons: [{ season_number: 1, episode_count: 10 }],
        next_episode_to_air: { season_number: 1, episode_number: 3 }
    });
    await series.notifyStatusChange(bot, item, 'Returning Series', 'Ended');
    assert.equal(sent.length, 0);
});

test('a migrated subscription keeps its identity; a deleted and re-added one cannot receive its old event', async (t) => {
    const { bot, sent } = standIns(t);
    await outbox.flushPending(bot);
    t.mock.method(db.Subscription, 'findOne', async ({ where }) => (where.id === 12 ? { chatId: '-200' } : null));
    const event = { tmdb_id: 'tv_1', detail: 'episode', snapshot: { membershipId: 12 } };
    assert.equal((await outbox.notify(bot, '-100', 'Episode', { event })).status, 'sent');
    assert.equal(String(sent[0][0]), '-200');
    t.mock.method(db.Subscription, 'findOne', async () => null);
    assert.equal((await outbox.notify(bot, '-100', 'Old episode', { event })).status, 'unfollowed');
    assert.equal(sent.length, 1);
});

test('a film removed during catalog loading is not announced or marked notified', async (t) => {
    const { bot, sent } = standIns(t);
    await outbox.flushPending(bot);
    t.mock.method(db.Watchlist, 'findOne', async () => null);
    t.mock.method(tmdb, 'getDetails', async () => ({
        status: 'Released',
        title: 'Film',
        origin_country: ['US'],
        release_dates: {
            results: [{ iso_3166_1: 'US', release_dates: [{ type: 3, release_date: '2020-01-01T00:00:00Z' }] }]
        }
    }));
    t.mock.method(kp, 'findKinopoiskId', async () => null);
    t.mock.method(kp, 'lookupKinopoiskId', async () => ({ id: null, failed: false }));
    const entry = {
        id: 3,
        tmdb_id: 'movie_1',
        title: 'Film',
        notified: false,
        digital_notified: true,
        release_rule_version: 1,
        ru_checked_at: new Date(),
        Chat: { id: '1', timezone: 'Europe/Moscow' },
        async update(fields) {
            Object.assign(this, fields);
        }
    };
    t.mock.method(db.Watchlist, 'findAll', async () => [entry]);
    await require('../../src/cron/films').checkWatchlistReleases(bot);
    assert.equal(sent.length, 0);
    assert.equal(entry.notified, false);
});

test('queued and overnight notifications retain identity and are dropped after unfollow', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-07T10:00:00Z') });
    const { bot, sent } = standIns(t);
    t.mock.method(db.Subscription, 'findOne', async () => ({ chatId: '1' }));
    t.mock.method(db.Chat, 'findByPk', async (id) => ({
        id,
        timezone: 'Europe/Moscow',
        quiet_start: 0,
        quiet_end: 23
    }));
    const held = [];
    t.mock.method(db.HeldNotification, 'create', async (row) => held.push(row));
    const event = { tmdb_id: 'tv_1', detail: 'episode', snapshot: { membershipId: 12 } };
    await outbox.flushPending(bot);
    assert.equal(
        (await outbox.notify(bot, '1', 'Episode', { event, line: 'Episode', label: 'Series' })).status,
        'held'
    );
    assert.equal(held[0].membershipId, 12);
    let removed = 0;
    t.mock.method(db.Subscription, 'findOne', async () => null);
    const row = {
        ...held[0],
        id: 1,
        createdAt: new Date(),
        attempts: 0,
        destroy: async () => {
            removed++;
        }
    };
    t.mock.method(db.PendingMessage, 'findAll', async () => [row]);
    await outbox.flushPending(bot);
    t.mock.method(db.HeldNotification, 'findAll', async () => [row]);
    t.mock.method(db.HeldNotification, 'destroy', async () => 0);
    t.mock.method(db.HeldNotification, 'update', async () => {});
    await require('../../src/cron/held').releaseHeld(bot, new Date('2026-12-07T20:30:00Z'));
    assert.equal(sent.length, 0);
    assert.equal(removed, 2);
    assert.equal(await outbox.followingChat('1', 'tv_1', null), null, 'legacy rows with a title also respect unfollow');
});

test('a queued send keeps membership identity and follows its later group migration', async (t) => {
    const { bot, sent } = standIns(t);
    t.mock.method(db.Subscription, 'findOne', async () => ({ chatId: '1' }));
    await outbox.flushPending(bot);
    bot.telegram.sendMessage = async () => {
        throw Object.assign(new Error('flood'), {
            response: { error_code: 429, parameters: { retry_after: 61 } }
        });
    };
    let queued;
    t.mock.method(db.PendingMessage, 'create', async (row) => {
        queued = row;
    });
    const event = { tmdb_id: 'tv_1', detail: 'status', snapshot: { membershipId: 12 } };
    assert.equal((await outbox.notify(bot, '1', 'Episode', { event })).status, 'failed');
    assert.equal(queued.membershipId, 12);
    assert.equal(queued.app_target, undefined, 'status notices keep their existing button policy');
    assert.equal(queued.membershipTarget, 'tv_1');
    t.mock.method(db.Subscription, 'findOne', async () => ({ chatId: '-200' }));
    let removed = 0;
    t.mock.method(db.PendingMessage, 'findAll', async () => [
        {
            ...queued,
            attempts: 0,
            createdAt: new Date(),
            destroy: async () => {
                removed++;
            }
        }
    ]);
    bot.telegram.sendMessage = async (...args) => sent.push(args);
    await outbox.flushPending(bot);
    assert.equal(String(sent[0][0]), '-200');
    assert.equal(removed, 1);
});

test('a held status notice keeps membership identity without acquiring a WebApp button', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-07T10:00:00Z') });
    const { bot, sent } = standIns(t);
    t.mock.method(db.Subscription, 'findOne', async () => ({ chatId: '1' }));
    t.mock.method(db.Chat, 'findByPk', async (id) => ({
        id,
        timezone: 'Europe/Moscow',
        quiet_start: 0,
        quiet_end: 23
    }));
    let held;
    t.mock.method(db.HeldNotification, 'create', async (row) => {
        held = row;
    });
    await outbox.flushPending(bot);
    const event = { tmdb_id: 'tv_1', detail: 'status', snapshot: { membershipId: 12 } };
    assert.equal((await outbox.notify(bot, '1', 'Status', { event, line: 'Status', label: 'Series' })).status, 'held');
    assert.equal(held.membershipTarget, 'tv_1');
    assert.equal(held.app_target, undefined);
    t.mock.method(db.Chat, 'findByPk', async (id) => ({ id, timezone: 'Europe/Moscow' }));
    t.mock.method(db.HeldNotification, 'findAll', async () => [{ ...held, id: 1 }]);
    t.mock.method(db.HeldNotification, 'destroy', async () => 0);
    const mark = t.mock.method(db.HeldNotification, 'update', async () => {});
    await require('../../src/cron/held').releaseHeld(bot);
    assert.equal(sent.length, 1);
    assert.equal(mark.mock.callCount(), 1);
});
