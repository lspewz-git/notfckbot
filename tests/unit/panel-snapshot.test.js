const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { panelSnapshot } = require('../../src/api/panel-snapshot');
const { lruCache } = require('../../src/lru');
const { createPanelLocalizer } = require('../../src/admin/catalog-names');

test('restored public copy keeps its age, language and name during an offline refresh', async (t) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'panel-cache-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const file = path.join(dir, 'text.json');
    const fresh = () => lruCache({ max: 4, ttl: 60000 });
    const cache = fresh();
    const snapshot = await panelSnapshot(cache, file);
    const copy = { title: 'Проверка', overview: 'Описание', genres: 'Драма' };
    cache.set('movie:42:ru-RU', copy, { start: Date.now() - 120000 });
    snapshot.changed();
    await snapshot.flush();
    const restored = fresh();
    await panelSnapshot(restored, file);
    assert.ok(restored.getRemainingTTL('movie:42:ru-RU') < 0);
    const peek = (key) => restored.peek(key, { allowStale: true });
    assert.deepEqual(peek('movie:42:ru-RU'), copy);
    const localize = createPanelLocalizer(
        async () => {
            throw new Error('offline');
        },
        100,
        peek
    );
    const film = { id: 'movie_42', title: 'Saved' };
    assert.equal((await localize({ get: () => 'ru' }, film)).title, copy.title);
    assert.equal((await localize({ get: () => 'en' }, film)).title, 'Saved');
    await fs.writeFile(file, '{');
    await panelSnapshot(fresh(), file);
});
