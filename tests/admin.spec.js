const { test, expect } = require('@playwright/test');
const { isNarrow, isPhone, watchConsole, openSection, openProfilePage, profileButton } = require('./helpers');

/**
 * Read-only checks against a running panel. Dialogs are opened and dismissed;
 * nothing is created, edited or deleted, so this is safe to point at a live
 * instance. Assertions are about structure and behaviour, not about specific
 * records, since the data is whatever the instance happens to hold.
 */

/** Rows only mean something once the skeleton has been replaced by data. */
async function waitForRows(page, bodyId) {
    // An empty tbody also has zero skeletons before the lazy admin module starts.
    await expect(page.locator(`#${bodyId} tr:not(.skeleton-row)`).first()).toBeVisible({ timeout: 15_000 });
    await expect(page.locator(`#${bodyId} .skeleton-row`)).toHaveCount(0);
}

/** Rows are hidden with inline display:none, which older Playwright cannot filter on. */
function visibleRows(page, bodyId) {
    return page.locator(`#${bodyId} tr`).evaluateAll((rows) => rows.filter((r) => r.style.display !== 'none').length);
}

/** Opens a subscription's Mode or Delete, through the phone menu where there is one. */
async function subAction(page, action) {
    if (isPhone(page)) {
        await page.locator('#subs-body [data-action="sub-actions"]').first().click();
        await expect(page.locator('#sub-actions-modal')).toBeVisible();
        await page.locator(action === 'mode' ? '#sub-action-mode' : '#sub-action-delete').click();
    } else {
        await page
            .locator(`#subs-body [data-action="${action === 'mode' ? 'mode' : 'delete-sub'}"]`)
            .first()
            .click();
    }
}

/** Opens a section and waits until it is the one shown. */
async function goToSection(page, section) {
    await openSection(page, section);
    await expect(page.locator(`#${section}-section`)).toHaveClass(/active/);
}

watchConsole();

test.beforeEach(async ({ page, context }) => {
    // Use native cookies, without an injected Cookie header, when intercepting live requests.
    if (process.env.ADMIN_SESSION) {
        await context.setExtraHTTPHeaders({});
        await context.addCookies([
            {
                name: 'nfb_session',
                value: process.env.ADMIN_SESSION,
                url: process.env.ADMIN_URL || 'http://localhost:8088',
                httpOnly: true,
                sameSite: 'Lax'
            }
        ]);
    }
    // Activity is tested on the mock. Never allow any other live API mutation from these checks.
    await page.route('**/api/**', (route) => {
        if (new URL(route.request().url()).pathname === '/api/account/activity')
            return route.fulfill({ status: 200, contentType: 'application/json', body: '{"success":true}' });
        if (['GET', 'HEAD'].includes(route.request().method())) return route.continue();
        return route.abort('blockedbyclient');
    });
    await page.goto('/');
    await expect(page.locator('#chats-count')).toHaveText(/^\d+$/, { timeout: 15_000 });
});

test('dashboard renders counters, health and popularity', async ({ page }) => {
    await expect(page.locator('#chats-count')).toHaveText(/^\d+$/);
    await expect(page.locator('#subs-count')).toHaveText(/^\d+$/);
    // "TG" when fine, "TG: ERR" when not
    await expect(page.locator('#health-tg')).toHaveText(/^TG(: ERR)?$/);
    await expect(page.locator('#popular-list .popular-item:not(.skeleton-item)').first()).toBeVisible();
});

test('admin title details use the shared sheet without changing records', async ({ page }) => {
    await page.locator('#popular-list [data-action="series"]').first().click();
    const modal = page.locator('#detail-modal');
    await expect(modal.locator('#detail-title')).not.toHaveText('Loading details…', { timeout: 20_000 });
    await expect(modal.locator('#detail-title')).not.toHaveText('Failed to load details.');
    await expect(modal.locator('.title-sheet .tc-scroll')).toBeVisible();
    await expect(modal.locator('.detail-people')).toBeVisible();
    const link = modal.getByRole('link', { name: 'Open on Kinopoisk' });
    await expect(link).toHaveAttribute('href', /^https:\/\/www\.kinopoisk\.ru\//);
    await link.scrollIntoViewIfNeeded();
    await expect(link).toBeInViewport();
    await modal.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(modal).toBeHidden();
});

test('header Account links and the shared settings sheet work without saving', async ({ page, isMobile }) => {
    // The local system account has no personal Telegram chats or quiet-hour settings.
    if (await page.locator('body.system-account').count()) {
        const header = page.locator('#dashboard-section [data-admin-profile] a');
        await expect(header).toHaveAttribute('href', '#my-profile');
        await header.click();
        await expect(page.locator('#my-profile-section')).toHaveClass(/active/);
        await openProfilePage(page, 'my-account');
        await expect(page.locator('#my-account-info')).toContainText('Local account');
        await page.locator('#my-devices [data-action="devices-open"]').click();
        await expect(page.locator('#my-devices-section')).toHaveClass(/active/);
        await expect(page.locator('#devices-body .group-card:not([aria-hidden])').first()).toBeVisible();
        return;
    }
    for (const section of ['my-calendar', 'my-aired', 'my-subs']) {
        await openSection(page, section);
        const header = profileButton(page, section);
        await expect(header).toHaveAttribute('href', '#my-profile');
        await expect(header.locator('svg')).toHaveCount(0);
        await header.click();
        await expect(page.locator('#my-profile-section')).toHaveClass(/active/);
        await expect(page.locator('dialog[open]')).toHaveCount(0);
    }
    await openProfilePage(page, 'my-settings');
    await page.locator('[data-action="mine-pick"][data-name="quiet"]').click();
    const modal = page.locator('#pick-modal'), frame = modal.locator('.modal-content');
    await frame.evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)));
    await expect(frame.locator('.sheet-grabber')).toHaveCount(1);
    if (isMobile) {
        await expect(frame.locator('.sheet-grabber')).toBeVisible();
        await frame.evaluate(el => {
            const target = el.querySelector('h3'), top = el.getBoundingClientRect().top;
            for (const [type, dy, ended] of [['touchstart', 0, false], ['touchmove', el.clientHeight * 0.35, false], ['touchend', el.clientHeight * 0.35, true]]) {
                const touch = { identifier: 11, target, clientX: 140, clientY: top + 44 + dy };
                const event = new Event(type, { bubbles: true, cancelable: true });
                Object.defineProperties(event, { touches: { value: ended ? [] : [touch] }, changedTouches: { value: [touch] } });
                target.dispatchEvent(event);
            }
        });
    } else {
        await expect(frame.locator('.sheet-grabber')).toBeHidden();
        await frame.getByRole('button', { name: 'Close', exact: true }).click();
    }
    await expect(modal).toBeHidden();
});

test('Hidden chats matches the shared design and dismisses on phones without changing preferences', async ({ page, isMobile }) => {
    await openProfilePage(page, 'my-profile');
    if (await page.locator('body.system-account').count()) {
        await expect(page.locator('#my-profile-body [data-section="my-account"]').last()).toBeVisible();
        await expect(page.locator('[data-action="profile-visibility"]')).toHaveCount(0);
        return;
    }
    await page.locator('[data-action="profile-visibility"]').click();
    const modal = page.locator('#visibility-modal');
    const frame = modal.locator('.visibility-sheet');
    await expect(frame).toBeVisible();
    await frame.evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)));
    await expect(modal.locator('h3')).toHaveText('Hidden chats');
    expect(await page.locator('#visibility-list > li > .group-row').count()).toBeGreaterThan(0);
    const box = await frame.boundingBox();
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(page.viewportSize().height + 1);
    if (isMobile) {
        await expect(frame.locator('.visibility-grabber')).toBeVisible();
        async function pull(ratio) {
            return frame.evaluate((el, ratio) => {
                const target = el.querySelector('h3');
                const top = el.getBoundingClientRect().top;
                const point = clientY => ({ identifier: 8, target, clientX: 140, clientY });
                const start = point(top + 44), end = point(top + 44 + el.clientHeight * ratio);
                let moved;
                for (const [type, touch, ended] of [['touchstart', start, false], ['touchmove', end, false], ['touchend', end, true]]) {
                    const event = new Event(type, { bubbles: true, cancelable: true });
                    Object.defineProperties(event, { touches: { value: ended ? [] : [touch] }, changedTouches: { value: [touch] } });
                    target.dispatchEvent(event);
                    if (type === 'touchmove') moved = el.getBoundingClientRect().top;
                }
                return { moved, released: el.getBoundingClientRect().top };
            }, ratio);
        }
        const short = await pull(0.29);
        expect(short.moved).toBeGreaterThan(box.y + 30);
        expect(Math.abs(short.moved - short.released)).toBeLessThan(1);
        await expect.poll(async () => Math.round((await frame.boundingBox()).y)).toBe(Math.round(box.y));
        await pull(0.31);
    } else {
        await expect(frame.locator('.visibility-grabber')).toBeHidden();
        await frame.getByRole('button', { name: 'Close', exact: true }).click();
    }
    await expect(modal).toBeHidden();
});

test('Released keeps its frame fixed and bottom links reachable in the shared scroll flow', async ({ page }) => {
    const loaded = page.waitForResponse(response => new URL(response.url()).pathname === '/api/history' && response.status() === 200);
    await goToSection(page, 'history');
    await loaded;
    await expect(page.locator('#history-series')).not.toHaveAttribute('aria-busy', 'true');
    const first = page.locator('#history-series .history-open').first();
    if (!(await first.count())) {
        test.skip(true, 'No released series in this production dataset');
        return;
    }
    await first.click();
    const card = page.locator('#released-modal');
    await expect(card.locator('.tc-scroll')).toBeVisible();
    await expect(card.locator('#released-people')).not.toContainText('Loading chat information…');
    await card.locator('.title-sheet').evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)));
    await expect(card.locator('.tc-scroll > .tc-footer')).toHaveCount(1);
    const frame = await card.locator('.title-sheet').boundingBox();
    const link = card.getByRole('link', { name: 'Open on Kinopoisk', exact: true });
    await link.scrollIntoViewIfNeeded();
    // Native scroll extents round to CSS pixels; check all edges within one pixel plus the actual hit target.
    await expect.poll(() => link.evaluate(el => {
        const r = el.getBoundingClientRect(), clip = el.closest('.tc-scroll').getBoundingClientRect();
        return {
            inside: r.top >= clip.top - 1 && r.bottom <= clip.bottom + 1 && r.left >= clip.left - 1 && r.right <= clip.right + 1,
            hittable: el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))
        };
    })).toEqual({ inside: true, hittable: true });
    expect(await card.locator('.title-sheet').boundingBox()).toEqual(frame);
    await expect(card.getByRole('button', { name: 'Unfollow', exact: true })).toHaveCount(0);
    await card.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(card).toBeHidden();
});

test('Tools opens readiness-first recap and its schedule without changing anything', async ({ page }) => {
    await goToSection(page, 'tools');
    await page.locator('#tools-section [data-section="recap"]').click();
    await expect(page.locator('#recap-ready-pane')).toBeVisible();
    await expect(page.locator('#recap-ready-list')).toHaveAttribute('aria-busy', 'false', { timeout: 15000 });
    await expect(page.locator('.recap-readiness-count b')).toHaveText(/^\d+$/);
    // Recap is nested under Tools: its item is current ("true"), not the page itself
    await expect(page.locator('.nav-item[data-section="tools"]')).toHaveAttribute('aria-current', 'true');
    await page.locator('#recap-section [data-tab="schedule"]').click();
    await expect(page.locator('#recap-sched-pane')).toHaveAttribute('aria-busy', 'false', { timeout: 15000 });
    await expect(page.locator('#recap-sched-state')).toContainText('recap');
    const gaps = await page
        .locator('.recap-sched-field')
        .evaluateAll((fields) =>
            fields.map(
                (field) =>
                    field.querySelector('.custom-select').getBoundingClientRect().top -
                    field.querySelector('label').getBoundingClientRect().bottom
            )
        );
    for (const gap of gaps) expect(gap).toBe(8);
});

test('a table shows skeleton rows before its data arrives', async ({ page }) => {
    // The skeleton is painted in the same tick as the click
    await openSection(page, 'chats');
    expect(await page.locator('#chats-body .skeleton-row').count()).toBeGreaterThan(0);

    await expect(page.locator('#chats-body .skeleton-row')).toHaveCount(0, { timeout: 10_000 });
    expect(await page.locator('#chats-body tr').count()).toBeGreaterThan(0);
});

test('chat rows expose one action menu that opens and closes', async ({ page }) => {
    await goToSection(page, 'chats');
    await waitForRows(page, 'chats-body');
    await page.locator('#chats-body [data-action="chat-actions"]').first().click();

    const modal = page.locator('#chat-actions-modal');
    await expect(modal).toBeVisible();
    await expect(page.locator('#chat-actions-title')).not.toBeEmpty();

    await modal.locator('.modal-x').click();
    await expect(modal).toBeHidden();
});

test('subscriptions show a status and let the mode be reviewed', async ({ page }) => {
    await goToSection(page, 'subs');
    await waitForRows(page, 'subs-body');

    const status = page.locator('#subs-body [data-label="Status"]').first();
    await expect(status).toHaveText(/Running|Ended|Canceled|In production|Planned|Pilot|Unknown/);

    await subAction(page, 'mode');
    const modal = page.locator('#mode-modal');
    await expect(modal).toBeVisible();
    // The custom trigger must mirror the hidden <select>
    await expect(modal.locator('.custom-select-trigger')).not.toBeEmpty();

    await page.keyboard.press('Escape');
    await expect(modal).toBeHidden();
    // Opened from the phone menu, Escape goes back to it
    if (isPhone(page)) {
        await expect(page.locator('#sub-actions-modal')).toBeVisible();
        await page.keyboard.press('Escape');
    }
});

test('declining the confirmation leaves the data alone', async ({ page }) => {
    await goToSection(page, 'subs');
    await waitForRows(page, 'subs-body');
    const before = await page.locator('#subs-body tr').count();

    await subAction(page, 'delete');
    const confirm = page.locator('#confirm-modal');
    await expect(confirm).toBeVisible();

    // Safe choice is the emphasised one and holds focus; on a touch screen focus stays on the
    // dialog's box, so no focus ring shows on a button nobody pressed
    if (isPhone(page)) {
        expect(await page.evaluate(() => document.activeElement.className)).toContain('modal-content');
    } else {
        await expect(page.locator('#modal-cancel-btn')).toBeFocused();
    }
    await page.locator('#modal-cancel-btn').click();

    await expect(confirm).toBeHidden();
    if (isPhone(page)) await page.keyboard.press('Escape');
    await expect(page.locator('#subs-body tr')).toHaveCount(before);
});

test('the search box filters rows and restores them', async ({ page }) => {
    await goToSection(page, 'watchlist');
    await waitForRows(page, 'watchlist-body');
    // The pager shows one page, so compare what is visible, not every row in the DOM
    const shown = await visibleRows(page, 'watchlist-body');
    expect(shown).toBeGreaterThan(0);

    await page.locator('#watchlist-filter').fill('zzz-no-such-record');
    await expect.poll(() => visibleRows(page, 'watchlist-body')).toBe(0);

    await page.locator('#watchlist-filter').fill('');
    await expect.poll(() => visibleRows(page, 'watchlist-body')).toBe(shown);
});

test('log filters switch the visible entries', async ({ page }) => {
    await goToSection(page, 'logs');
    await expect(page.locator('#logs-viewer .log-entry').first()).toBeVisible();

    await page.locator('[data-log-filter="error"]').click();
    await expect(page.locator('[data-log-filter="error"]')).toHaveClass(/active/);

    await page.locator('[data-log-filter="all"]').click();
    await expect(page.locator('[data-log-filter="all"]')).toHaveClass(/active/);
    expect(await page.locator('#logs-viewer .log-entry').count()).toBeGreaterThan(0);
});

test('the proxy dialog composes a URL and hides the password', async ({ page }) => {
    await page.locator('[data-action="proxy"]').click();
    const modal = page.locator('#proxy-modal');
    await expect(modal).toBeVisible();

    // Pick SOCKS5h through the styled dropdown, as a user would
    await modal.locator('.custom-select-trigger').click();
    await page.locator('.custom-select-panel .custom-select-option', { hasText: 'SOCKS5h' }).click();
    await expect(page.locator('#proxy-fields')).toBeVisible();

    await page.locator('#proxy-host').fill('10.0.0.5');
    await page.locator('#proxy-port').fill('1080');
    await expect(page.locator('#proxy-preview')).toHaveText('socks5h://10.0.0.5:1080');

    await page.locator('#proxy-user').fill('bob');
    await page.locator('#proxy-pass').fill('sekret');
    await expect(page.locator('#proxy-preview')).toHaveText('socks5h://bob:•••@10.0.0.5:1080');
    await expect(page.locator('#proxy-preview')).not.toContainText('sekret');

    // Leave without saving
    await modal.locator('[data-close="proxy-modal"]').click();
    await expect(modal).toBeHidden();
});

test('dialogs are announced, modal, and close on Escape', async ({ page }) => {
    await goToSection(page, 'chats');
    await waitForRows(page, 'chats-body');
    const opener = page.locator('#chats-body [data-action="chat-actions"]').first();
    await opener.click();

    const modal = page.locator('#chat-actions-modal');
    // A native <dialog> opened with showModal(): announced as a dialog, the page behind inert
    await expect(modal).toHaveJSProperty('tagName', 'DIALOG');
    expect(await modal.evaluate((d) => d.matches(':modal'))).toBe(true);

    const labelledBy = await modal.getAttribute('aria-labelledby');
    await expect(page.locator(`#${labelledBy}`)).toBeVisible();

    // Focus must land inside the dialog, not stay behind it
    await expect(modal.locator(':focus')).toHaveCount(1);

    await page.keyboard.press('Escape');
    await expect(modal).toBeHidden();
});

test('sections are reachable with the keyboard alone', async ({ page }) => {
    const item = page.locator(`${isNarrow(page) ? '.tab-item' : '.nav-item'}[data-section="subs"]`);
    // Native controls, so Enter works without a key handler: rail buttons, tab bar links (06.11)
    await expect(item).toHaveJSProperty('tagName', isNarrow(page) ? 'A' : 'BUTTON');
    await item.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#subs-section')).toHaveClass(/active/);
    await expect(item).toHaveAttribute('aria-current', 'page');
});

test.describe('narrow screens', () => {
    // viewport is a real fixture; project name is not
    test.skip(({ viewport }) => viewport.width > 760, 'phone widths only: tables as cards');

    test('a bottom tab bar replaces the sidebar and tables become cards', async ({ page }) => {
        await expect(page.locator('.sidebar')).toBeHidden();
        const tabbar = page.locator('.tabbar');
        await expect(tabbar).toBeInViewport();

        // Everything that doesn't fit in five tabs is one tap away under "More"
        await page.locator('.tab-item[data-open="more-modal"]').click();
        await expect(page.locator('#more-modal [data-open="about-modal"]')).toBeInViewport();
        // About from the sheet: the sheet gives way, the dialog comes filled in
        await page.locator('#more-modal [data-open="about-modal"]').click();
        await expect(page.locator('#more-modal')).toBeHidden();
        await expect(page.locator('#about-version dt').first()).toHaveText('Version');
        await expect(page.locator('#about-version .skeleton')).toHaveCount(0);
        await page.keyboard.press('Escape');

        await page.locator('.tab-item[data-section="chats"]').click();
        await expect(page.locator('.tab-item[data-section="chats"]')).toHaveAttribute('aria-current', 'page');
        await waitForRows(page, 'chats-body');

        // Compact cards: a two-line summary and an icon button; the per-column cells are hidden
        const row = page.locator('#chats-body tr').first();
        await expect(row.locator('.cell-compact')).toBeVisible();
        await expect(row.locator('td[data-label="Chat ID"]')).toBeHidden();
        await expect(row.locator('[data-action="chat-actions"]')).toBeVisible();
        expect((await row.boundingBox()).height).toBeLessThan(90);

        const overflows = await page.evaluate(() => document.body.scrollWidth > window.innerWidth);
        expect(overflows, 'page must not scroll sideways').toBe(false);
    });
});
