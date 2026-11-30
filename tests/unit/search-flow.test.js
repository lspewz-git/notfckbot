/**
 * The bot's search, end to end on a fake Telegram: the handlers of src/bot/search.js run for real,
 * TMDB and the database are stubbed. Checks what the chat ends up with at each step — one message
 * that turns from the list into a card and back, never a pile of them. Run: npm run test:unit
 */
const { test, mock, beforeEach } = require('node:test');
const assert = require('node:assert/strict');

const tmdb = require('../../src/api/tmdb');
const kinopoisk = require('../../src/api/kinopoisk');
const { Chat, Series, Subscription, Watchlist } = require('../../src/db');
mock.method(require('../../src/database'), 'transaction', async (work) => work({ LOCK: { UPDATE: 'UPDATE' } }));

// --- TMDB and the database, stubbed ---
const film = (id, title, date) => ({ media_type: 'movie', id, title, release_date: date });
const RESULTS = [
    film(1, 'Курьер', '2026-12-18'),
    film(2, 'Курьер', '2019-11-08'),
    { media_type: 'tv', id: 3, name: 'Курьер', first_air_date: '2023-01-01' },
    ...Array.from({ length: 4 }, (_, i) => film(10 + i, `Фильм ${i}`, '2001-01-01'))
];
const DETAILS = {
    'movie:1': {
        id: 1,
        title: 'Курьер',
        release_date: '2099-12-18',
        status: 'Post Production',
        poster_path: '/a.jpg',
        // A cinema Release unlike TMDB's own release_date: the date the card and the confirmation must share
        release_dates: { results: [{ iso_3166_1: 'US', release_dates: [{ type: 3, release_date: '2099-11-01' }] }] }
    },
    // Out already; opened only by the poster test, so its poster isn't cached by another test
    'movie:2': { id: 2, title: 'Курьер', release_date: '2019-11-08', status: 'Released', poster_path: '/b.jpg' },
    'tv:3': {
        id: 3,
        name: 'Курьер',
        first_air_date: '2023-01-01',
        number_of_seasons: 1,
        status: 'Returning Series',
        poster_path: null,
        last_episode_to_air: { season_number: 1, episode_number: 4, name: 'Четвёртая' }
    }
};
mock.method(tmdb, 'searchMulti', async () => RESULTS);
mock.method(tmdb, 'getDetails', async (id, type) => DETAILS[`${type}:${id}`]);
mock.method(tmdb, 'getDetailsCached', async (id, type) => DETAILS[`${type}:${id}`]);
mock.method(kinopoisk, 'kinopoiskQuick', async () => ({ kinopoiskId: null, ru: kinopoisk.NO_DATES }));
// Recorded: the list prefetches each film's Kinopoisk ID for its card
const kinopoiskAsked = [];
mock.method(kinopoisk, 'findKinopoiskId', async (tmdbId) => {
    kinopoiskAsked.push(tmdbId);
    return null;
});

let db;
beforeEach(() => {
    db = { series: new Map(), subs: [], watchlist: [] };
});
mock.method(Chat, 'findByPk', async () => ({ id: 555 }));
mock.method(Series, 'findByPk', async (id) => db.series.get(id) || null);
mock.method(Series, 'findOrCreate', async ({ where, defaults }) => {
    if (!db.series.has(where.tmdb_id))
        db.series.set(where.tmdb_id, { tmdb_id: where.tmdb_id, ...defaults, update: async () => {} });
    return [db.series.get(where.tmdb_id), false];
});
mock.method(Subscription, 'findOne', async ({ where }) => db.subs.find((s) => s.seriesId === where.seriesId) || null);
mock.method(Subscription, 'findOrCreate', async ({ where, defaults }) => {
    const sub = { ...where, ...defaults, update: async () => {} };
    db.subs.push(sub);
    return [sub, true];
});
mock.method(Watchlist, 'findOne', async () => null);
mock.method(Watchlist, 'findOrCreate', async ({ where, defaults }) => {
    const entry = { ...where, ...defaults };
    db.watchlist.push(entry);
    return [entry, true];
});

// --- A fake bot that records handlers, and a fake chat that records what is on screen ---
function fakeBot() {
    const actions = [];
    let onText = null;
    const bot = {
        // Like Telegraf: several middlewares per button, each calling the next
        action: (trigger, ...fns) =>
            actions.push([
                trigger,
                (ctx) =>
                    fns.reduceRight(
                        (next, fn) => () => fn(ctx, next),
                        async () => {}
                    )()
            ]),
        on: (event, fn) => {
            if (event === 'text') onText = fn;
        }
    };
    require('../../src/bot/search').register(bot);
    return { actions, onText: () => onText };
}

function fakeChat() {
    let nextId = 100;
    // id -> { kind: 'text' | 'photo', text, buttons }
    const screen = new Map();
    const buttons = (extra) => (extra.reply_markup ? extra.reply_markup.inline_keyboard.flat() : []);
    // What each photo was sent as: a URL, or Telegram's file id of an earlier upload
    const photosSent = [];
    // Pop-up answers to button presses (show_alert), newest last
    const alerts = [];
    const post = (kind, text, extra = {}) => {
        const id = nextId++;
        const message = { message_id: id, ...(kind === 'photo' ? { photo: [{ file_id: `file-${id}` }] } : {}) };
        screen.set(message.message_id, { kind, text, buttons: buttons(extra) });
        return message;
    };
    const ctxFor = (message, extra = {}) => ({
        chat: { id: 555 },
        from: { id: 777 },
        state: {},
        callbackQuery: message ? { message } : undefined,
        answerCbQuery: async (text, opts) => {
            if (opts && opts.show_alert) alerts.push(text);
        },
        reply: async (text, opts) => post('text', text, opts),
        replyWithHTML: async (text, opts) => post('text', text, opts),
        replyWithPhoto: async (photo, opts) => {
            photosSent.push(photo);
            return post('photo', opts.caption, opts);
        },
        sendChatAction: async () => {},
        deleteMessage: async () => screen.delete(message.message_id),
        editMessageText: async (text, opts) => {
            const m = screen.get(message.message_id);
            if (!m || m.kind !== 'text') throw new Error('Bad Request: there is no text in the message to edit');
            screen.set(message.message_id, { kind: 'text', text, buttons: buttons(opts) });
        },
        telegram: { deleteMessage: async (chatId, id) => screen.delete(id) },
        ...extra
    });
    return { screen, ctxFor, photosSent, alerts };
}

/** Presses the button whose callback data is `data` on message `id`, as user `fromId`. */
async function press(bot, chat, id, data, fromId = 777) {
    const message = { message_id: id, ...(chat.screen.get(id).kind === 'photo' ? { photo: [{}] } : {}) };
    assert.ok(
        chat.screen.get(id).buttons.some((b) => b.callback_data === data),
        `no "${data}" button on message ${id}`
    );
    for (const [trigger, fn] of bot.actions) {
        const match = typeof trigger === 'string' ? (trigger === data ? [data] : null) : data.match(trigger);
        if (match) return fn({ ...chat.ctxFor(message, { from: { id: fromId } }), match });
    }
    throw new Error(`no handler for ${data}`);
}

const only = (chat) => {
    assert.equal(chat.screen.size, 1, `one search message on screen, not ${chat.screen.size}`);
    const [[id, m]] = chat.screen;
    return { id, ...m };
};

test('query → list → page 2 → card → back → card → subscribe, always one message', async () => {
    const bot = fakeBot();
    const chat = fakeChat();
    const { setState } = require('../../src/bot/state');
    const userCtx = chat.ctxFor(null, { message: { text: 'курьер' } });
    setState(userCtx, { state: 'waiting_for_search' });

    await bot.onText()(userCtx, async () => {});
    let screen = only(chat);
    assert.equal(screen.kind, 'text');
    assert.match(screen.text, /«курьер» — 7 вариантов/);
    assert.equal(screen.buttons.filter((b) => b.callback_data.startsWith('card_')).length, 5);

    // Page 2: the same message, edited
    await press(bot, chat, screen.id, 'page_1');
    const page2 = only(chat);
    assert.equal(page2.id, screen.id);
    assert.match(page2.buttons.map((b) => b.text).join(' '), /2 \/ 2/);

    // Back to page 1 and open a film: the list gives way to a photo card
    await press(bot, chat, page2.id, 'page_0');
    await press(bot, chat, screen.id, 'card_movie_1');
    screen = only(chat);
    assert.equal(screen.kind, 'photo');
    assert.match(screen.text, /Релиз:/);

    // Back: the card gives way to the list, on the page it was on
    await press(bot, chat, screen.id, 'back_to_results');
    screen = only(chat);
    assert.equal(screen.kind, 'text');
    assert.match(screen.buttons.map((b) => b.text).join(' '), /1 \/ 2/);

    // A series without a poster: a text card, then subscribing turns it into the confirmation
    await press(bot, chat, screen.id, 'card_tv_3');
    screen = only(chat);
    assert.match(screen.text, /Как уведомлять\?/);
    assert.equal(db.series.size, 0, 'opening a card saves nothing');
    await press(bot, chat, screen.id, 'sub_set_tv_3_season');
    screen = only(chat);
    assert.match(screen.text, /Вы успешно подписались на <b>«Курьер»<\/b>/);
    assert.deepEqual(
        db.subs.map((s) => [s.seriesId, s.notify_type]),
        [['tv_3', 'season']]
    );
    assert.ok(db.series.has('tv_3'), 'the series is saved on subscribing');
});

test('edit errors keep the search message and release its button guard for the next press', async () => {
    const bot = fakeBot();
    const chat = fakeChat();
    const ctxFor = chat.ctxFor;
    let editError = null;
    chat.ctxFor = (message, extra) => {
        const ctx = ctxFor(message, extra);
        const edit = ctx.editMessageText;
        ctx.editMessageText = async (...args) => {
            if (editError) throw editError;
            return edit(...args);
        };
        return ctx;
    };
    const userCtx = chat.ctxFor(null, { message: { text: 'курьер' } });
    require('../../src/bot/state').setState(userCtx, { state: 'waiting_for_search' });
    await bot.onText()(userCtx, async () => {});
    const original = only(chat);

    editError = new Error('Bad Request: message is not modified');
    await press(bot, chat, original.id, 'page_1');
    assert.deepEqual(only(chat), original);
    editError = new Error('Bad Request: message to edit not found');
    await assert.rejects(press(bot, chat, original.id, 'page_1'), (caught) => caught === editError);
    assert.deepEqual(only(chat), original);
    editError = null;
    await press(bot, chat, original.id, 'page_1');
    assert.equal(only(chat).id, original.id);
    assert.match(
        only(chat)
            .buttons.map((b) => b.text)
            .join(' '),
        /2 \/ 2/
    );
});

test('adding a film from its photo card replaces the card with the confirmation', async () => {
    const bot = fakeBot();
    const chat = fakeChat();
    const { setState } = require('../../src/bot/state');
    const userCtx = chat.ctxFor(null, { message: { text: 'курьер' } });
    setState(userCtx, { state: 'waiting_for_search' });
    await bot.onText()(userCtx, async () => {});

    await press(bot, chat, only(chat).id, 'card_movie_1');
    const releaseLine = (text) => text.split('\n').find((l) => l.startsWith('📅 Релиз'));
    const cardRelease = releaseLine(only(chat).text);
    await press(bot, chat, only(chat).id, 'watchlist_add_movie_1');
    const screen = only(chat);
    assert.equal(screen.kind, 'text');
    assert.match(screen.text, /добавлен в список ожидания/);
    // The same Release as the card (not TMDB's raw release_date), so the two never disagree
    assert.match(cardRelease, /1 ноября 2099/);
    assert.equal(releaseLine(screen.text), cardRelease);
    assert.equal(db.watchlist.length, 1);
});

test('a new search removes the previous one, so there is still one message', async () => {
    const bot = fakeBot();
    const chat = fakeChat();
    const { setState } = require('../../src/bot/state');
    for (const q of ['курьер', 'курьер 2']) {
        const ctx = chat.ctxFor(null, { message: { text: q } });
        setState(ctx, { state: 'waiting_for_search' });
        await bot.onText()(ctx, async () => {});
    }
    assert.match(only(chat).text, /«курьер 2»/);
});

test('a new search also removes one that has lapsed: its message is still on screen', async () => {
    const bot = fakeBot();
    const chat = fakeChat();
    const { setState } = require('../../src/bot/state');
    const search = async (q) => {
        const ctx = chat.ctxFor(null, { message: { text: q } });
        setState(ctx, { state: 'waiting_for_search' });
        await bot.onText()(ctx, async () => {});
    };
    const realNow = Date.now;
    let now = realNow();
    Date.now = () => now;
    try {
        await search('курьер');
        now += 45 * 60 * 1000;
        await search('курьер 2');
    } finally {
        Date.now = realNow;
    }
    assert.match(only(chat).text, /«курьер 2»/);
});

test('a search lapses 30 minutes after its last press; pressing keeps it alive', async () => {
    const bot = fakeBot();
    const chat = fakeChat();
    const { setState } = require('../../src/bot/state');
    const userCtx = chat.ctxFor(null, { message: { text: 'курьер' } });
    setState(userCtx, { state: 'waiting_for_search' });
    await bot.onText()(userCtx, async () => {});
    const list = only(chat);
    const realNow = Date.now;
    let now = realNow();
    Date.now = () => now;
    try {
        // Every 20 minutes a press: 40 minutes in all, still there
        now += 20 * 60 * 1000;
        await press(bot, chat, list.id, 'page_1');
        now += 20 * 60 * 1000;
        await press(bot, chat, list.id, 'page_0');
        assert.equal(chat.alerts.length, 0);
        // Then 31 minutes without one: gone
        now += 31 * 60 * 1000;
        await press(bot, chat, list.id, 'page_1');
        assert.match(chat.alerts.at(-1), /поиск устарел/);
    } finally {
        Date.now = realNow;
    }
});

test('a button on a search this user no longer has (expired, or before a restart) leaves it alone', async () => {
    const bot = fakeBot();
    const chat = fakeChat();
    const card = await chat.ctxFor(null).replyWithPhoto('x', {
        caption: 'card',
        reply_markup: { inline_keyboard: [[{ text: '⬅️ К результатам', callback_data: 'back_to_results' }]] }
    });
    await press(bot, chat, card.message_id, 'back_to_results');
    assert.equal(only(chat).text, 'card', 'the message is untouched');
    assert.match(chat.alerts.at(-1), /поиск устарел/);
});

test('the search lives with its message: another participant can page it (who may is access.js)', async () => {
    const bot = fakeBot();
    const chat = fakeChat();
    const { setState } = require('../../src/bot/state');
    const userCtx = chat.ctxFor(null, { message: { text: 'курьер' } });
    setState(userCtx, { state: 'waiting_for_search' });
    await bot.onText()(userCtx, async () => {});

    await press(bot, chat, only(chat).id, 'page_1', 888);
    assert.match(
        only(chat)
            .buttons.map((b) => b.text)
            .join(' '),
        /2 \/ 2/
    );
    await press(bot, chat, only(chat).id, 'page_0', 888);
    await press(bot, chat, only(chat).id, 'card_tv_3', 888);
    assert.match(only(chat).text, /Как уведомлять/);
    // The card someone else opened is still the starter's, should the chat go back to "owner"
    const { ownerOf } = require('../../src/bot/access');
    assert.equal(ownerOf(555, only(chat).id), 777);
    // ...and the one who started it can still go back to the list
    await press(bot, chat, only(chat).id, 'back_to_results');
    assert.match(only(chat).text, /«курьер»/);
});

test('a poster opened before is sent by its Telegram file id, not downloaded again', async () => {
    const bot = fakeBot();
    const chat = fakeChat();
    const { setState } = require('../../src/bot/state');
    const userCtx = chat.ctxFor(null, { message: { text: 'курьер' } });
    setState(userCtx, { state: 'waiting_for_search' });
    await bot.onText()(userCtx, async () => {});

    await press(bot, chat, only(chat).id, 'card_movie_2');
    await press(bot, chat, only(chat).id, 'back_to_results');
    await press(bot, chat, only(chat).id, 'card_movie_2');
    assert.equal(chat.photosSent[0], 'https://image.tmdb.org/t/p/w500/b.jpg');
    assert.match(chat.photosSent[1], /^file-\d+$/);
    assert.equal(only(chat).kind, 'photo');
});

test('a double tap on a result opens one card, not two', async () => {
    const bot = fakeBot();
    const chat = fakeChat();
    const { setState } = require('../../src/bot/state');
    const userCtx = chat.ctxFor(null, { message: { text: 'курьер' } });
    setState(userCtx, { state: 'waiting_for_search' });
    await bot.onText()(userCtx, async () => {});

    const list = only(chat).id;
    await Promise.all([press(bot, chat, list, 'card_tv_3'), press(bot, chat, list, 'card_tv_3')]);
    assert.equal(only(chat).kind, 'text');
    assert.match(only(chat).text, /Как уведомлять/);
});

test('a double tap on "subscribe" subscribes once', async () => {
    const bot = fakeBot();
    const chat = fakeChat();
    const { setState } = require('../../src/bot/state');
    const userCtx = chat.ctxFor(null, { message: { text: 'курьер' } });
    setState(userCtx, { state: 'waiting_for_search' });
    await bot.onText()(userCtx, async () => {});
    await press(bot, chat, only(chat).id, 'card_tv_3');

    const card = only(chat).id;
    await Promise.all([press(bot, chat, card, 'sub_set_tv_3_episode'), press(bot, chat, card, 'sub_set_tv_3_episode')]);
    assert.equal(db.subs.length, 1);
    assert.match(only(chat).text, /Вы успешно подписались/);
});

test("the list prefetches every film's Kinopoisk ID, out or not: its card needs it for the Russian dates", async () => {
    const bot = fakeBot();
    const chat = fakeChat();
    const { setState } = require('../../src/bot/state');
    const userCtx = chat.ctxFor(null, { message: { text: 'курьер' } });
    setState(userCtx, { state: 'waiting_for_search' });
    kinopoiskAsked.length = 0;
    await bot.onText()(userCtx, async () => {});
    for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0));
    assert.ok(kinopoiskAsked.includes('movie_1'), 'the film not out yet too');
    assert.ok(!kinopoiskAsked.includes('tv_3'), 'not for a series');
});

test('a group prompt: Cancel under it, the menu kept, only the asker can cancel, nothing posted', async () => {
    const bot = fakeBot();
    const chat = fakeChat();
    const { recordOwner } = require('../../src/bot/access');
    const { askForQuery } = require('../../src/bot/search');
    const group = { id: 555, type: 'group' };
    const asker = chat.ctxFor(null, { chat: group });
    // What access.js does for every reply in a group: the message is the asker's
    const reply = asker.reply;
    asker.reply = async (...args) => {
        const m = await reply(...args);
        recordOwner(group.id, m.message_id, 777);
        return m;
    };
    let markup = null;
    const sent = asker.reply;
    asker.reply = async (text, extra) => {
        markup = extra.reply_markup;
        return sent(text, extra);
    };
    await askForQuery(asker, { reply_markup: { keyboard: [['❌ Отмена']] } });
    assert.equal(asker.session.state, 'waiting_for_search');
    assert.ok(!markup.keyboard, 'the shared reply keyboard is left alone');
    const prompt = only(chat);
    assert.deepEqual(
        prompt.buttons.map((b) => b.callback_data),
        ['cancel_prompt']
    );

    // Someone else: a pop-up, the prompt stays
    await press(bot, chat, prompt.id, 'cancel_prompt', 888);
    assert.match(chat.alerts.at(-1), /другой участник/);
    assert.equal(chat.screen.size, 1);

    // The asker: the prompt goes, nothing new in the chat, the search state ends
    const message = { message_id: prompt.id };
    const ctx = { ...chat.ctxFor(message), session: asker.session };
    const [, cancel] = bot.actions.find(([t]) => t === 'cancel_prompt');
    await cancel(ctx);
    assert.equal(chat.screen.size, 0);
    assert.equal(ctx.session.state, 'idle');
});

test('a private prompt keeps the reply keyboard it is given', async () => {
    const chat = fakeChat();
    const { askForQuery } = require('../../src/bot/search');
    const ctx = chat.ctxFor(null, { chat: { id: 1, type: 'private' } });
    let extra = null;
    ctx.reply = async (text, e) => (extra = e);
    const keyboard = { reply_markup: { keyboard: [['❌ Отмена']] } };
    await askForQuery(ctx, keyboard);
    assert.equal(extra, keyboard);
});

test('button data sent by hand for a title the search did not find: nothing is asked or saved', async () => {
    const bot = fakeBot();
    const chat = fakeChat();
    const { setState } = require('../../src/bot/state');
    const userCtx = chat.ctxFor(null, { message: { text: 'курьер' } });
    setState(userCtx, { state: 'waiting_for_search' });
    await bot.onText()(userCtx, async () => {});
    const { id } = only(chat);
    const before = [tmdb.getDetails, tmdb.getDetailsCached, kinopoisk.kinopoiskQuick].map((f) => f.mock.callCount());

    // Like press(), without requiring the button to be on screen
    const send = (data) => {
        for (const [trigger, fn] of bot.actions) {
            const match = typeof trigger === 'string' ? (trigger === data ? [data] : null) : data.match(trigger);
            if (match) return fn({ ...chat.ctxFor({ message_id: id }), match });
        }
        throw new Error(`no handler for ${data}`);
    };
    for (const data of ['card_movie_550', 'card_tv_1399', 'sub_set_tv_1399_episode', 'watchlist_add_movie_550']) {
        await send(data);
    }
    assert.deepEqual(
        [tmdb.getDetails, tmdb.getDetailsCached, kinopoisk.kinopoiskQuick].map((f) => f.mock.callCount()),
        before,
        'neither TMDB nor Kinopoisk is asked'
    );
    assert.equal(chat.alerts.length, 4);
    assert.match(chat.alerts[0], /Этот поиск устарел/);
    assert.deepEqual([db.series.size, db.subs.length, db.watchlist.length], [0, 0, 0]);
    assert.equal(only(chat).id, id, 'the list stays as it was');
});

test('button data sent by hand: only a plain series or film id reaches subscribing and the waiting list', () => {
    const bot = fakeBot();
    const handled = (data) =>
        [...bot.actions].some(([trigger]) => (typeof trigger === 'string' ? trigger === data : trigger.test(data)));
    assert.equal(handled('sub_set_tv_3_season'), true);
    assert.equal(handled('watchlist_add_movie_1'), true);
    for (const data of [
        'sub_set_tv_1_2_episode',
        'sub_set_movie_550_episode',
        'sub_set_person_1_episode',
        'sub_set_tv_0_episode',
        'watchlist_add_tv_1399',
        'watchlist_add_movie_1_2',
        'watchlist_add_person_1'
    ]) {
        assert.equal(handled(data), false, data);
    }
});
