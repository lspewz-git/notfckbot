const { test, expect } = require('@playwright/test');
const { mockPanel } = require('./mock-panel');
const { watchConsole, openSection, openAccount } = require('./helpers');

watchConsole();

for (const language of ['en', 'ru']) {
    test(`${language}: proxy scroll keeps its frame, grabber and close like a client film`, async ({ page }) => {
        await page.setViewportSize({ width: 375, height: 629 });
        const panel = await mockPanel(page, { language, path: `/?panelLanguage=${language}` });
        panel.account.calendar.items
            .filter((item) => item.kind === 'movie' && item.overview)
            .forEach((item) => {
                item.overview = 'Long film description. '.repeat(100);
            });
        await openSection(page, 'my-calendar');
        const calendar = page.locator('#my-calendar-body');
        await calendar.getByRole('tab', { name: language === 'ru' ? 'Фильмы' : 'Films', exact: true }).click();
        await calendar.locator('button.cal-row', { hasText: 'Дюна: Часть третья' }).click();
        const film = page.locator('#mine-card-modal .modal-content');
        await film.locator('.tc-more').click();
        for (const frame of [film, page.locator('#proxy-modal .modal-content')]) {
            if (frame !== film) {
                await page.locator('#mine-card-modal .sheet-close').click();
                await expect(page.locator('#mine-card-modal')).toBeHidden();
                await openAccount(page);
                await page.locator('#my-profile-body [data-action="view-admin"]').click();
                await openSection(page, 'dashboard');
                await page.locator('#health-proxy').click();
                await page.evaluate(() => {
                    const scheme = document.getElementById('proxy-scheme');
                    scheme.value = 'socks5h';
                    scheme.dispatchEvent(new Event('change', { bubbles: true }));
                });
            }
            await frame.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
            const scroll = frame.locator('.tc-scroll');
            await expect(scroll).toBeVisible();
            const before = await frame.boundingBox();
            const grabber = await frame.locator('.sheet-grabber').boundingBox();
            const close = await frame.locator('.sheet-close').boundingBox();
            await scroll.evaluate((el) => {
                el.scrollTop = 150;
            });
            expect(await scroll.evaluate((el) => el.scrollTop)).toBeGreaterThan(80);
            expect(await frame.evaluate((el) => el.scrollTop)).toBe(0);
            expect(await frame.boundingBox()).toEqual(before);
            expect(await frame.locator('.sheet-grabber').boundingBox()).toEqual(grabber);
            expect(await frame.locator('.sheet-close').boundingBox()).toEqual(close);
        }
    });
}

test('editor sheets have a close control without a duplicate Cancel action', async ({ page }) => {
    await mockPanel(page);
    for (const id of ['mode', 'block', 'proxy', 'broadcast']) {
        const modal = page.locator(`#${id}-modal`);
        await expect(modal.locator('.sheet-close')).toHaveCount(1);
        await expect(modal.locator(`[data-close-return="${id}-modal"]`)).toHaveCount(0);
    }
    // A confirmation still needs an explicit safe choice.
    await expect(page.locator('#modal-cancel-btn')).toHaveCount(1);
});

test('a proxy pull moves the frame and grabber together, returns smoothly and dismisses without saving', async ({
    page
}) => {
    await page.setViewportSize({ width: 375, height: 629 });
    await mockPanel(page);
    const writes = [];
    page.on('request', (request) => {
        if (request.method() !== 'GET' && /\/api\/config(?:\/|$)/.test(new URL(request.url()).pathname))
            writes.push(request.url());
    });
    await page.locator('#health-proxy').click();
    const modal = page.locator('#proxy-modal');
    const frame = modal.locator('.modal-content');
    await frame.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
    const before = await frame.boundingBox();
    const motion = await frame.evaluate((el) => {
        const grabber = el.querySelector('.sheet-grabber');
        const original = el.getBoundingClientRect().y;
        const grabberY = grabber.getBoundingClientRect().y;
        const send = (type, y) => {
            const touch = { identifier: 1, clientX: 140, clientY: y };
            const event = new Event(type, { bubbles: true, cancelable: true });
            Object.defineProperties(event, {
                touches: { value: type === 'touchend' ? [] : [touch] },
                changedTouches: { value: [touch] }
            });
            el.dispatchEvent(event);
        };
        send('touchstart', original + 40);
        send('touchmove', original + 100);
        const moved = el.getBoundingClientRect().y - original;
        const grabberMoved = grabber.getBoundingClientRect().y - grabberY;
        send('touchend', original + 100);
        return { moved, grabberMoved, released: el.getBoundingClientRect().y - original };
    });
    expect(motion.moved).toBeGreaterThan(0);
    expect(motion.grabberMoved).toBeCloseTo(motion.moved, 1);
    expect(motion.released).toBeCloseTo(motion.moved, 1);
    await expect.poll(async () => (await frame.boundingBox()).y).toBeCloseTo(before.y, 1);
    await frame.evaluate((el) => {
        const y = el.getBoundingClientRect().y + 40;
        for (const [type, dy] of [
            ['touchstart', 0],
            ['touchmove', el.clientHeight * 0.31],
            ['touchend', el.clientHeight * 0.31]
        ]) {
            const touch = { identifier: 2, clientX: 140, clientY: y + dy };
            const event = new Event(type, { bubbles: true, cancelable: true });
            Object.defineProperties(event, {
                touches: { value: type === 'touchend' ? [] : [touch] },
                changedTouches: { value: [touch] }
            });
            el.dispatchEvent(event);
        }
    });
    await expect(modal).toBeHidden();
    expect(writes).toEqual([]);
});
