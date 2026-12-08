/**
 * Year recap → Schedule (src/recap/schedule.js): the day and the hour the recap goes out by
 * itself, the switch, and who it would go to.
 */
const { Chat, RecapSend } = require('../../db');
const { isLeft } = require('../../bot-status');
const { isQuietNow } = require('../../quiet');
const schedule = require('../../recap/schedule');
const recap = require('../../recap/send');
const { z, valid } = require('../validate');
const { log } = require('../../log');

const router = require('express').Router();

const DAY_MS = 24 * 60 * 60 * 1000;
const iso = (ms) => new Date(ms).toISOString().slice(0, 10);

/**
 * Every day from today through the booking horizon. The saved day stays even when it has passed.
 */
function dayChoices(now = new Date(), saved = null) {
    const days = [];
    const start = Date.parse(`${iso(now.getTime())}T00:00:00Z`);
    const eastOffset = start - schedule.span({ day: iso(start), hour: 0 }).first.getTime();
    const end = Date.parse(iso(now.getTime() + schedule.AHEAD_MS + eastOffset));
    for (let t = start; t <= end; t += DAY_MS) days.push(iso(t));
    if (saved && !days.includes(saved)) days.unshift(saved);
    return days;
}

/** 28 December when it is offered, else the first day offered: what the form shows before a day is picked. */
function suggestedDay(days, now) {
    const december = `${now.getUTCFullYear()}-12-28`;
    return now.getUTCMonth() !== 0 && days.includes(december)
        ? december
        : days.find((day) => day >= iso(now.getTime()));
}

/** Everything the tab shows. */
async function scheduleState(now = new Date()) {
    const current = schedule.readSchedule();
    const days = dayChoices(now, current.day);
    const year = current.year || schedule.yearOf(suggestedDay(days, now));
    const key = current.day ? schedule.keyOf(current) : 'unscheduled';
    const [who, progress] = await Promise.all([recap.audience(year, now, key), recap.progress(year, now, key)]);
    const chats = await Chat.findAll({
        attributes: ['id', 'username', 'timezone', 'blockedUntil', 'bot_status', 'quiet_start', 'quiet_end'],
        raw: true
    });
    const rows = await RecapSend.findAll({ where: { year }, raw: true, order: [['id', 'ASC']] });
    const previous = new Map();
    for (const row of rows) {
        const id = String(row.chatId);
        if (row.sentAt && (!previous.has(id) || new Date(row.sentAt) > new Date(previous.get(id).sentAt)))
            previous.set(id, row);
    }
    const receipts = new Map(rows.filter((r) => r.scheduleKey === key).map((r) => [String(r.chatId), r]));
    const legacy = current.done && receipts.size === 0 && rows.some((r) => !r.scheduleKey);
    const legacyReceipts = new Map(rows.filter((r) => !r.scheduleKey).map((r) => [String(r.chatId), r]));
    const since = current.day ? await schedule.followingSince(chats, year) : new Map();
    const eligible = new Set(who.eligible);
    const deliveries = chats.map((chat) => {
        const id = String(chat.id);
        const row = receipts.get(id) || (legacy ? legacyReceipts.get(id) : null);
        const blocked = chat.blockedUntil && new Date(chat.blockedUntil) > now;
        const tooLate = current.day && since.has(id) && since.get(id) >= schedule.momentIn(current, chat.timezone);
        const reason = blocked
            ? 'blocked'
            : isLeft(chat)
              ? 'left'
              : tooLate
                ? 'late'
                : !eligible.has(id) && !row
                  ? 'nothing'
                  : null;
        const status =
            (legacy && row?.status === 'sent' ? 'previous' : row?.status) ||
            (reason
                ? 'skipped'
                : legacy && previous.get(id)?.sentAt
                  ? 'previous'
                  : current.done
                    ? 'missed'
                    : 'pending');
        return {
            chatId: id,
            name: chat.username || id,
            status,
            reason:
                row?.status === 'queued'
                    ? blocked
                        ? 'blocked'
                        : isLeft(chat)
                          ? 'left'
                          : isQuietNow(chat, now)
                            ? 'quiet'
                            : null
                    : row?.status === 'sent' || row?.status === 'sending'
                      ? null
                      : reason,
            sentAt: row?.sentAt || null,
            error: row?.error || null,
            previousSentAt: previous.get(id)?.sentAt || null
        };
    });
    let firstAt = null;
    let lastAt = null;
    if (current.day) {
        // Over the zones of every chat, not only those still waiting: once the east has got it, the
        // first hour stays the first, and the tab says it is sending rather than counting down again
        const moments = chats.length
            ? chats.map((c) => schedule.momentIn(current, c.timezone).getTime())
            : Object.values(schedule.span(current)).map((d) => d.getTime());
        firstAt = new Date(Math.min(...moments)).toISOString();
        lastAt = new Date(Math.max(...moments)).toISOString();
    }
    const { eligible: eligibleIds, ...counts } = who;
    return {
        ...current,
        year,
        days,
        suggested: { day: suggestedDay(days, now), hour: 12 },
        firstAt,
        lastAt,
        audience: { eligible: eligibleIds.length, ...counts },
        progress,
        deliveries,
        legacy,
        recordedSent: previous.size
    };
}

router.get('/api/recap/schedule', async (req, res) => {
    try {
        res.json(await scheduleState());
    } catch (err) {
        log.error(`[Admin] Recap schedule failed: ${err.message}`);
        res.status(500).json({ error: err.message });
    }
});

const body = z.object({
    on: z.boolean({ error: 'On or off' }),
    day: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/, { error: 'A day as YYYY-MM-DD' })
        .nullable(),
    hour: z.number().int().min(0).max(23, { error: 'Pick an hour from 0 to 23' }).nullable()
});

router.put('/api/recap/schedule', async (req, res) => {
    const next = valid(body, req.body, res);
    if (!next) return;
    const current = schedule.readSchedule();
    const problem = schedule.problemWith(next, current);
    if (problem) return res.status(400).json({ error: problem });
    try {
        schedule.saveSchedule(next);
    } catch (err) {
        return res.status(500).json({ error: `Couldn't write .env: ${err.message}` });
    }
    log.info(
        `[Admin] Recap schedule ${next.on ? 'on' : 'off'}${next.day ? `: ${next.day} ${next.hour}:00 chat's time` : ''}`
    );
    try {
        res.json(await scheduleState());
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

module.exports = router;
module.exports.dayChoices = dayChoices;
