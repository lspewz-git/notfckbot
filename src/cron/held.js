/**
 * After quiet hours: what was held for a chat goes out in batches, "🌅 Пока вы спали", a line
 * per notification and a button for each that sends the notification itself (with its links and
 * poster). Run every few minutes (src/cron/index.js), so the list comes soon after the hours end.
 */
const { Op } = require('sequelize');
const { Markup } = require('telegraf');
const { HeldNotification, Chat } = require('../db');
const { deliver } = require('../delivery');
const { isQuietNow } = require('../quiet');
const { isLeft } = require('../bot-status');
const { recordFailure, recordSent } = require('../send-failures');
const { log } = require('../log');
const { neutralizeStoredStatus } = require('./messages');
const { followingChat } = require('./outbox');

// Telegram's limit is 4096 characters; the lines carry HTML, so stop well before it
const MAX_TEXT = 3500;
const MAX_BUTTONS = 10;
// The list's buttons answer for a week; then the rows go
const KEEP_MS = 7 * 24 * 60 * 60 * 1000;

const truncate = (s, max) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

/** The message for a chat's held notifications, oldest first. */
function heldView(items) {
    const lines = ['🌅 <b>Пока вы спали</b>', ''];
    let length = lines[0].length;
    let left = 0;
    for (const item of items) {
        const line = neutralizeStoredStatus(item.line);
        if (length + line.length + 1 > MAX_TEXT) {
            left += 1;
            continue;
        }
        lines.push(line);
        length += line.length + 1;
    }
    if (left) lines.push(`<i>…и ещё ${left}</i>`);
    lines.push('', '<i>Нажмите кнопку — пришлю уведомление целиком, со ссылками на просмотр.</i>');

    const buttons = items
        .slice(0, MAX_BUTTONS)
        .map((item) => Markup.button.callback(truncate(item.label, 30), `held_${item.id}`));
    const rows = [];
    for (let i = 0; i < buttons.length; i += 2) rows.push(buttons.slice(i, i + 2));
    rows.push([Markup.button.callback('📅 На этой неделе', 'cal_w_0')]);
    return { text: lines.join('\n'), keyboard: Markup.inlineKeyboard(rows) };
}

let running = false;

/** Sends the list to every chat whose quiet hours are over; clears out rows past their week. */
async function releaseHeld(bot, now = new Date()) {
    if (running) return;
    running = true;
    try {
        const held = await HeldNotification.findAll({ where: { sentAt: null }, order: [['id', 'ASC']] });
        const byChat = new Map();
        for (const item of held) {
            const to = await followingChat(item.chatId, item.membershipTarget || item.app_target, item.membershipId);
            if (to == null) {
                await item.destroy();
                continue;
            }
            const key = String(to);
            if (!byChat.has(key)) byChat.set(key, []);
            byChat.get(key).push(item);
        }
        for (const [chatId, allItems] of byChat) {
            const chat = await Chat.findByPk(chatId);
            if (isLeft(chat)) continue;
            if (chat && isQuietNow(chat, now)) continue;
            for (let start = 0; start < allItems.length; start += MAX_BUTTONS) {
                const items = allItems.slice(start, start + MAX_BUTTONS);
                const { text, keyboard } = heldView(items);
                const result = await deliver(bot, chatId, text, { extra: keyboard });
                // A temporary failure: try again on the next round
                if (result.status === 'failed') break;
                const about = items.length === 1 ? items[0].label : `${items.length} notifications held overnight`;
                if (result.status !== 'sent') {
                    recordFailure(
                        {
                            chatId,
                            about,
                            status: result.status,
                            error: result.error,
                            count: items.length
                        },
                        now
                    );
                    log.error(`[Quiet] List for chat ${chatId} dropped (${result.status}): ${result.error}`);
                } else {
                    log.info(`[Quiet] Sent chat ${chatId} the ${items.length} notification(s) held overnight`);
                    recordSent({ chatId: result.chatId || chatId, about, kind: 'held', count: items.length }, now);
                }
                await HeldNotification.update({ sentAt: now }, { where: { id: items.map((i) => i.id) } });
            }
        }
        await HeldNotification.destroy({ where: { sentAt: { [Op.lt]: new Date(now.getTime() - KEEP_MS) } } });
    } catch (err) {
        log.error(`[Quiet] Releasing held notifications failed: ${err.message}`);
    } finally {
        running = false;
    }
}

module.exports = { releaseHeld, heldView };
