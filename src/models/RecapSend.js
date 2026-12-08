const { DataTypes } = require('sequelize');
const sequelize = require('../database');

/**
 * The year's recap to one chat (src/recap/send.js): queued from the panel, then sent, or failed.
 * One row per chat, year and schedule date/hour; manual sends use the empty schedule key.
 */
const RecapSend = sequelize.define(
    'RecapSend',
    {
        id: { type: DataTypes.INTEGER, autoIncrement: true, primaryKey: true },
        chatId: { type: DataTypes.BIGINT, allowNull: false },
        year: { type: DataTypes.INTEGER, allowNull: false },
        // Empty for manual/legacy sends; a scheduled date/hour has its own delivery ledger.
        scheduleKey: { type: DataTypes.STRING(64), allowNull: false, defaultValue: '' },
        // queued (waiting, quiet hours included), sending, sent, failed (for good)
        status: { type: DataTypes.STRING(10), allowNull: false, defaultValue: 'queued' },
        // Tries that ended in a temporary failure; after a few the row is failed
        attempts: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 0 },
        error: { type: DataTypes.STRING, allowNull: true },
        sentAt: { type: DataTypes.DATE, allowNull: true }
    },
    { indexes: [{ unique: true, fields: ['chatId', 'year', 'scheduleKey'] }] }
);

/** Run after sync: replace only the obsolete two-column unique constraint, preserving all rows. */
RecapSend.migrateScheduleIndex = async () => {
    const qi = sequelize.getQueryInterface();
    const indexes = await qi.showIndex(RecapSend.getTableName());
    const fields = (index) => index.fields.map((field) => field.attribute);
    if (!indexes.some((index) => index.unique && fields(index).join(',') === 'chatId,year,scheduleKey'))
        throw new Error('Recap schedule delivery index is missing');
    for (const index of indexes) {
        if (index.unique && fields(index).join(',') === 'chatId,year')
            await qi.removeIndex(RecapSend.getTableName(), index.name);
    }
};

module.exports = RecapSend;
