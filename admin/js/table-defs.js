import { t as i18nText } from './i18n.js';
import { displayTitle, titleMarkup, titleLabel } from './catalog-text.js';
/** The three data tables as data: columns, tabs, sort keys, and how one record becomes a row. */

import { escapeHtml } from './dom.js';
import {
    chatDisplayName,
    chatLabel,
    seriesStatusBadge,
    formatReleaseDate,
    releaseExtras,
    formatNextEpisode,
    MODE_LABELS,
    activeLine,
    botLeft,
    chatStatus,
    lastSeenText
} from './format.js';
import { subKey } from './store.js';
import { roleBadge } from './access.js';
import { titlePoster } from './content-search.js';

// The API decides from the catalog status; the panel keeps no status list of its own
const isArchivedSub = (sub) => Boolean(sub.archived);

// Small line icons for row buttons (Lucide shapes)
const svg = (name) => `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-${name}" /></svg>`;
const ICON = {
    more: svg('ellipsis'),
    mode: svg('bell'),
    trash: svg('trash-2')
};

/**
 * The phone card: the title (with a badge) on one line, the rest as one muted line, and any
 * `more` lines under it. Desktop hides this cell; phones hide every other cell except Actions.
 * @param {{ title: string, action?: string, id?: string, badge?: string, meta: string[], more?: string[], poster?: string }} card
 */
function compactCell({ title, action, id, badge = '', meta, more = [], poster = '' }) {
    const titleHtml = action
        ? `<span class="compact-title link-text" data-action="${action}" data-id="${escapeHtml(id)}" role="button" tabindex="0">${title}</span>`
        : `<span class="compact-title">${title}</span>`;
    return `
        <td class="cell-compact">
            ${poster}<div class="compact-head">${titleHtml}${badge}</div>
            <div class="compact-meta">${meta.filter(Boolean).map(escapeHtml).join(' · ')}</div>
            ${more.map((line) => `<div class="compact-meta">${escapeHtml(line)}</div>`).join('')}
        </td>`;
}

const btnLabel = (text) => `<span class="btn-label">${text}</span>`;

/**
 * Everything that differs between the three tables, in one place: where the
 * rows go, which input filters them, the column labels (also used as
 * data-label for the mobile card layout) and how one record becomes a row.
 *
 * A table with `tabs` shows one slice of its payload at a time. The split is
 * client-side, so switching tabs needs no request; `hides` lists columns the
 * slice has no use for (the stylesheet hides their <th> via the table's
 * data-tab, the row simply leaves the <td> out).
 *
 * `sorts` lists the keys a table can be ordered by (asc/desc, empty values last).
 * `paged` splits the rows into pages (see the pager below the table).
 *
 * Row handlers are wired by delegation in app.js, so markup carries only
 * data-* attributes — no value is ever interpolated into executable code.
 */
export const TABLES = {
    chats: {
        body: 'chats-body',
        filter: 'chats-filter',
        columns: [
            i18nText('Chat ID'),
            i18nText('Chat'),
            i18nText('Type'),
            i18nText('Status'),
            i18nText('Last active'),
            i18nText('Actions')
        ],
        tabs: {
            all: { label: i18nText('All'), matches: () => true, empty: i18nText('No chats yet.') },
            active: {
                label: i18nText('Active'),
                matches: (item) => !botLeft(item),
                empty: i18nText('No active chats.')
            },
            admins: {
                label: i18nText('Admins'),
                matches: (item) => item.panelRole === 'admin',
                empty: i18nText('No admins.')
            },
            // Blocked the bot, took it out of the group, or gone (src/bot-status.js)
            left: {
                label: i18nText('Left the bot'),
                matches: botLeft,
                empty: i18nText('No chat has left the bot.'),
                hint: 'chats-left-hint'
            }
        },
        row: (item) => {
            const { badge, note } = chatStatus(item);
            const seen = lastSeenText(item.last_seen_at);
            const type = i18nText(
                { private: 'Private chat', group: 'Group', supergroup: 'Group', channel: 'Channel' }[item.type] ||
                    item.type
            );
            const noteLine = note ? `<span class="status-note">${escapeHtml(note)}</span>` : '';
            return (
                '\n                <tr class="row-compact">\n                    <td data-label="Chat ID"><code>' +
                item.id +
                '</code></td>\n                    <td data-label="Chat">' +
                chatDisplayName(item) +
                roleBadge(item.panelRole) +
                '</td>\n                    <td data-label="Type"><span class="chat-type">' +
                escapeHtml(type) +
                '</span></td>\n                    <td data-label="Status"><div class="status-cell">' +
                badge +
                noteLine +
                '</div></td>\n                    <td data-label="Last active"><span class="last-active">' +
                seen +
                '</span></td>\n                    ' +
                compactCell({
                    title: `${chatDisplayName(item)}${roleBadge(item.panelRole)}`,
                    badge,
                    meta: [type, String(item.id), activeLine(item.last_seen_at)],
                    more: note ? [note] : []
                }) +
                '\n                    <td data-label="Actions">\n                        <button class="btn btn-row" data-action="chat-actions" data-id="' +
                item.id +
                '" aria-label="' +
                i18nText('Actions for {{v9}}', { v9: escapeHtml(chatLabel(item)) }) +
                '">' +
                ICON.more +
                btnLabel(i18nText('Actions')) +
                '</button>\n                    </td>\n                </tr>\n            '
            );
        }
    },

    subs: {
        body: 'subs-body',
        filter: 'subs-filter',
        paged: true,
        columns: [
            i18nText('User'),
            i18nText('Series'),
            i18nText('Status'),
            i18nText('Next episode'),
            i18nText('Mode'),
            i18nText('Actions')
        ],
        tabs: {
            active: {
                label: i18nText('Active'),
                matches: (item) => !isArchivedSub(item),
                empty: i18nText('No active subscriptions.')
            },
            // Catalog marks it ended or canceled; monitoring continues in the archive
            archive: {
                label: i18nText('Archive'),
                matches: isArchivedSub,
                empty: i18nText('No archived subscriptions.'),
                hint: 'subs-archive-hint',
                hides: [i18nText('Next episode'), i18nText('Mode')]
            }
        },
        row: (item) => {
            const archived = isArchivedSub(item);
            const next = archived
                ? ''
                : `<td data-label="Next episode">${escapeHtml(formatNextEpisode(item.Series))}</td>`;
            const mode = archived
                ? ''
                : `<td data-label="Mode"><span class="badge ok">${MODE_LABELS[item.notify_type] || item.notify_type}</span></td>`;
            const key = subKey(item.chatId, item.seriesId);
            const title = displayTitle(item.seriesId, item.Series ? item.Series.title : i18nText('Unknown'));
            const poster = titlePoster(item.Series?.poster_url, 'series', item.seriesId);
            const user = item.Chat ? chatLabel(item.Chat) : String(item.chatId);
            const status = seriesStatusBadge(item.Series && item.Series.status);
            // Phones: one menu instead of two buttons; an archived row has only Delete, kept as an icon
            const modeBtn = archived
                ? ''
                : '<button class="btn btn-row btn-wide-only" data-action="mode" data-key="' +
                  key +
                  '">' +
                  ICON.mode +
                  (i18nText('Mode') +
                      '</button>\n                   <button class="btn btn-row btn-narrow-only" data-action="sub-actions" data-key="') +
                  key +
                  '" ' +
                  titleLabel(item.seriesId, 'Actions for {{title}}', { title }) +
                  '>' +
                  ICON.more +
                  '</button>';
            const deleteBtn =
                '<button class="btn btn-row btn-row-danger' +
                (archived ? '' : ' btn-wide-only') +
                '" data-action="delete-sub" data-chat="' +
                item.chatId +
                '" data-series="' +
                item.seriesId +
                '" ' +
                titleLabel(item.seriesId, 'Delete {{title}} for {{user}}', { title, user }) +
                '>' +
                ICON.trash +
                btnLabel(i18nText('Delete')) +
                '</button>';
            return `
                <tr class="row-compact">
                    <td data-label="User">${escapeHtml(user)}</td>
                    <td data-label="Series"><div class="title-with-poster">${poster}<span class="link-text" data-action="series" data-id="${item.seriesId}" role="button" tabindex="0">${titleMarkup(item.seriesId, title)}</span></div></td>
                    <td data-label="Status">${status}</td>
                    ${next}
                    ${mode}
                    ${compactCell({
                        title: titleMarkup(item.seriesId, title),
                        action: 'series',
                        poster,
                        id: item.seriesId,
                        badge: status,
                        meta: archived
                            ? [user]
                            : [user, formatNextEpisode(item.Series), MODE_LABELS[item.notify_type] || item.notify_type]
                    })}
                    <td data-label="Actions">
                        <div class="row-actions">
                            ${modeBtn}
                            ${deleteBtn}
                        </div>
                    </td>
                </tr>
            `;
        }
    },

    films: {
        body: 'watchlist-body',
        filter: 'watchlist-filter',
        columns: [i18nText('User'), i18nText('Film title'), i18nText('Year'), i18nText('Release'), i18nText('Actions')],
        table: 'watchlist-table',
        paged: true,
        sorts: {
            // Within a year, by release date
            year: (item) => (item.year ? `${item.year}|${item.premiere_digital || '~'}` : null),
            release: (item) => item.premiere_digital || null
        },
        tabs: {
            active: {
                label: i18nText('Waiting'),
                matches: (item) => !item.notified,
                empty: i18nText('No films waiting for release.')
            },
            // Released and announced to the chat; kept as a record
            archive: {
                label: i18nText('Released'),
                matches: (item) => Boolean(item.notified),
                empty: i18nText('No released films yet.'),
                hint: 'films-archive-hint'
            }
        },
        row: (item) => {
            const user = item.Chat ? chatLabel(item.Chat) : String(item.chatId);
            const extras = releaseExtras(item);
            const poster = titlePoster(item.poster_url, 'film', item.tmdb_id);
            return (
                '\n            <tr class="row-compact">\n                <td data-label="User">' +
                escapeHtml(user) +
                '</td>\n                <td data-label="Film title"><div class="title-with-poster">' +
                poster +
                '<span class="link-text" data-action="film" data-id="' +
                escapeHtml(item.tmdb_id) +
                '" role="button" tabindex="0">' +
                titleMarkup(item.tmdb_id, item.title) +
                '</span></div></td>\n                <td data-label="Year">' +
                (item.year || '—') +
                '</td>\n                <td data-label="Release">' +
                escapeHtml(formatReleaseDate(item.premiere_digital)) +
                extras.map((line) => `<span class="release-sub">${escapeHtml(line)}</span>`).join('') +
                '</td>\n                ' +
                compactCell({
                    title: titleMarkup(item.tmdb_id, item.title),
                    action: 'film',
                    poster,
                    id: item.tmdb_id,
                    badge: item.year ? `<span class="compact-year">${item.year}</span>` : '',
                    meta: [user, i18nText('Release {{v0}}', { v0: formatReleaseDate(item.premiere_digital) })],
                    more: extras
                }) +
                '\n                <td data-label="Actions"><button class="btn btn-row btn-row-danger" data-action="delete-film" data-id="' +
                item.id +
                '" ' +
                titleLabel(item.tmdb_id, 'Delete {{title}} for {{user}}', { title: item.title, user }) +
                '>' +
                ICON.trash +
                btnLabel(i18nText('Delete')) +
                '</button></td>\n            </tr>\n        '
            );
        }
    }
};
