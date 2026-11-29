const { test, expect } = require('@playwright/test');
const { mockPanel } = require('./mock-panel');
const { watchConsole, openSection, isPhone } = require('./helpers');

watchConsole();

test('closing the mode editor clears its menu return before another confirmation', async ({ page }) => {
    await mockPanel(page);
    await openSection(page, 'subs');
    if (isPhone(page)) {
        await page.locator('#subs-body [data-action="sub-actions"]').first().click();
        await page.locator('#sub-action-mode').click();
    } else await page.locator('#subs-body [data-action="mode"]').first().click();
    await expect(page.locator('#mode-modal')).toBeVisible();
    await page.locator('#mode-modal .sheet-close').click();
    await expect(page.locator('#mode-modal')).toBeHidden();
    await openSection(page, 'dashboard');
    await page.locator('#run-check').click();
    await page.locator('#modal-cancel-btn').click();
    await expect(page.locator('dialog[open]')).toHaveCount(0);
});

for (const language of ['en', 'ru']) {
    test(`${language}: administrative editors use the client sheet and keep usable controls`, async ({ page }) => {
        await mockPanel(page, { language, path: `/?panelLanguage=${language}` });
        for (const id of ['mode-modal', 'block-modal', 'proxy-modal', 'broadcast-modal']) {
            await page.evaluate(async (id) => (await import('/js/ui.js')).openModal(id), id);
            const modal = page.locator(`#${id}`);
            await expect(modal).toHaveClass(/modal-sheet app-sheet/);
            await modal
                .locator('.modal-content')
                .evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
            await expect(modal.locator('.sheet-head h2')).toHaveCSS('text-align', 'center');
            await expect(modal.locator('.sheet-head h2')).toHaveCSS('font-size', '19px');
            const close = modal.locator('.sheet-close');
            await expect(close).toBeVisible();
            await expect(close).toHaveAttribute('aria-label', language === 'ru' ? 'Закрыть' : 'Close');
            if (id === 'proxy-modal') {
                await page.evaluate(() => {
                    const select = document.getElementById('proxy-scheme');
                    select.value = 'socks5h';
                    select.dispatchEvent(new Event('change', { bubbles: true }));
                });
                await expect(modal.locator('#proxy-fields')).toBeVisible();
                const inputHeight = await page.evaluate(() =>
                    matchMedia('(pointer: coarse)').matches ? '44px' : '36px'
                );
                expect(
                    await modal.locator('#proxy-host').evaluate((el) => el.getBoundingClientRect().height)
                ).toBeGreaterThanOrEqual(parseFloat(inputHeight));
            }
            expect(
                await close.evaluate((el) => {
                    const r = el.getBoundingClientRect();
                    return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
                })
            ).toBe(true);
            for (const button of await modal
                .locator('.sheet-btn-primary,.sheet-btn-danger,.sheet-btn-secondary')
                .all()) {
                await expect(button).toHaveCSS('height', '44px');
            }
            if (id === 'proxy-modal') {
                const save = modal.locator('#proxy-save');
                await save.scrollIntoViewIfNeeded();
                expect(
                    await save.evaluate((el) => {
                        const r = el.getBoundingClientRect();
                        return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
                    })
                ).toBe(true);
            }
            await close.click();
            await expect(modal).toBeHidden();
        }
    });

    test(`${language}: calendar season markers remain visible separately from episode names`, async ({ page }) => {
        await mockPanel(page, { language, role: 'user', path: `/?panelLanguage=${language}#my-calendar` });
        const marker = page.locator('#my-calendar-body .cal-episode-meta').first();
        await expect(marker).toHaveText(language === 'ru' ? 'S2E5 · финал сезона' : 'S2E5 · season finale');
        await expect(marker).toHaveCSS('white-space', 'normal');
        await expect(marker).toHaveCSS('overflow', 'visible');
        await expect(marker.locator('..').locator('.row-meta').last()).toHaveText('Feel Her Love');
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    });
}
