const { test, expect } = require('@playwright/test');
const { mockPanel } = require('./mock-panel');
const { openSection, watchConsole } = require('./helpers');
watchConsole({ ignore: /status of 500/ });
const YEAR = new Date().getFullYear();

test('a late cleanup reply cannot close a different chat preview', async ({ page }) => {
    await mockPanel(page);
    let release, started;
    const held = new Promise((resolve) => {
        release = resolve;
    });
    const pending = new Promise((resolve) => {
        started = resolve;
    });
    await page.route('**/api/recap/ready/101?*', async (route) => {
        if (route.request().method() !== 'DELETE') return route.fallback();
        started();
        await held;
        await route.fallback();
    });
    await openSection(page, 'recap');
    await page.locator('[data-action="recap-view"][data-chat="101"]').click();
    await page.locator('#recap-clear').click();
    await page.locator('#modal-confirm-btn').click();
    await pending;
    try {
        await expect(page.locator('#confirm-modal')).toBeHidden();
        await expect(page.locator('#recap-clear')).toBeDisabled();
        await page.locator('#recap-modal .sheet-close').click();
        await expect(page.locator('#recap-modal')).toBeHidden();
        await page.locator('[data-action="recap-view"][data-chat="-1003"]').click();
    } finally {
        release();
    }
    await expect(page.locator('.toast-success', { hasText: 'Deleted the cards of alice' })).toBeVisible();
    await expect(page.locator('#recap-modal')).toHaveJSProperty('inert', false);
    await expect(page.locator('#recap-modal')).toBeVisible();
    await expect(page.locator('#recap-sub')).toHaveText('Movie Club');
});

test('cleanup uses the open chat and selected year; cancel and errors preserve the preview', async ({ page }) => {
    const failing = [];
    const panel = await mockPanel(page, { failing });
    await openSection(page, 'recap');
    await page.locator(`[data-action="recap-year"][data-year="${YEAR - 1}"]`).click();
    await page.locator('[data-action="recap-view"][data-chat="101"]').click();
    await page.locator('#recap-clear').click();
    await expect(page.locator('#confirm-title')).toHaveText('Delete the cards of alice?');
    await page.locator('#modal-cancel-btn').click();
    expect(panel.recapDeleted).toBeUndefined();
    await expect(page.locator('#recap-modal')).toBeVisible();
    failing.push('/api/recap/ready/101');
    await page.locator('#recap-clear').click();
    await page.locator('#modal-confirm-btn').click();
    await expect(page.locator('.toast-error')).toBeVisible();
    await expect(page.locator('#recap-modal')).toBeVisible();
    failing.length = 0;
    const deleted = page.waitForRequest((req) => req.method() === 'DELETE');
    await page.locator('#recap-clear').click();
    await page.locator('#modal-confirm-btn').click();
    expect((await deleted).url()).toContain(`/api/recap/ready/101?year=${YEAR - 1}`);
    await expect(page.locator('#recap-modal')).toBeHidden();
    await expect.poll(() => panel.recapDeleted).toBe('101');
    await expect(page.locator('#recap-ready-list .recap-tag').nth(1)).toHaveText('Not generated');
});

test('cleanup waits for card reads and cannot leak into another preview context', async ({ page }) => {
    await mockPanel(page);
    let release;
    const held = new Promise((resolve) => {
        release = resolve;
    });
    await page.route(/\/api\/chat\/-1003\/recap\/6\?/, async (route) => {
        await held;
        await route.fallback();
    });
    await openSection(page, 'recap');
    await page.locator('[data-action="recap-view"][data-chat="-1003"]').click();
    try {
        await expect(page.locator('#recap-cards button').nth(4)).toBeEnabled();
        await expect(page.locator('#recap-clear')).toBeDisabled();
    } finally {
        release();
    }
    await expect(page.locator('#recap-clear')).toBeEnabled();
    await page.locator('#recap-modal .sheet-close').click();
    await expect(page.locator('#recap-modal')).toBeHidden();
    await page.evaluate(async () => {
        (await import('/js/chat-stats.js')).showRecap('102', 'Different chat', new Date().getFullYear());
    });
    await expect(page.locator('#recap-sub')).toHaveText('Different chat');
    await expect(page.locator('#recap-clear')).toBeHidden();
});
