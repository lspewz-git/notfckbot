const { test, expect } = require('@playwright/test');
const { mockPanel } = require('./mock-panel');
const { watchConsole, openSection } = require('./helpers');

watchConsole();

for (const language of ['en', 'ru']) {
    test(`${language}: static translation keys decode punctuation only once`, async ({ page }) => {
        await mockPanel(page, { language, path: `/?panelLanguage=${language}` });
        const keys = [
            "Say when it's fixed",
            "Who changed a chat's list or settings: in Users / Chats → Changes, and for a group's admins on their pages.",
            "Hour, chat's time",
            'Permissions & restrictions',
            "image downloads by Telegram's servers and build-time traffic ("
        ];
        for (const key of keys) {
            const phrase = page.locator('[data-i18n]');
            const text = await phrase.evaluateAll(
                (nodes, key) => nodes.find((node) => node.dataset.i18n === key)?.textContent,
                key
            );
            expect(text).toBeTruthy();
            if (language === 'en') expect(text).toBe(key);
            else expect(text).not.toBe(key);
        }
        expect(
            await page
                .locator('[data-i18n]')
                .evaluateAll((nodes) => nodes.some((node) => /&(?:amp;|#x27;)/.test(node.dataset.i18n)))
        ).toBe(false);
    });

    test(`${language}: dashboard counts and chat types use the interface language`, async ({ page }) => {
        await mockPanel(page, {
            language,
            path: `/?panelLanguage=${language}#dashboard`,
            stats: { chatsLeft: 2, archivedSubsCount: 6, releasedFilmsCount: 3 },
            popular: [1, 2, 5, 21].map((subCount) => ({
                seriesId: String(subCount),
                subCount,
                Series: { title: `Series ${subCount}` }
            }))
        });
        await expect(page.locator('#chats-left-count')).toHaveText(language === 'ru' ? 'покинули бота: 2' : '2 left');
        await expect(page.locator('#subs-archived-count')).toHaveText(language === 'ru' ? '6 в архиве' : '6 archived');
        await expect(page.locator('#films-released-count')).toHaveText(language === 'ru' ? '3 вышло' : '3 released');
        const counts =
            language === 'ru'
                ? ['1 подписчик', '2 подписчика', '5 подписчиков', '21 подписчик']
                : ['1 subscriber', '2 subscribers', '5 subscribers', '21 subscribers'];
        for (let index = 0; index < counts.length; index++) {
            await expect(page.locator('#popular-list .popular-item').nth(index)).toContainText(counts[index]);
        }
        await openSection(page, 'chats');
        await expect(page.locator('#chats-body .chat-type')).toHaveText(
            language === 'ru' ? ['Личный чат', 'Личный чат', 'Группа'] : ['Private chat', 'Private chat', 'Group']
        );
        const compact = page.locator('#chats-body .compact-meta');
        await expect(compact.first()).toContainText(language === 'ru' ? 'Личный чат' : 'Private chat');
        await expect(compact.last()).toContainText(language === 'ru' ? 'Группа' : 'Group');
    });
}
