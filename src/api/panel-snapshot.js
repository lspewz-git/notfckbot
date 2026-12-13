/** Only public catalog text. The LRU dump carries the original fetch times across restarts. */
const fs = require('node:fs/promises');
const path = require('node:path');
const { log } = require('../log');

async function panelSnapshot(cache, file = path.join(__dirname, '../../data/panel-text-v1.json')) {
    try {
        const rows = JSON.parse(await fs.readFile(file, 'utf8'));
        cache.load(
            rows.filter(
                ([key, { value, start }]) =>
                    /^(movie|tv):[1-9]\d{0,9}:(en-US|ru-RU)$/.test(key) &&
                    Number.isFinite(start) &&
                    ['title', 'overview', 'genres'].every((field) => typeof value[field] === 'string') &&
                    value.title.trim()
            )
        );
    } catch (err) {
        if (err.code !== 'ENOENT') log.warn('[Cache] Ignoring unreadable panel text snapshot');
    }
    let timer,
        writing = Promise.resolve();
    async function save() {
        await fs.mkdir(path.dirname(file), { recursive: true });
        const tmp = file + '.tmp';
        await fs.writeFile(tmp, JSON.stringify(cache.dump()));
        await fs.rename(tmp, file);
    }
    function flush() {
        clearTimeout(timer);
        timer = null;
        writing = writing.then(save).catch((err) => log.warn('[Cache] Panel text write failed: ' + err.code));
        return writing;
    }
    return {
        flush,
        changed() {
            timer ||= setTimeout(flush, 1500).unref();
        }
    };
}
module.exports = { panelSnapshot };
