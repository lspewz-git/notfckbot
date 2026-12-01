const { test, expect } = require('@playwright/test');
const { watchConsole, openSection } = require('./helpers');
const { mockPanel } = require('./mock-panel');

watchConsole({ ignore: /status of 500/ });
const YEAR = new Date().getFullYear();

test('recap schedule locks both time controls until the save finishes', async ({ page }) => {
    let release;
    const recapScheduleSaveWait = new Promise((resolve) => {
        release = resolve;
    });
    const panel = await mockPanel(page, { recapScheduleSaveWait });
    await openSection(page, 'recap');
    await page.locator('#recap-section [data-tab="schedule"]').click();
    const triggers = page.locator('#recap-sched-pane .custom-select-trigger');
    await triggers.nth(0).click();
    await page
        .getByRole('listbox')
        .getByRole('option', { name: `29 December ${YEAR}`, exact: true })
        .click();
    try {
        await expect(triggers.nth(0)).toBeDisabled();
        await expect(triggers.nth(1)).toBeDisabled();
        await expect(page.locator('#recap-sched-switch')).toBeDisabled();
        await page.locator('#recap-section [data-tab="ready"]').click();
        await page.locator('#recap-section [data-tab="schedule"]').click();
        await expect(page.locator('#recap-sched-pane')).toHaveAttribute('aria-busy', 'false');
        await expect(triggers.nth(1)).toBeDisabled();
    } finally {
        release();
    }
    await expect(triggers.nth(1)).toBeEnabled();
    await triggers.nth(1).click();
    await page.getByRole('listbox').getByRole('option', { name: '13:00', exact: true }).click();
    await expect.poll(() => panel.recapScheduleSaves.at(-1)).toEqual({ on: false, day: `${YEAR}-12-29`, hour: 13 });
});

for (const [tab, path, container, busy] of [
    ['looks', '/api/recap/looks', '#recap-slots', '#recap-slots'],
    ['schedule', '/api/recap/schedule', '#recap-sched-state', '#recap-sched-pane']
]) {
    test(`recap ${tab} recovers from a failed load without leaving the tab`, async ({ page }) => {
        const failing = [path];
        await mockPanel(page, { failing });
        await openSection(page, 'recap');
        await page.locator(`#recap-section [data-tab="${tab}"]`).click();
        await expect(page.locator(container)).toContainText('Failed to load');
        await expect(page.locator(busy)).toHaveAttribute('aria-busy', 'false');
        failing.length = 0;
        await page.locator(container).getByRole('button', { name: 'Try again', exact: true }).click();
        await expect(page.locator(container)).not.toContainText('Failed to load');
        if (tab === 'looks') await expect(page.locator('#recap-slots .recap-slot')).toHaveCount(6);
        else await expect(page.locator('#recap-sched-switch')).toBeEnabled();
    });
}

test('returning to schedule cannot replace a saved hour with an older reply', async ({ page }) => {
    let releaseSave, releaseOldRead, oldReadFinished;
    const recapScheduleSaveWait = new Promise((resolve) => {
        releaseSave = resolve;
    });
    const oldReadWait = new Promise((resolve) => {
        releaseOldRead = resolve;
    });
    const oldReadDone = new Promise((resolve) => {
        oldReadFinished = resolve;
    });
    const panel = await mockPanel(page, { recapScheduleSaveWait });
    await openSection(page, 'recap');
    await page.locator('#recap-section [data-tab="schedule"]').click();
    await expect(page.locator('#recap-sched-switch')).toBeEnabled();
    const oldState = JSON.parse(JSON.stringify(panel.recapSchedule));
    let oldReadStarted = false;
    await page.route('**/api/recap/schedule', async (route) => {
        if (route.request().method() !== 'GET') return route.fallback();
        oldReadStarted = true;
        await oldReadWait;
        await route.fulfill({ json: oldState });
        oldReadFinished();
    });
    await page.locator('#recap-sched-pane .custom-select-trigger').nth(1).click();
    await page.getByRole('listbox').getByRole('option', { name: '13:00', exact: true }).click();
    await page.locator('#recap-section [data-tab="ready"]').click();
    await page.locator('#recap-section [data-tab="schedule"]').click();
    releaseSave();
    await expect(page.locator('#recap-sched-hour')).toHaveValue('13');
    releaseOldRead();
    if (oldReadStarted) await oldReadDone;
    await expect(page.locator('#recap-sched-hour')).toHaveValue('13');
});

test('recap unused picture status follows Russian UI', async ({ page }) => {
    const panel = await mockPanel(page, { language: 'ru' });
    panel.recapLooks.pictures[0].cards = [];
    await openSection(page, 'recap');
    await page.locator('#recap-section [data-tab="looks"]').click();
    await expect(page.locator('.recap-picture-meta').first()).toContainText('Не используется');
});

test('recap ready actions stay inside their card at tablet width', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'desktop', 'The tablet viewport is checked once.');
    await page.setViewportSize({ width: 768, height: 1024 });
    await mockPanel(page);
    await openSection(page, 'recap');
    await expect(page.locator('.recap-row')).toHaveCount(3);
    const bounds = await page.locator('.recap-row').evaluateAll((rows) =>
        rows.map((row) => {
            const box = row.getBoundingClientRect();
            return [...row.querySelectorAll('button')].every((button) => {
                const r = button.getBoundingClientRect();
                return (
                    r.left >= box.left &&
                    r.right <= box.right + 1 &&
                    document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest('button') === button
                );
            });
        })
    );
    expect(bounds).toEqual([true, true, true]);
});

test('recap preview opens a full card and returns without losing its parent', async ({ page }) => {
    const panel = await mockPanel(page, { poster: true });
    panel.subs[0].Series = { ...panel.subs[0].Series, poster_url: '/poster.png' };
    await openSection(page, 'recap');
    await page.locator('[data-action="recap-view"]').first().click();
    const card = page.locator('#recap-cards button').first();
    await expect(card).toBeEnabled();
    const small = await card.boundingBox();
    await card.click();
    const image = page.locator('#poster-modal .poster-view-img');
    await expect(image).toBeVisible();
    await expect(image).toHaveAttribute('alt', 'Card 1 of 6');
    await expect(image).toHaveClass(/recap-view-img/);
    const large = await image.boundingBox();
    expect(large.width).toBeGreaterThan(small.width);
    expect(large.width / large.height).toBeCloseTo(4 / 5, 2);
    await page.keyboard.press('Escape');
    await expect(page.locator('#poster-modal')).toBeHidden();
    await expect(page.locator('#recap-modal')).toBeVisible();
    await page.locator('#recap-modal .sheet-close').click();
    await expect(page.locator('#recap-modal')).toBeHidden();
    await expect(page.locator('#recap-ready-pane')).toBeVisible();
    await openSection(page, 'subs');
    await page.locator('#subs-body .title-poster:visible').first().click();
    await page.locator('#detail-modal .tc-poster').click();
    await expect(image).not.toHaveClass(/recap-view-img/);
    await expect(image).toHaveAttribute('alt', /^Poster:/);
    const poster = await image.boundingBox();
    expect(poster.width / poster.height).toBeCloseTo(2 / 3, 2);
});

test('recap sheets keep closing reachable while inner content scrolls', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 629 });
    await mockPanel(page);
    await openSection(page, 'recap');
    await page.locator('#recap-section [data-tab="looks"]').click();
    await page.locator('button.recap-thumb[data-card="1"]').click();
    const modal = page.locator('#recap-look-modal');
    await expect(modal).toHaveClass(/modal-sheet.*app-sheet/);
    await expect(modal.locator('[data-close="recap-look-modal"]')).toHaveCount(1);
    const close = modal.locator('.sheet-close');
    await expect(modal.locator('#recap-look-preview img')).toBeVisible();
    await modal.evaluate(async (el) => {
        await Promise.all(el.getAnimations({ subtree: true }).map((animation) => animation.finished.catch(() => {})));
    });
    const before = await close.boundingBox();
    const scroll = await modal.locator('.tc-scroll').evaluate((el) => {
        el.scrollTop = el.scrollHeight;
        return el.scrollTop;
    });
    expect(scroll).toBeGreaterThan(0);
    const after = await close.boundingBox();
    expect(after.y).toBeCloseTo(before.y, 0);
    await expect(close).toBeInViewport();
    await close.click();
    await expect(modal).toBeHidden();
    await page.locator('#recap-section [data-action="recap-send-open"]').click();
    await expect(page.locator('#recap-send-modal')).toHaveClass(/modal-sheet.*app-sheet/);
    await expect(page.locator('#recap-send-modal .sheet-close')).toBeInViewport();
});
