/**
 * Looking up a title's Kinopoisk ID: Kinopoisk first when IMDb is known, Wikidata otherwise. A found ID is
 * kept, a failure is not asked again for a while, and two lookups at once make one.
 * Run: npm run test:unit
 */
const { test, mock, beforeEach } = require('node:test');
const { setImmediate } = require('node:timers');
const assert = require('node:assert/strict');
const axios = require('axios');
const { log } = require('../../src/log');

process.env.KINOPOISK_API_KEY = 'test-key';

// What each source does, set per test: Wikidata knows nothing, the API rejects the key
let requests;
let wikidataKnows;
let apiKnows;
mock.method(axios, 'get', async (url, options) => {
    requests.push(url.includes('wikidata') ? 'wikidata' : 'kinopoisk');
    if (url.includes('wikidata')) {
        const bindings = wikidataKnows ? [{ kp: { value: String(wikidataKnows) } }] : [];
        return { data: { results: { bindings } } };
    }
    if (apiKnows && options.params.imdbId === 'tt123') return { data: { items: [{ kinopoiskId: apiKnows }] } };
    throw Object.assign(new Error('Request failed with status code 401'), { response: { status: 401 } });
});

const { findKinopoiskId, knownKinopoiskId } = require('../../src/api/kinopoisk');

beforeEach(() => {
    requests = [];
    wikidataKnows = null;
    apiKnows = null;
});

test('cached misses leave background slots free for later films', async () => {
    for (let i = 0; i < 2; i++) {
        for (let id = 9100; id < 9106; id++) knownKinopoiskId('movie_' + id);
        await new Promise((resolve) => setImmediate(resolve));
    }
    assert.equal(requests.length, 6);
});

test('a healthy Kinopoisk answer does not wait for Wikidata', async (t) => {
    const sources = [];
    t.mock.method(axios, 'get', async (url) => {
        sources.push(url.includes('wikidata') ? 'wikidata' : 'kinopoisk');
        return { data: { items: [{ kinopoiskId: 435 }] } };
    });
    assert.equal(await findKinopoiskId('movie_8001', 'tt8001'), 435);
    assert.deepEqual(sources, ['kinopoisk']);
});

test('lookup errors name the failed source and its network code', async (t) => {
    const errors = [];
    t.mock.method(log, 'error', (line) => errors.push(line));
    t.mock.method(axios, 'get', async () => {
        throw Object.assign(new Error('simulated timeout'), { code: 'ECONNABORTED' });
    });
    assert.equal(await findKinopoiskId('movie_8002', 'tt8002'), null);
    assert.ok(errors.some((line) => /Wikidata.*ECONNABORTED/.test(line)));
    assert.ok(errors.some((line) => /Kinopoisk API.*ECONNABORTED/.test(line)));
});

test('all Kinopoisk and Wikidata requests explicitly bypass environment proxies', async (t) => {
    const configs = [];
    t.mock.method(axios, 'get', async (_url, config) => {
        configs.push(config);
        return { data: { items: [], results: { bindings: [] } } };
    });
    const kp = require('../../src/api/kinopoisk');
    await kp.lookupKinopoiskId('movie_8003', 'tt8003');
    await kp.russianDates(8003);
    await kp.checkKinopoiskKey('fake-key');
    assert.equal(configs.length, 4);
    assert.ok(configs.every((config) => config.proxy === false && !config.httpsAgent));
});

test('an IMDb id upgrades a recent background miss, including an in-flight lookup', async () => {
    apiKnows = 12464471;
    assert.equal(knownKinopoiskId('movie_4001'), null);
    assert.equal(await findKinopoiskId('movie_4001', 'tt123'), 12464471);
    assert.equal(knownKinopoiskId('movie_4001'), 12464471);
    assert.deepEqual(requests, ['wikidata', 'kinopoisk']);
});

test('a lookup that failed is not repeated right away (a page of search results asks often)', async () => {
    assert.equal(await findKinopoiskId('movie_1001', 'tt1'), null);
    assert.deepEqual(requests, ['kinopoisk', 'wikidata']);
    assert.equal(await findKinopoiskId('movie_1001', 'tt1'), null);
    assert.deepEqual(requests, ['kinopoisk', 'wikidata'], 'answered from memory');
});

test('two lookups of one title at once make one', async () => {
    await Promise.all([findKinopoiskId('movie_1002', 'tt2'), findKinopoiskId('movie_1002', 'tt2')]);
    assert.deepEqual(requests, ['kinopoisk', 'wikidata']);
});

test('a found ID is kept: no second request', async () => {
    wikidataKnows = 435;
    assert.equal(await findKinopoiskId('movie_1003', 'tt3'), 435);
    assert.equal(await findKinopoiskId('movie_1003', 'tt3'), 435);
    assert.deepEqual(requests, ['kinopoisk', 'wikidata']);
});

test('the history asks again once a miss has expired, instead of keeping the search link for good', async () => {
    const realNow = Date.now;
    try {
        assert.equal(knownKinopoiskId('movie_3003'), null);
        await new Promise((resolve) => setTimeout(resolve, 0));
        assert.deepEqual(requests, ['wikidata'], 'looked up in the background');
        assert.equal(knownKinopoiskId('movie_3003'), null);
        await new Promise((resolve) => setTimeout(resolve, 0));
        assert.deepEqual(requests, ['wikidata'], 'a fresh miss is not asked again');

        // Seven hours on, Wikidata has learned the film
        wikidataKnows = 4004;
        Date.now = () => realNow() + 7 * 60 * 60 * 1000;
        assert.equal(knownKinopoiskId('movie_3003'), null);
        await new Promise((resolve) => setTimeout(resolve, 0));
        assert.equal(knownKinopoiskId('movie_3003'), 4004);
    } finally {
        Date.now = realNow;
    }
});
