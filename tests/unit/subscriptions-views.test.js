/**
 * The screens of "Мои подписки" (src/bot/subscriptions-views.js): what each shows and where its
 * buttons lead. Pure functions: no Telegram or database. Run: npm run test:unit
 */
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const views = require('../../src/bot/subscriptions-views');

const buttons = (view) => view.keyboard.reply_markup.inline_keyboard.map((row) => row.map((b) => b.text));
const callbacks = (view) => view.keyboard.reply_markup.inline_keyboard.flat().map((b) => b.callback_data);

const serial = (title, extra = {}) => ({
    kind: 'series',
    id: `tv_${title.length}`,
    title,
    status: 'Returning Series',
    notifyType: 'episode',
    ...extra
});
const movie = (title) => ({ kind: 'movie', id: 7, title, year: 2026, date: '2026-12-01' });

describe('the overview', () => {
    test('serials and waiting films under their own headings; settings, archive and history buttons', () => {
        const view = views.buildOverview({
            active: [serial('Пацаны'), movie('Дюна')],
            archived: [serial('Во все тяжкие', { status: 'Ended' })]
        });
        assert.match(view.text, /^📺 <b>Мои подписки<\/b> · 2/);
        assert.ok(view.text.indexOf('<b>Сериалы</b>') < view.text.indexOf('<b>Фильмы в ожидании</b>'));
        assert.match(view.text, /• Пацаны — 🔔 Каждая серия/);
        assert.match(view.text, /• Дюна \(2026\) — 📅/);
        assert.deepEqual(buttons(view), [['⚙️ Настроить подписки'], ['🗄 Завершённые (1)'], ['📅 Календарь']]);
    });

    test('a long list is cut at 40 lines, pointing to the settings', () => {
        const active = Array.from({ length: 45 }, (_, i) => serial(`Сериал ${i}`));
        const view = views.buildOverview({ active, archived: [] });
        assert.match(view.text, /…и ещё 5 — все есть в настройках/);
    });

    test('titles are escaped', () => {
        const view = views.buildOverview({ active: [serial('A <b> & C')], archived: [] });
        assert.match(view.text, /• A &lt;b&gt; &amp; C/);
    });

    test('long titles fit Telegram with an accurate omitted count and settings access', () => {
        for (const title of ['A'.repeat(112), '<&😀>'.repeat(40)]) {
            const active = Array.from({ length: 40 }, () => serial(title));
            const view = views.buildOverview({ active, archived: [] });
            assert.ok(view.text.length <= 4096);
            const shown = view.text.split('\n').filter((line) => line.startsWith('• '));
            assert.ok(shown.length > 0 && shown.length < active.length);
            assert.match(view.text, new RegExp(`…и ещё ${active.length - shown.length} — все есть в настройках`));
            assert.ok(
                shown.every(
                    (line) => line === `• ${require('../../src/constants').escapeHtml(title)} — 🔔 Каждая серия`
                )
            );
            assert.ok(callbacks(view).includes('subs_p_0'));
        }
    });
});

describe('the lists', () => {
    test('settings: pages of eight, the arrows wrap around, each item opens its card', () => {
        const active = Array.from({ length: 10 }, (_, i) => serial(`Сериал ${i}`, { id: `tv_${i}` }));
        const view = views.buildSettingsView({ active }, 1);
        assert.match(view.text, /Страница 2 из 2/);
        const data = callbacks(view);
        assert.deepEqual(data.slice(0, 2), ['subs_s_tv_8_1', 'subs_s_tv_9_1']);
        assert.ok(data.includes('subs_p_0'), 'back to page 1');
        assert.equal(data.at(-1), 'subs_o');
    });

    test('a page past the end shows the last one', () => {
        const view = views.buildSettingsView({ active: [serial('Пацаны')] }, 5);
        assert.doesNotMatch(view.text, /Страница/);
        assert.equal(callbacks(view)[0], 'subs_s_tv_6_0');
    });

    test('the archive overview lists titles and opens settings without item buttons', () => {
        const view = views.buildArchiveView({ archived: [serial('Лост', { status: 'Ended', id: 'tv_4607' })] }, 0);
        assert.match(view.text, /отмеченные в каталоге/);
        assert.doesNotMatch(view.text, /Новых серий у этих сериалов не будет/);
        assert.match(view.text, /• Лост — 🏁 Завершён/);
        assert.deepEqual(callbacks(view), ['subs_a_0', 'subs_o']);
        assert.equal(callbacks(views.buildOverview({ active: [], archived: [serial('Лост')] }))[0], 'subs_ao_0');
        assert.equal(views.isArchiveLoc('a0'), true);
        assert.equal(views.isArchiveLoc('0'), false);
    });

    test('archive overview and settings keep the same clamped page and separate navigation', () => {
        const archived = Array.from({ length: 10 }, (_, i) =>
            serial(`Сериал <${i}>`, { id: `tv_${i}`, status: 'Canceled' })
        );
        const overview = views.buildArchiveView({ archived }, 99);
        assert.match(overview.text, /• Сериал &lt;8&gt; — ⛔ Отменён/);
        assert.match(overview.text, /Страница 2 из 2/);
        assert.deepEqual(callbacks(overview), ['subs_a_1', 'subs_ao_0', 'subs_noop', 'subs_ao_0', 'subs_o']);
        const settings = views.buildArchiveSettingsView({ archived }, 99);
        assert.deepEqual(callbacks(settings), [
            'subs_s_tv_8_a1',
            'subs_s_tv_9_a1',
            'subs_a_0',
            'subs_noop',
            'subs_a_0',
            'subs_ao_1'
        ]);
        assert.deepEqual(callbacks(views.buildArchiveView({ archived: [] }, 0)), ['subs_o']);
    });
});

describe('the cards', () => {
    test('a running series: the three modes, the current one ticked; back goes to the list it came from', () => {
        const view = views.buildSeriesCard(
            { tmdb_id: 'tv_1', title: 'Пацаны', status: 'Returning Series' },
            'season',
            'a2'
        );
        assert.deepEqual(buttons(view).slice(0, 3), [
            ['🔔 Каждая серия'],
            ['✅ 📦 Весь сезон'],
            ['🆕 1-я серия + Сезон']
        ]);
        assert.ok(callbacks(view).includes('subs_a_2'));
        assert.ok(callbacks(view).includes('subs_cs_tv_1_a2'));
    });

    test('a finished series: no modes, only removal', () => {
        const view = views.buildSeriesCard({ tmdb_id: 'tv_1', title: 'Лост', status: 'Ended' }, 'episode', '0');
        assert.match(view.text, /По данным каталога/);
        assert.doesNotMatch(view.text, /новых серий не будет/);
        assert.deepEqual(buttons(view), [['❌ Удалить', '⬅️ К списку']]);
    });

    test('a waiting film: selected Release and known digital date; legacy guesses are hidden', () => {
        const row = {
            id: 9,
            title: 'Как ограбить банк',
            year: 2026,
            premiere_digital: '2026-11-11',
            cinema_date: '2026-11-11',
            cinema_country: 'BE',
            cinema_ru_date: '2027-02-18',
            online_date: '2026-12-26',
            online_estimate: true
        };
        const card = views.buildMovieCard(row, '0').text;
        assert.match(card, /📅 Релиз: <b>11 ноября 2026 г\.<\/b> \(Бельгия\)/);
        assert.match(card, /В кино в России: <b>18 февраля 2027 г\.<\/b>/);
        assert.match(card, /Дата цифрового релиза неизвестна/);
        assert.doesNotMatch(card, /примерно|45 дней/);

        const exact = views.buildMovieCard(
            {
                ...row,
                online_date: '2026-12-23',
                online_estimate: false,
                digital_date: '2026-12-23',
                digital_country: 'US'
            },
            '0'
        ).text;
        assert.match(exact, /💻 Цифровой релиз: <b>23 декабря 2026 г\.<\/b> \(США\)/);
        assert.doesNotMatch(exact, /примерно|45 дней/);
    });

    test('confirmations: yes removes, no returns to the card', () => {
        const unsub = views.buildUnsubscribeConfirm({ title: 'Пацаны', status: 'Ended' }, 'tv_1', '3');
        assert.match(unsub.text, /Уведомления об изменении статуса и новых сериях приходить перестанут/);
        assert.deepEqual(callbacks(unsub), ['subs_us_tv_1_3', 'subs_s_tv_1_3']);

        const remove = views.buildWatchlistRemoveConfirm(null, 9, 'a0');
        assert.match(remove.text, /Удалить <b>фильм<\/b>/, 'a film already gone still gets a sensible text');
        assert.deepEqual(callbacks(remove), ['subs_um_9_a0', 'subs_m_9_a0']);
    });
});
