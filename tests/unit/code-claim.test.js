const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Op } = require('sequelize');
const { AccountSession, LoginLink, PanelRole } = require('../../src/db');
const devices = require('../../src/account/devices');

test('a code sign-in can be revoked by its owner after restart, once, within its cancellation lifetime', async (t) => {
    const sessions = new Map();
    t.mock.method(PanelRole, 'findByPk', async () => ({ role: 'user' }));
    t.mock.method(AccountSession, 'create', async (row) => {
        sessions.set(row.id, row);
        return row;
    });
    t.mock.method(AccountSession, 'destroy', async ({ where }) =>
        typeof where.id === 'string' ? Number(sessions.delete(where.id)) : 0
    );
    t.mock.method(LoginLink, 'destroy', async () => 0);
    t.mock.method(
        AccountSession,
        'findOne',
        async ({ where }) =>
            [...sessions.values()].find(
                (row) =>
                    row.claimId === where.claimId &&
                    String(row.userId) === String(where.userId) &&
                    row.claimExpiresAt > where.claimExpiresAt[Op.gt]
            ) || null
    );
    t.mock.method(devices, 'judge', async () => 'new');
    const forget = t.mock.method(devices, 'forget', async () => {});
    const modulePath = require.resolve('../../src/account/auth');
    const original = require.cache[modulePath];
    t.after(() => {
        if (original) require.cache[modulePath] = original;
        else delete require.cache[modulePath];
    });
    delete require.cache[modulePath];
    const auth = require(modulePath);
    const device = { deviceId: 'a'.repeat(64) };
    const challenge = auth.startCode(null, null, Date.now(), device);
    const claim = await auth.answerCheck(challenge.check, { id: 7 });
    assert.equal((await auth.pollCode(challenge.code, challenge.secret)).state, 'in');
    assert.equal(sessions.size, 1);
    delete require.cache[modulePath];
    const restarted = require(modulePath);
    assert.equal(await restarted.denyClaim(claim.claim, 8), false);
    assert.equal(sessions.size, 1);
    assert.equal(await restarted.denyClaim(claim.claim, 7), true);
    assert.equal(sessions.size, 0);
    assert.deepEqual(forget.mock.calls.at(-1).arguments, [7, device.deviceId]);
    assert.equal(await restarted.denyClaim(claim.claim, 7), false);

    const next = restarted.startCode();
    const expired = await restarted.answerCheck(next.check, { id: 7 });
    await restarted.pollCode(next.code, next.secret);
    delete require.cache[modulePath];
    const later = require(modulePath);
    const now = Date.now();
    t.mock.method(Date, 'now', () => now + 25 * 60 * 60 * 1000);
    assert.equal(await later.denyClaim(expired.claim, 7), false);
    assert.equal(sessions.size, 1, 'an expired cancellation does not target a surviving session');
});
