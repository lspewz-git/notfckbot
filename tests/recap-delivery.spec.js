const { test, expect } = require('@playwright/test');
const { watchConsole, openSection } = require('./helpers');
const { mockPanel } = require('./mock-panel');

watchConsole();
for (const language of ['en', 'ru']) {
    test(`schedule separates sent, queued and skipped chats in ${language}`, async ({ page, isMobile }, testInfo) => {
        await page.setViewportSize(isMobile ? { width: 375, height: 812 } : { width: 1440, height: 900 });
        await mockPanel(page, {
            built: true, language,
            recapSchedule: {
                on: false, done: true, day: '2026-12-08', hour: 7,
                audience: { eligible: 0, sent: 1, queued: 1, failed: 1, nothing: 1, blocked: 0, left: 0 },
                progress: { queued: 1, sending: 0, sent: 1, failed: 1, quiet: 1, total: 3, running: false },
                deliveries: [
                    { name: '@SA1MON', status: 'sent', sentAt: '2026-12-08T04:00:33Z' },
                    { name: '@waiting', status: 'queued', reason: 'quiet' },
                    { name: '@empty', status: 'skipped', reason: 'nothing' },
                    { name: '<img src=x onerror=alert(1)>', status: 'failed', error: '<script>no</script>' }
                ]
            }
        });
        await openSection(page, 'recap');
        await page.locator('#recap-section [data-tab="schedule"]').click();
        await expect(page.locator('#recap-sched-pane')).toHaveAttribute('aria-busy', 'false');
        const rows = page.locator('.recap-delivery');
        await expect(rows).toHaveCount(4);
        await expect(rows.first()).toContainText(language === 'ru' ? 'Отправлено' : 'Sent');
        await rows.first().locator('summary').click();
        await expect(rows.first().locator('p')).toContainText(language === 'ru' ? 'Последняя отправка:' : 'Last sent:');
        await rows.nth(1).locator('summary').click();
        await expect(rows.nth(1).locator('p')).toContainText(language === 'ru' ? 'тихих часов' : 'quiet hours');
        await rows.last().locator('summary').click();
        await expect(rows.last().locator('p')).toHaveText('<script>no</script>');
        await expect(page.locator('#recap-sched-deliveries img, #recap-sched-deliveries script')).toHaveCount(0);
        expect(await page.locator('#recap-sched-pane').evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
        await page.locator('#recap-sched-deliveries').screenshot({ path: testInfo.outputPath(`delivery-${language}.png`) });
    });
}

test('legacy receipts show the previous date without claiming delivery by the selected schedule', async ({ page }) => {
    await mockPanel(page, { recapSchedule: {
        on: false, done: true, day: '2026-12-08', hour: 7, legacy: true, recordedSent: 1,
        deliveries: [{ name: '@SA1MON', status: 'previous', previousSentAt: '2026-12-03T15:25:55Z' }]
    } });
    await openSection(page, 'recap');
    await page.locator('#recap-section [data-tab="schedule"]').click();
    await expect(page.locator('#recap-sched-state')).toContainText('not recorded per schedule');
    await expect(page.locator('.recap-delivery summary')).toContainText('Sent earlier');
    await page.locator('.recap-delivery summary').click();
    await expect(page.locator('.recap-delivery p')).toContainText('3 Dec 2026');
});
