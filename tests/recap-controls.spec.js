const { test, expect } = require('@playwright/test');
const { mockPanel } = require('./mock-panel');
const { watchConsole, openSection } = require('./helpers');
watchConsole();

test('recap rows open directly without duplicate menus', async ({ page }) => {
    await mockPanel(page);
    await openSection(page, 'recap');
    await expect(page.locator('[data-action="recap-row-menu"]')).toHaveCount(0);
    const row = page.locator('button.recap-row-open').first();
    await expect(row.locator('use')).toHaveAttribute('href', '#i-chevron-right');
    const action = page.locator('[data-action="recap-draw"][data-chat="101"]');
    const minimum = await page.evaluate(
        () =>
            parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--control-h')) *
            parseFloat(getComputedStyle(document.documentElement).fontSize)
    );
    // The control token is in rem; compare computed pixels for both pointer types.
    expect((await action.boundingBox()).height).toBeGreaterThanOrEqual(minimum);
    await row.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#recap-modal')).toBeVisible();
    await expect(page.locator('#recap-sub')).toHaveText('Movie Club');
});

test('recap picture removal uses the client circular close appearance and Lucide icons', async ({ page }) => {
    await mockPanel(page);
    await openSection(page, 'recap');
    await page.locator('#recap-section [data-tab="looks"]').click();
    await expect(page.locator('.recap-slot-change')).toHaveCount(0);
    await expect(page.locator('button.recap-thumb')).toHaveCount(6);
    const remove = page.locator('.recap-picture-x').first();
    const shape = await remove.evaluate((el) => {
        const reference = document.querySelector('#recap-look-modal .sheet-close');
        const css = getComputedStyle(el),
            circle = getComputedStyle(el, '::before');
        return {
            width: css.width,
            height: css.height,
            radius: css.borderRadius,
            circle: circle.backgroundColor,
            reference: getComputedStyle(reference, '::before').backgroundColor
        };
    });
    expect(shape.width).toBe('44px');
    expect(shape.height).toBe('44px');
    expect(shape.radius).toBe('50%');
    expect(shape.circle).toBe(shape.reference);
    await expect(remove.locator('use')).toHaveAttribute('href', '#i-x');
    await expect(page.locator('#recap-upload-tile use')).toHaveAttribute('href', '#i-plus');
    const thumb = page.locator('button.recap-thumb').first();
    await thumb.focus();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');
    await expect(thumb).toBeFocused();
    expect(await thumb.evaluate((el) => getComputedStyle(el).outlineStyle)).not.toBe('none');
    await remove.click();
    await expect(page.locator('#confirm-modal')).toBeVisible();
    await page.locator('#modal-cancel-btn').click();
    await expect(page.locator('.recap-picture')).toHaveCount(2);
});

for (const language of ['en', 'ru']) {
    test(`recap tabs and row actions fit phone, tablet and desktop in ${language}`, async ({ page }) => {
        await mockPanel(page, { language });
        await openSection(page, 'recap');
        for (const width of [375, 768, 1025, 1101, 1440]) {
            await page.setViewportSize({ width, height: 900 });
            const errors = await page.locator('#recap-section').evaluate((root) => {
                const bad = [];
                for (const button of root.querySelectorAll('button')) {
                    const r = button.getBoundingClientRect();
                    if (!r.width || !r.height) continue;
                    if (r.left < 0 || r.right > innerWidth + 1 || button.scrollWidth > button.clientWidth + 1)
                        bad.push(button.textContent.trim());
                    if (button.querySelector('button')) bad.push('nested button');
                }
                return bad;
            });
            expect(errors).toEqual([]);
            expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        }
    });
}
