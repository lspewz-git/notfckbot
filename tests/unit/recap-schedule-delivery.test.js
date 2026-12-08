const { test } = require('node:test');
const assert = require('node:assert/strict');
const db = require('../../src/db');
const send = require('../../src/recap/send');
const schedule = require('../../src/recap/schedule');

test('a manual receipt never suppresses a new schedule; repeated ticks and restarts keep one receipt', async (t) => {
    const saved = { ...process.env };
    t.after(() => {
        for (const key of ['RECAP_SCHEDULE', 'RECAP_SCHEDULE_DAY', 'RECAP_SCHEDULE_HOUR']) {
            if (saved[key] === undefined) delete process.env[key];
            else process.env[key] = saved[key];
        }
    });
    const chat = { id: '1', username: '@SA1MON', timezone: 'Europe/Moscow' };
    const rows = [{ id: 1, chatId: '1', year: 2026, scheduleKey: '', status: 'sent' }];
    const matching = (where) => rows.filter((row) => Object.entries(where).every(([key, value]) => row[key] === value));
    t.mock.method(db.Chat, 'findAll', async () => [chat]);
    t.mock.method(db.Subscription, 'findAll', async () => [{ chatId: '1', since: '2026-01-01' }]);
    t.mock.method(db.Watchlist, 'findAll', async () => []);
    t.mock.method(db.ChatEvent, 'findAll', async () => []);
    t.mock.method(db.RecapSend, 'findAll', async ({ where }) => matching(where));
    t.mock.method(db.RecapSend, 'count', async ({ where }) => matching(where).length);
    t.mock.method(db.RecapSend, 'bulkCreate', async (added, options) => {
        assert.equal(options.ignoreDuplicates, true);
        for (const row of added) {
            if (!matching(row).length) rows.push({ id: rows.length + 1, status: 'queued', ...row });
        }
    });
    Object.assign(process.env, { RECAP_SCHEDULE: 'on', RECAP_SCHEDULE_DAY: '2026-12-28', RECAP_SCHEDULE_HOUR: '12' });
    assert.equal((await send.audience(2026)).sent, 1, 'manual sending still respects the annual receipt');
    assert.equal(await schedule.runSchedule(new Date('2026-12-28T09:00:00Z')), 1);
    assert.equal(rows[1].scheduleKey, '2026-12-28T12');
    rows[1].status = 'sent';
    assert.equal(await schedule.runSchedule(new Date('2026-12-28T09:10:00Z')), 0);
    // The persistent receipt, rather than a process-local flag, enforces uniqueness.
    assert.equal(await send.enqueue(['1'], 2026, '2026-12-28T12'), 0);
    process.env.RECAP_SCHEDULE_DAY = '2026-12-29';
    assert.equal(await schedule.runSchedule(new Date('2026-12-29T09:00:00Z')), 1);
    assert.equal(rows.length, 3);
    assert.equal(rows[0].status, 'sent', 'the original receipt survives');
    assert.equal((await send.progress(2026)).total, 1, 'the annual screen counts chats, not albums');
    assert.equal((await send.progress(2026, new Date(), '2026-12-28T12')).sent, 1);
});

test('schema migration keeps receipts and drops only the obsolete unique index after its replacement exists', async (t) => {
    const qi = db.RecapSend.sequelize.getQueryInterface();
    const index = (name, attributes, unique = true) => ({
        name,
        unique,
        fields: attributes.map((attribute) => ({ attribute }))
    });
    const indexes = [index('old', ['chatId', 'year']), index('PRIMARY', ['id']), index('other', ['year'], false)];
    t.mock.method(qi, 'showIndex', async () => indexes);
    const removed = [];
    t.mock.method(qi, 'removeIndex', async (_table, name) => removed.push(name));
    await assert.rejects(db.RecapSend.migrateScheduleIndex(), /index is missing/);
    assert.deepEqual(removed, []);
    indexes.push(index('new', ['chatId', 'year', 'scheduleKey']));
    await db.RecapSend.migrateScheduleIndex();
    assert.deepEqual(removed, ['old']);
    const unique = db.RecapSend.options.indexes.find((entry) => entry.unique);
    assert.deepEqual(unique.fields, ['chatId', 'year', 'scheduleKey']);
    assert.equal(db.RecapSend.rawAttributes.scheduleKey.defaultValue, '');
});

test('a later successful schedule cannot hide another active delivery in the annual progress or audience', async (t) => {
    t.mock.method(db.Chat, 'findAll', async () => [{ id: '1' }]);
    t.mock.method(db.Subscription, 'findAll', async () => [{ chatId: '1' }]);
    t.mock.method(db.Watchlist, 'findAll', async () => []);
    t.mock.method(db.ChatEvent, 'findAll', async () => []);
    t.mock.method(db.RecapSend, 'findAll', async () => [
        { id: 1, chatId: '1', status: 'queued' },
        { id: 2, chatId: '1', status: 'sent' }
    ]);
    assert.equal((await send.progress(2026)).queued, 1);
    assert.equal((await send.audience(2026)).queued, 1);
});
