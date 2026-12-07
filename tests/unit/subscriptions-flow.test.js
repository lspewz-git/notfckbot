const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Chat, Series, Subscription, Watchlist } = require('../../src/db');
const events = require('../../src/chat-events');
const subscriptions = require('../../src/bot/subscriptions');

function harness(t, count = 10) {
    t.mock.method(require('../../src/database'), 'transaction', async (work) => work({ LOCK: { UPDATE: 'UPDATE' } }));
    t.mock.method(require('../../src/db').ChatEvent, 'create', async () => {});
    let rows = Array.from({ length: count }, (_, i) => ({
        tmdb_id: `tv_${i}`,
        title: `Series ${String(i).padStart(2, '0')}`,
        status: 'Ended',
        Subscription: { notify_type: 'episode' }
    }));
    t.mock.method(Chat, 'findByPk', async (id) => {
        assert.equal(id, 555);
        return { Series: rows };
    });
    t.mock.method(Watchlist, 'findAll', async ({ where }) => {
        assert.deepEqual(where, { chatId: 555, notified: false });
        return [];
    });
    t.mock.method(Subscription, 'findOne', async ({ where }) => {
        assert.equal(where.chatId, 555);
        const series = rows.find((row) => row.tmdb_id === where.seriesId);
        return series ? { Series: series, notify_type: 'episode' } : null;
    });
    t.mock.method(Series, 'findByPk', async (id) => {
        const row = rows.find((row) => row.tmdb_id === id);
        return row ? { ...row, get: () => ({ ...row }) } : null;
    });
    t.mock.method(Subscription, 'destroy', async ({ where }) => {
        assert.equal(where.chatId, 555);
        const oldLength = rows.length;
        rows = rows.filter((row) => row.tmdb_id !== where.seriesId);
        return oldLength - rows.length;
    });
    t.mock.method(events, 'record', () => {});
    const actions = [];
    subscriptions.register({ action: (trigger, handler) => actions.push({ trigger, handler }) });
    const screen = { text: '', data: [], answer: null };
    const ctx = {
        chat: { id: 555, type: 'private' },
        from: { id: 555, first_name: 'Tester' },
        session: {},
        reply: async (text, options) => render(text, options),
        editMessageText: async (text, options) => render(text, options),
        answerCbQuery: async (answer) => {
            screen.answer = answer;
        }
    };
    const render = (text, options) => {
        screen.text = text;
        screen.data = options.reply_markup.inline_keyboard.flat().map((button) => button.callback_data);
    };
    return {
        ctx,
        screen,
        press: async (data) => {
            const action = actions.find(({ trigger }) =>
                typeof trigger === 'string' ? trigger === data : trigger.test(data)
            );
            assert.ok(action, `registered callback: ${data}`);
            ctx.match = typeof action.trigger === 'string' ? [data] : data.match(action.trigger);
            await action.handler(ctx);
            return screen;
        }
    };
}

test('completed overview -> settings -> card -> confirmation -> removal keeps page and back links', async (t) => {
    const { ctx, screen, press } = harness(t);
    await subscriptions.sendSubscriptionList(ctx);
    assert.ok(screen.data.includes('subs_ao_0'));
    await press('subs_ao_1');
    assert.match(screen.text, /Series 08/);
    assert.ok(screen.data.includes('subs_a_1'));
    assert.ok(screen.data.every((data) => !data.startsWith('subs_s_')));
    await press('subs_a_1');
    assert.ok(screen.data.includes('subs_s_tv_8_a1'));
    assert.ok(screen.data.includes('subs_ao_1'));
    await press('subs_s_tv_8_a1');
    assert.ok(screen.data.includes('subs_a_1'));
    await press('subs_cs_tv_8_a1');
    assert.deepEqual(screen.data, ['subs_us_tv_8_a1', 'subs_s_tv_8_a1']);
    await press('subs_us_tv_8_a1');
    assert.deepEqual(screen.data, ['subs_s_tv_9_a1', 'subs_a_0', 'subs_noop', 'subs_a_0', 'subs_ao_1']);
    await press('subs_us_tv_9_a1');
    assert.match(screen.text, /Настройка завершённых подписок/);
    assert.ok(screen.data.includes('subs_ao_0'), 'shrinking list clamps the page');
    await press('subs_ao_0');
    assert.match(screen.text, /Завершённые/);
    await press('subs_o');
    assert.match(screen.text, /Мои подписки/);
});

test('last removal and stale overview, settings and card callbacks fall back to overview', async (t) => {
    const { screen, press } = harness(t, 1);
    await press('subs_us_tv_0_a0');
    assert.match(screen.text, /пока нет подписок/);
    for (const callback of ['subs_ao_0', 'subs_a_0', 'subs_s_tv_0_a0']) {
        await press(callback);
        assert.match(screen.text, /пока нет подписок/);
        assert.deepEqual(screen.data, []);
    }
    assert.equal(screen.answer, 'Подписка уже удалена.');
});

test('archive loading failure answers the callback without editing the message', async (t) => {
    const { screen, press } = harness(t);
    t.mock.method(Chat, 'findByPk', async () => {
        throw new Error('offline');
    });
    await press('subs_ao_0');
    assert.equal(screen.answer, 'Ошибка загрузки списка.');
    assert.equal(screen.text, '');
});

test('a stale movie button returns to the current list after its release was processed', async (t) => {
    const { screen, press } = harness(t);
    t.mock.method(Watchlist, 'findOne', async ({ where }) => {
        assert.deepEqual(where, { id: '7', chatId: 555 });
        return { id: 7, title: 'Released film', notified: true, cinema_date: '2026-01-01' };
    });
    await press('subs_m_7_0');
    assert.doesNotMatch(screen.text, /Пришлю уведомление/);
    assert.match(screen.text, /Мои подписки/);
    assert.equal(screen.answer, 'Фильм больше не в списке ожидания.');
});

test('a waiting movie button still opens its card', async (t) => {
    const { screen, press } = harness(t);
    t.mock.method(Watchlist, 'findOne', async () => ({ id: 7, title: 'Waiting film', notified: false }));
    await press('subs_m_7_0');
    assert.match(screen.text, /Waiting film/);
    assert.match(screen.text, /Пришлю уведомление/);
    assert.ok(screen.data.includes('subs_cm_7_0'));
});
