/**
 * A group that became a supergroup (src/chat-migration.js, src/bot/migration.js, the fallback in
 * src/delivery.js): its data moves to the new id, the new chat's own rows win, a second call finds
 * nothing, and a send to the old id follows the move. The tables are in memory.
 * Run: npm run test:unit
 */
const { test, describe, mock, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');

const sequelize = require('../../src/database');
const db = require('../../src/db');
const events = require('../../src/chat-events');

const MODELS = [
    'Subscription',
    'Watchlist',
    'PendingMessage',
    'HeldNotification',
    'ChatEvent',
    'RecapSend',
    'AlertRecipient',
    'SendFailure',
    'SentNotification',
    'HiddenChat'
];
let chats;
let tables;

/** Rows matching a where of plain values or arrays of values. */
const matches = (rowValues, where) =>
    Object.entries(where).every(([k, v]) =>
        Array.isArray(v) ? v.map(String).includes(String(rowValues[k])) : String(rowValues[k]) === String(v)
    );

const stubs = [];
const stub = (object, name, impl) => stubs.push(mock.method(object, name, impl));
after(() => {
    for (const m of stubs.reverse()) m.mock.restore();
});

stub(sequelize, 'transaction', async (fn) => fn({}));
const chatRow = (values) => ({
    ...values,
    get: () => ({ ...values }),
    async update(changes) {
        Object.assign(values, changes);
    },
    async destroy() {
        chats.delete(String(values.id));
    }
});
stub(db.Chat, 'findByPk', async (id) => (chats.has(String(id)) ? chatRow(chats.get(String(id))) : null));
stub(db.Chat, 'create', async (values) => {
    chats.set(String(values.id), { ...values });
});
for (const name of MODELS) {
    stub(db[name], 'findAll', async ({ where }) => tables[name].filter((r) => matches(r, where)));
    stub(db[name], 'destroy', async ({ where }) => {
        tables[name] = tables[name].filter((r) => !matches(r, where));
    });
    stub(db[name], 'update', async (changes, { where }) => {
        for (const r of tables[name]) if (matches(r, where)) Object.assign(r, changes);
    });
}

stub(db.AlertRecipient, 'findByPk', async (id) => tables.AlertRecipient.find((r) => r.chatId === String(id)) || null);
stub(db.HiddenChat, 'bulkCreate', async (rows, { ignoreDuplicates }) => {
    for (const row of rows) {
        const exists = tables.HiddenChat.some((r) => matches(r, row));
        if (exists && !ignoreDuplicates) throw new Error('Duplicate hidden chat');
        if (!exists) tables.HiddenChat.push(row);
    }
});

const { migrateChat } = require('../../src/chat-migration');
const { migrationOf } = require('../../src/bot/migration');
const { deliver, classify } = require('../../src/delivery');

beforeEach(() => {
    chats = new Map([
        ['-100', { id: '-100', type: 'group', username: 'Club', quiet_start: 23, quiet_end: 8, timezone: 'Asia/Omsk' }]
    ]);
    tables = Object.fromEntries(MODELS.map((m) => [m, []]));
    tables.Subscription.push({ chatId: '-100', seriesId: 'tv_1' }, { chatId: '-100', seriesId: 'tv_2' });
    tables.Watchlist.push({ chatId: '-100', tmdb_id: 'movie_1' });
    tables.HeldNotification.push({ chatId: '-100' });
    tables.PendingMessage.push({ chatId: '-100' });
    tables.ChatEvent.push({ chatId: '-100', kind: 'subscribed' });
    tables.RecapSend.push({ chatId: '-100', year: 2026, status: 'queued' });
    // The owners' group gets the alerts (src/alerts/)
    tables.AlertRecipient.push({ chatId: '-100', preset: 'all' });
    // A notification that didn't reach it: the dashboard's list names the group by its new id
    tables.SendFailure.push({ chatId: '-100', status: 'gave_up' });
    // And one that did, listed the same way
    tables.SentNotification.push({ chatId: '-100', kind: 'episode' });
    tables.HiddenChat.push({ chatId: '-100', userId: '10' });
});

describe('moving a group to its supergroup', () => {
    test('a new hidden-chat preference inserted during migration does not abort the move', async (t) => {
        const read = db.HiddenChat.findAll;
        t.mock.method(db.HiddenChat, 'findAll', async (options) => {
            const rows = await read(options);
            tables.HiddenChat.push({ chatId: '-1001', userId: '10', own: true });
            return rows;
        });
        await migrateChat('-100', '-1001');
        assert.equal(chats.has('-100'), false);
        assert.deepEqual(tables.HiddenChat, [{ chatId: '-1001', userId: '10', own: true }]);
    });
    test('different recap schedules in the same year survive migration', async () => {
        chats.set('-1001', { id: '-1001', type: 'supergroup', username: 'Club' });
        tables.RecapSend = [
            { chatId: '-100', year: 2026, scheduleKey: '', status: 'sent' },
            { chatId: '-100', year: 2026, scheduleKey: '2026-12-08T7', status: 'sent' },
            { chatId: '-100', year: 2026, scheduleKey: '2026-12-28T12', status: 'queued' },
            { chatId: '-1001', year: 2026, scheduleKey: '2026-12-08T7', status: 'sent', own: true }
        ];
        await migrateChat('-100', '-1001');
        assert.equal(tables.RecapSend.length, 3);
        assert.ok(tables.RecapSend.every((row) => row.chatId === '-1001'));
        assert.deepEqual(tables.RecapSend.map((row) => row.scheduleKey).sort(), ['', '2026-12-08T7', '2026-12-28T12']);
    });
    test('everything goes to the new id with the group’s settings; the old chat is gone', async () => {
        assert.equal(await migrateChat(-100, -1001), true);
        assert.equal(chats.has('-100'), false);
        const moved = chats.get('-1001');
        assert.equal(moved.type, 'supergroup');
        assert.equal(moved.username, 'Club');
        assert.deepEqual([moved.quiet_start, moved.quiet_end, moved.timezone], [23, 8, 'Asia/Omsk']);
        for (const name of MODELS) {
            assert.ok(tables[name].length > 0, name);
            assert.ok(
                tables[name].every((r) => r.chatId === '-1001'),
                `${name} moved`
            );
        }
    });

    test('the supergroup already has some of it: its own rows win, no duplicates; a second call finds nothing', async () => {
        // The bot saw the supergroup first and someone subscribed there already
        chats.set('-1001', { id: '-1001', type: 'supergroup', username: 'Club' });
        tables.Subscription.push({ chatId: '-1001', seriesId: 'tv_1', own: true });
        tables.RecapSend.push({ chatId: '-1001', year: 2026, status: 'sent', own: true });
        tables.AlertRecipient.push({ chatId: '-1001', preset: 'critical', own: true });
        tables.HiddenChat.push({ chatId: '-1001', userId: '10', own: true }, { chatId: '-100', userId: '20' });
        await migrateChat('-100', '-1001');
        assert.deepEqual(tables.Subscription.map((r) => r.seriesId).sort(), ['tv_1', 'tv_2']);
        assert.ok(tables.Subscription.find((r) => r.seriesId === 'tv_1').own);
        assert.deepEqual(tables.RecapSend, [{ chatId: '-1001', year: 2026, status: 'sent', own: true }]);
        assert.deepEqual(tables.AlertRecipient, [{ chatId: '-1001', preset: 'critical', own: true }]);
        assert.deepEqual(tables.HiddenChat, [
            { chatId: '-1001', userId: '10', own: true },
            { chatId: '-1001', userId: '20' }
        ]);
        // The group's settings carried over to the existing row
        assert.equal(chats.get('-1001').timezone, 'Asia/Omsk');
        assert.equal(await migrateChat('-100', '-1001'), false);
    });

    test("whether the bot is in the chat is the supergroup's own, not the old group's", async () => {
        // Telegram may say the bot left the old group as it closes
        Object.assign(chats.get('-100'), { bot_status: 'removed', bot_status_at: new Date(), bot_status_by: '@ann' });
        chats.set('-1001', { id: '-1001', type: 'supergroup', username: 'Club', bot_status: 'active' });
        await migrateChat('-100', '-1001');
        assert.equal(chats.get('-1001').bot_status, 'active');
        assert.equal(chats.get('-1001').bot_status_by, undefined);
        assert.equal(chats.get('-1001').timezone, 'Asia/Omsk');
    });

    test('events recorded but not written yet go under the new id too', async () => {
        events.record('-100', { kind: 'used', detail: 'search' });
        await migrateChat('-100', '-1001');
        assert.ok(events.unwritten().some((e) => String(e.chatId) === '-1001' && e.detail === 'search'));
        assert.ok(!events.unwritten().some((e) => String(e.chatId) === '-100'));
    });
});

describe('noticing the move', () => {
    test('the service message in either chat names both ids', () => {
        assert.deepEqual(migrationOf({ message: { chat: { id: -100 }, migrate_to_chat_id: -1001 } }), {
            from: -100,
            to: -1001
        });
        assert.deepEqual(migrationOf({ message: { chat: { id: -1001 }, migrate_from_chat_id: -100 } }), {
            from: -100,
            to: -1001
        });
        assert.equal(migrationOf({ message: { chat: { id: -100 }, text: 'hi' } }), null);
        assert.equal(migrationOf({ callback_query: {} }), null);
    });

    const upgraded = () =>
        Object.assign(new Error('Bad Request: group chat was upgraded to a supergroup chat'), {
            description: 'Bad Request: group chat was upgraded to a supergroup chat',
            response: {
                error_code: 400,
                description: 'Bad Request: group chat was upgraded to a supergroup chat',
                parameters: { migrate_to_chat_id: -1001 }
            }
        });

    test('a send to the old id: the error says where it went', () => {
        assert.deepEqual(classify(upgraded()), { kind: 'moved', to: '-1001' });
    });

    test('a send the bot missed the move for: data moved, the message goes to the supergroup, once', async () => {
        const tried = [];
        const bot = {
            telegram: {
                sendMessage: async (chatId) => {
                    tried.push(String(chatId));
                    if (String(chatId) === '-100') throw upgraded();
                }
            }
        };
        const result = await deliver(bot, '-100', 'Новая серия', { wait: async () => {} });
        assert.equal(result.status, 'sent');
        assert.deepEqual(tried, ['-100', '-1001']);
        assert.ok(chats.has('-1001'));
        // What the caller keeps about it (the queue, the failures) goes under the new id
        assert.equal(result.chatId, '-1001');
    });

    test("a move that fails: what's kept about the send stays under the old id, where the data is", async (t) => {
        t.mock.method(sequelize, 'transaction', async () => {
            throw new Error('database down');
        });
        const bot = {
            telegram: {
                sendMessage: async (chatId) => {
                    if (String(chatId) === '-100') throw upgraded();
                }
            }
        };
        const result = await deliver(bot, '-100', 'Новая серия', { wait: async () => {} });
        assert.equal(result.status, 'sent');
        assert.equal(result.chatId, '-100');
    });
});
