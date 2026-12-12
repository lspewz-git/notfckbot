const { test } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../../src/db');
const events = require('../../src/chat-events');
const tmdb = require('../../src/api/tmdb');
const kp = require('../../src/api/kinopoisk');
const outbox = require('../../src/cron/outbox');

function filmCheck(t) {
    const file = require.resolve('../../src/cron/films');
    delete require.cache[file];
    t.after(() => delete require.cache[file]);
    return require(file).checkWatchlistReleases;
}

function standIns(t, chat) {
    const sent = [];
    const bot = { telegram: { sendMessage: async (...args) => sent.push(args) } };
    t.mock.method(db.Chat, 'findByPk', async () => chat);
    t.mock.method(db.PendingMessage, 'findAll', async () => []);
    for (const model of [db.SendFailure, db.SentNotification]) {
        t.mock.method(model, 'create', async () => {});
        t.mock.method(model, 'destroy', async () => 0);
    }
    t.mock.method(events, 'record', () => {});
    return { bot, sent };
}

for (const [savedMode, currentMode, expected] of [
    ['episode', 'season', 0],
    ['season', 'episode', 1]
]) {
    test(`current ${currentMode} mode replaces the old ${savedMode} snapshot`, async (t) => {
        const { bot, sent } = standIns(t, { id: '1', timezone: 'Europe/Moscow' });
        await outbox.flushPending(bot);
        t.mock.method(db.Subscription, 'findOne', async () => ({ chatId: '1', notify_type: currentMode }));
        const item = {
            tmdb_id: 'tv_1',
            title: 'Audit',
            last_season: 1,
            last_episode: 1,
            completed_season: 0,
            Chats: [{ id: '1', Subscription: { id: 12, notify_type: savedMode } }],
            update: async () => {}
        };
        await require('../../src/cron/series').notifyNewEpisodes(bot, item, {
            last_episode_to_air: { season_number: 1, episode_number: 2, name: 'Two' },
            seasons: [{ season_number: 1, episode_count: 10 }],
            next_episode_to_air: { season_number: 1, episode_number: 3 }
        });
        assert.equal(sent.length, expected);
    });
}

test('a current disabled digital switch stops an old enabled snapshot', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-08T15:00:00Z') });
    const currentChat = { id: '1', timezone: 'Europe/Moscow', notify_digital: false, digital_since: null };
    const { bot, sent } = standIns(t, currentChat);
    await outbox.flushPending(bot);
    t.mock.method(db.Watchlist, 'findOne', async () => ({ chatId: '1' }));
    t.mock.method(tmdb, 'getDetails', async () => ({
        status: 'Released',
        title: 'Audit',
        origin_country: ['US'],
        digital_release_date: '2026-12-08',
        digital_release_country: 'US'
    }));
    t.mock.method(kp, 'findKinopoiskId', async () => null);
    t.mock.method(kp, 'lookupKinopoiskId', async () => ({ id: null, failed: false }));
    const entry = {
        id: 3,
        tmdb_id: 'movie_1',
        title: 'Audit',
        notified: true,
        digital_notified: false,
        release_rule_version: 1,
        ru_checked_at: new Date(),
        Chat: { ...currentChat, notify_digital: true, digital_since: '2026-12-01' },
        async update(fields) {
            Object.assign(this, fields);
        }
    };
    t.mock.method(db.Watchlist, 'findAll', async () => [entry]);
    await filmCheck(t)(bot);
    assert.equal(sent.length, 0);
});

for (const change of ['timezone', 'since', 'main']) {
    test(`film eligibility respects ${change} changed while watch links were loading`, async (t) => {
        t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-08T20:59:59Z') });
        const chat = {
            id: '1',
            timezone: change !== 'since' ? 'Asia/Kamchatka' : 'Europe/Moscow',
            notify_digital: true,
            digital_since: '2026-12-01'
        };
        const { bot, sent } = standIns(t, chat);
        t.mock.method(db.Chat, 'findByPk', async () => ({ ...chat }));
        await outbox.flushPending(bot);
        t.mock.method(db.Watchlist, 'findOne', async () => ({ chatId: '1' }));
        const date = change !== 'since' ? '2026-12-09' : '2026-12-08';
        t.mock.method(tmdb, 'getDetails', async () => ({
            status: 'Released',
            title: 'Audit',
            origin_country: ['US'],
            digital_release_date: date,
            digital_release_country: 'US'
        }));
        let resume;
        let reached;
        const barrier = new Promise((resolve) => {
            reached = resolve;
        });
        const held = new Promise((resolve) => {
            resume = resolve;
        });
        t.mock.method(kp, 'findKinopoiskId', async () => {
            reached();
            await held;
            return null;
        });
        const entry = {
            id: 3,
            tmdb_id: 'movie_1',
            title: 'Audit',
            notified: change !== 'main',
            digital_notified: false,
            release_rule_version: 1,
            ru_checked_at: new Date(),
            Chat: { ...chat },
            async update(fields) {
                Object.assign(this, fields);
            }
        };
        t.mock.method(db.Watchlist, 'findAll', async () => [entry]);
        const checking = filmCheck(t)(bot);
        await Promise.race([barrier, checking.then(() => assert.fail('watch-link lookup was not reached'))]);
        if (change !== 'since') chat.timezone = 'Europe/Moscow';
        else {
            t.mock.timers.tick(2000);
            chat.digital_since = '2026-12-09';
        }
        resume();
        await checking;
        assert.equal(sent.length, 0);
        assert.equal(entry.notified, change !== 'main');
        assert.equal(entry.digital_notified, change === 'since', 'future local dates remain pending');
    });
}

test('group migration preserves a hidden-chat preference under the new id', async (t) => {
    const sequelize = require('../../src/database');
    t.mock.method(sequelize, 'transaction', async (fn) => fn({}));
    const old = { id: '-100', type: 'group', username: 'Audit' };
    t.mock.method(db.Chat, 'findByPk', async (id) =>
        String(id) === '-100'
            ? {
                  ...old,
                  get: () => old,
                  destroy: async () => {}
              }
            : null
    );
    t.mock.method(db.Chat, 'create', async () => {});
    for (const name of [
        'Subscription',
        'Watchlist',
        'PendingMessage',
        'HeldNotification',
        'ChatEvent',
        'RecapSend',
        'AlertRecipient',
        'SendFailure',
        'SentNotification'
    ]) {
        t.mock.method(db[name], 'findAll', async () => []);
        t.mock.method(db[name], 'update', async () => {});
        t.mock.method(db[name], 'destroy', async () => 0);
    }
    t.mock.method(db.AlertRecipient, 'findByPk', async () => null);
    let pref = { userId: '1', chatId: '-100' };
    t.mock.method(db.HiddenChat, 'findAll', async () => [pref]);
    t.mock.method(db.HiddenChat, 'destroy', async () => 0);
    t.mock.method(db.HiddenChat, 'bulkCreate', async (rows) => {
        [pref] = rows;
    });
    await require('../../src/chat-migration').migrateChat('-100', '-200');
    assert.equal(pref.chatId, '-200');
});

test('deleting a background waits for concurrent selections and clears their references', async (t) => {
    const cacache = require('cacache');
    const backgrounds = require('../../src/recap/backgrounds');
    const id = '0123456789abcdef';
    let deleted = false;
    let selected = null;
    let resume;
    let reached;
    const barrier = new Promise((resolve) => {
        reached = resolve;
    });
    const held = new Promise((resolve) => {
        resume = resolve;
    });
    t.mock.method(cacache, 'get', async () => ({ data: deleted ? null : Buffer.from('fake') }));
    cacache.get.info = async () => (deleted ? null : { integrity: 'fake' });
    t.mock.method(cacache, 'ls', async () => ({}));
    t.mock.method(cacache.rm, 'entry', async () => {
        deleted = true;
    });
    t.mock.method(cacache.rm, 'content', async () => {});
    t.mock.method(db.RecapLook, 'upsert', async (row) => {
        reached();
        await held;
        selected = row.background;
    });
    t.mock.method(db.RecapLook, 'update', async () => {
        selected = null;
    });
    const settings = Array.from({ length: 8 }, () => backgrounds.setCardLook(1, { background: id }));
    await barrier;
    const deleting = backgrounds.removeBackground(id);
    resume();
    await Promise.all(settings);
    assert.equal(await deleting, true);
    assert.equal(deleted, true);
    assert.equal(selected, null);
    await assert.rejects(backgrounds.setCardLook(1, { background: id }), /No such picture/);
});
