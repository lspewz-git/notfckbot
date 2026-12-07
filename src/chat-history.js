/** Historical title facts share the event journal, including group-id migration and retention. */
const { Op } = require('sequelize');
const { ChatEvent } = require('./db');
const events = require('./chat-events');
const { todayIn } = require('./calendar');
const { DEFAULT_ZONE } = require('./quiet');

const DAY = 86400000;
const ACTIVITY = ['subscribed', 'unsubscribed', 'film_added', 'film_removed', 'notified'];

/** Include later removals too: deleting in January must preserve December's statistics. */
function wherePeriod(period) {
    return {
        [Op.or]: [
            {
                createdAt: {
                    [Op.gte]: new Date(Date.parse(period.from) - 2 * DAY),
                    [Op.lt]: new Date(Date.parse(period.to) + 2 * DAY)
                }
            },
            {
                kind: ['unsubscribed', 'film_removed'],
                snapshot: { [Op.ne]: null },
                createdAt: { [Op.gte]: new Date(Date.parse(period.from) - 2 * DAY) }
            }
        ]
    };
}

/** Removed memberships that overlap the requested local dates. */
function removedTitles(rows, period, zone) {
    const series = [];
    const films = [];
    for (const event of rows) {
        if (!event.snapshot || todayIn(zone, new Date(event.createdAt)) < period.from) continue;
        for (const [key, output] of [
            ['series', series],
            ['films', films]
        ]) {
            for (const title of event.snapshot[key] || []) {
                const added = title.subscribedAt || title.createdAt;
                if (!added || todayIn(zone, new Date(added)) <= period.to)
                    output.push({ ...title, removedAt: event.createdAt });
            }
        }
    }
    return { series, films };
}

/** Earliest relevant activity/membership for the year, including events not flushed yet. */
async function activity(chats, year) {
    const period = { from: `${year}-01-01`, to: `${year}-12-31` };
    const snapshot = await events.readSnapshot(() =>
        ChatEvent.findAll({
            where: { chatId: chats.map((c) => c.id), kind: ACTIVITY, ...wherePeriod(period) },
            raw: true,
            order: [['id', 'ASC']]
        })
    );
    const byId = new Map(chats.map((chat) => [String(chat.id), chat]));
    const since = new Map();
    for (const event of [...snapshot.stored, ...snapshot.unwritten]) {
        const id = String(event.chatId);
        const chat = byId.get(id);
        if (!chat) continue;
        const zone = chat.timezone || DEFAULT_ZONE;
        const day = todayIn(zone, new Date(event.createdAt));
        const removed = removedTitles([event], period, zone);
        const times = [...removed.series, ...removed.films].map((t) => new Date(t.subscribedAt || t.createdAt));
        if (day >= period.from && day <= period.to && ACTIVITY.includes(event.kind))
            times.push(new Date(event.createdAt));
        for (const time of times) if (!since.has(id) || time < since.get(id)) since.set(id, time);
    }
    return since;
}

module.exports = { wherePeriod, removedTitles, activity };
