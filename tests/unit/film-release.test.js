const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
    releaseDate,
    isReleased,
    onlineDate,
    isOnline,
    storedDates,
    initialReleaseState
} = require('../../src/film-release');

const movie = (events, fields = {}) => ({
    status: 'Released',
    origin_country: ['US'],
    release_date: '2026-09-04',
    release_dates: {
        results: events.map(([country, type, date, note]) => ({
            iso_3166_1: country,
            release_dates: [{ type, note, release_date: `${date}T00:00:00Z` }]
        }))
    },
    ...fields
});

test('Artificial waits for the US limited run despite Released status and Early Access', () => {
    const film = movie([
        ['US', 1, '2026-10-05', 'New York Film Festival'],
        ['US', 2, '2026-12-25'],
        ['US', 2, '2026-12-15', 'Early Access'],
        ['US', 3, '2027-01-08']
    ]);
    assert.equal(isReleased(film, {}, '2026-12-15'), false);
    assert.equal(storedDates(film).cinema_date, '2026-12-25');
    assert.equal(isReleased(film, {}, '2026-12-25'), true);
});

test('preview-only events cannot supply fallback cinema dates or suppress digital releases', () => {
    const { firstRelease } = require('../../src/api/tmdb');
    const film = movie(
        [
            ['RU', 2, '2026-12-10', 'IMAX Sneak Preview'],
            ['RU', 3, '2026-12-11', 'ADVANCE screenings'],
            ['RU', 4, '2026-12-26', 'Early Access']
        ],
        { origin_country: ['RU'] }
    );
    for (const type of [2, 3]) assert.equal(firstRelease(film.release_dates, type, 'RU').date, null);
    assert.equal(storedDates(film).cinema_ru_date, null);
    assert.equal(firstRelease(film.release_dates, 4).date, '2026-12-26');
    assert.equal(releaseDate(film).date, '2026-12-26');
});

test('failed film queue persistence leaves the release pending for the next check', async (t) => {
    const db = require('../../src/db');
    const tmdb = require('../../src/api/tmdb');
    const kp = require('../../src/api/kinopoisk');
    const details = movie([['US', 3, '2020-01-01']]);
    t.mock.method(tmdb, 'getDetails', async () => details);
    t.mock.method(kp, 'findKinopoiskId', async () => null);
    t.mock.method(kp, 'lookupKinopoiskId', async () => ({ id: null, failed: false }));
    t.mock.method(db.Chat, 'findByPk', async () => ({ id: 10, timezone: 'Europe/Moscow' }));
    for (const model of [db.SendFailure, db.SentNotification]) {
        t.mock.method(model, 'create', async () => {});
        t.mock.method(model, 'destroy', async () => 0);
    }
    t.mock.method(db.PendingMessage, 'findAll', async () => []);
    const bot = {
        telegram: {
            sendMessage: async () => {
                throw Object.assign(new Error('flood'), {
                    response: { error_code: 429, parameters: { retry_after: 61 } }
                });
            }
        }
    };
    await require('../../src/cron/outbox').flushPending(bot);
    t.after(() => require('../../src/cron/outbox').flushPending(bot));
    const entry = {
        id: 1,
        tmdb_id: 'movie_1',
        title: 'Film',
        notified: false,
        digital_notified: true,
        release_rule_version: 1,
        ru_checked_at: new Date(),
        Chat: { id: 10, timezone: 'Europe/Moscow' },
        async update(fields) {
            Object.assign(this, fields);
        }
    };
    t.mock.method(db.Watchlist, 'findAll', async () => [entry]);
    t.mock.method(db.Watchlist, 'findOne', async () => ({ chatId: 10 }));
    const queued = [];
    let queueFails = true;
    t.mock.method(db.PendingMessage, 'create', async (fields) => {
        if (queueFails) throw new Error('queue unavailable');
        queued.push(fields);
    });
    const { checkWatchlistReleases } = require('../../src/cron/films');
    await checkWatchlistReleases(bot);
    assert.equal(entry.notified, false);
    queueFails = false;
    await checkWatchlistReleases(bot);
    assert.equal(entry.notified, true);
    assert.equal(queued.length, 1);
    assert.equal(queued[0].chatId, 10);
});

test('a festival status cannot announce How to Rob a Bank before its actual cinema date', () => {
    const film = movie([
        ['US', 1, '2026-09-04'],
        ['BE', 3, '2026-11-11'],
        ['FR', 3, '2026-11-11'],
        ['RU', 3, '2027-02-18']
    ]);
    assert.deepEqual(releaseDate(film), { date: '2026-11-11', country: 'BE', countries: ['BE', 'FR'] });
    assert.equal(isReleased(film, {}, '2026-11-08'), false);
    assert.equal(isReleased(film, {}, '2026-11-11'), true);
});

test('limited cinema counts, including a film with no wide release at all', () => {
    const dune = movie([
        ['FR', 2, '2026-12-15'],
        ['FR', 3, '2026-12-16']
    ]);
    assert.equal(releaseDate(dune).date, '2026-12-15');
    assert.equal(releaseDate(movie([['NZ', 2, '2026-03-05']])).date, '2026-03-05');
});

test('the world release: one early market does not lead, the home country and Russia do', () => {
    const wave = ['AR', 'BR', 'GB'].map((code) => [code, 2, '2026-11-25']);
    // Cliff Booth: Azerbaijan alone a day ahead of 20+ countries
    assert.equal(releaseDate(movie([['AZ', 3, '2026-11-24'], ...wave])).date, '2026-11-25');
    assert.equal(releaseDate(movie([['AZ', 3, '2026-11-24'], ...wave.slice(1)])).date, '2026-11-24');
    assert.equal(releaseDate(movie([['US', 3, '2026-11-20'], ...wave])).date, '2026-11-20');
    assert.equal(releaseDate(movie([['RU', 3, '2026-11-20'], ...wave])).date, '2026-11-20');
    // Only within a week of the first release
    assert.equal(releaseDate(movie([['AZ', 3, '2026-11-17'], ...wave])).date, '2026-11-17');
});

test('Russian films use Russia, regardless of an earlier foreign screening or language', () => {
    const film = movie(
        [
            ['US', 3, '2026-11-01'],
            ['RU', 3, '2026-12-10']
        ],
        { origin_country: ['RU'], original_language: 'en' }
    );
    assert.equal(releaseDate(film).date, '2026-12-10');
    assert.equal(releaseDate(film, { premiere: '2026-12-17' }).date, '2026-12-17');
    assert.equal(releaseDate({ ...film, release_dates: { results: [] } }), null);
});

test('both signs are mandatory: no seven-day bypass, no generic/festival date fallback', () => {
    const film = movie([['US', 3, '2026-01-01']], { status: 'Post Production' });
    assert.equal(isReleased(film, {}, '2026-11-08'), false);
    assert.equal(isReleased({ ...film, status: 'Canceled' }, {}, '2026-11-08'), false);
    assert.equal(isReleased(movie([['US', 1, '2026-01-01']]), {}, '2026-11-08'), false);
    assert.equal(isReleased({ status: 'Released', release_date: '2020-01-01' }, {}, '2026-11-08'), false);
});

test('no 45-day estimate: an unknown digital release stays unknown after cinema', () => {
    const film = movie([['RU', 3, '2026-12-10']], { origin_country: ['RU'] });
    assert.equal(onlineDate(film), null);
    assert.equal(isOnline(film, {}, '2027-01-24'), false);
    const dates = storedDates(film);
    assert.equal(dates.premiere_digital, '2026-12-10');
    assert.equal(dates.online_date, null);
    assert.equal(dates.online_estimate, false);
});

test('stored dates preserve factual release status independently of the planned date', () => {
    const planned = movie([['US', 3, '2026-01-01']], { status: 'Post Production' });
    assert.equal(storedDates(planned).release_status, 'Post Production');
    assert.equal(storedDates({ ...planned, status: 'Released' }).release_status, 'Released');
    assert.equal(storedDates({}).release_status, null);
});

test('digital date and country are selected together, independently of cinema', () => {
    const film = movie([
        ['US', 3, '2026-08-28'],
        ['AU', 4, '2026-08-01'],
        ['US', 4, '2026-09-01']
    ]);
    assert.equal(onlineDate(film).date, '2026-08-01');
    assert.equal(onlineDate(film).country, 'AU');
    assert.equal(isOnline(film, {}, '2026-08-01'), true);
    assert.equal(isReleased(film, {}, '2026-08-01'), false);
});

test('initial migration silently baselines past releases and restores prematurely closed future films', () => {
    const future = movie([['US', 2, '2026-12-25']]);
    const past = movie([
        ['US', 2, '2026-01-01'],
        ['US', 4, '2026-02-01']
    ]);
    assert.deepEqual(initialReleaseState(future, {}, '2026-11-08'), {
        notified: false,
        digital_notified: false,
        release_rule_version: 1
    });
    assert.deepEqual(initialReleaseState(past, {}, '2026-11-08'), {
        notified: true,
        digital_notified: true,
        release_rule_version: 1
    });
});

test('a digital-only film uses its known digital event as the main release, without guessing', () => {
    const film = movie([
        ['US', 1, '2026-01-01'],
        ['US', 4, '2026-02-01']
    ]);
    assert.equal(releaseDate(film).date, '2026-02-01');
    assert.equal(isReleased(film, {}, '2026-01-31'), false);
    assert.equal(isReleased(film, {}, '2026-02-01'), true);
});

test('migration preserves a notified historical film if the source no longer provides release dates', () => {
    const film = { status: 'Released', release_dates: { results: [] } };
    assert.equal(initialReleaseState(film, {}, '2026-11-08', { notified: true }).notified, true);
});
