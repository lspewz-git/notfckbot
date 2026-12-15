/** Shared film policy: actual theatrical release, with an independent known digital release. */
const { premiereMonthOnly } = require('./constants');
const { countries } = require('countries-list');

const RELEASE_RULE_VERSION = 1;

/** Reject incomplete dates rather than turning a month or an invalid day into a release. */
function dayOf(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}(?:$|T)/.test(value)) return null;
    const day = value.slice(0, 10);
    const time = Date.parse(`${day}T00:00:00Z`);
    return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === day ? day : null;
}

// TMDB sometimes labels one-off previews as limited or regular theatrical runs.
function isCinemaPreview(event) {
    return (
        (event.type === 2 || event.type === 3) &&
        /\b(?:early[\s-]+access|sneak[\s-]+previews?|advance[\s-]+screenings?)\b/i.test(event.note)
    );
}

function eventsOf(data, types, country = null) {
    return (data.release_dates?.results || [])
        .filter((group) => !country || group.iso_3166_1 === country)
        .flatMap((group) =>
            (group.release_dates || [])
                .filter((event) => types.includes(event.type) && !isCinemaPreview(event))
                .map((event) => ({ date: dayOf(event.release_date), country: group.iso_3166_1 || null }))
        )
        .filter((event) => event.date);
}

function firstOf(events) {
    const sorted = events.filter((event) => dayOf(event.date)).sort((a, b) => a.date.localeCompare(b.date));
    if (!sorted.length) return null;
    const date = sorted[0].date;
    const countries = [
        ...new Set(
            sorted
                .filter((event) => event.date === date)
                .map((event) => event.country)
                .filter(Boolean)
        )
    ].sort();
    return { date, country: countries[0] || null, countries };
}

/** Count each market's first regular opening in the first week, never before the baseline. */
function worldwideRelease(data, baseline = massRelease(data)) {
    if (!baseline || isRussian(data)) return null;
    const events = eventsOf(data, [3])
        .filter(({ country }) => Object.hasOwn(countries, country) && countries[country].continent !== 'AN')
        .sort((a, b) => a.date.localeCompare(b.date));
    if (!events.length) return null;
    const end = Math.min(Date.parse(events[0].date), Date.parse(baseline.date)) + 6 * 86400000;
    const seen = new Set();
    const regions = new Set();
    const days = new Map();
    for (const event of events) {
        const { date, country } = event;
        if (Date.parse(date) > end) break;
        if (seen.has(country)) continue;
        seen.add(country);
        if (date < baseline.date) continue;
        regions.add(countries[country].continent);
        if (!days.has(date)) days.set(date, []);
        days.get(date).push(event);
    }
    if (regions.size < 3) return null;
    const openings = [...days.values()];
    const peak = Math.max(...openings.map((day) => day.length));
    return firstOf(openings.find((day) => day.length * 2 >= peak));
}

function originOf(data) {
    return data.origin_country?.length
        ? data.origin_country
        : (data.production_countries || []).map((country) => country.iso_3166_1);
}

function isRussian(data) {
    return originOf(data).includes('RU');
}

/**
 * Baseline: the first day the film opens in 3+ countries, its home country or Russia,
 * so one early market (Azerbaijan a day ahead, France's Wednesdays) doesn't set the date. Only within
 * 7 days of the first release: a lone release months ahead of the rest stays the release.
 */
function massRelease(data) {
    const events = eventsOf(data, [2, 3]);
    const home = new Set([...originOf(data), 'RU']);
    const days = [...new Set(events.map((event) => event.date))].sort();
    const limit = days.length ? Date.parse(days[0]) + 6 * 24 * 60 * 60 * 1000 : 0;
    const day = days.find((date) => {
        if (Date.parse(date) > limit) return false;
        const codes = new Set(
            events
                .filter((event) => event.date === date)
                .map((event) => event.country)
                .filter(Boolean)
        );
        return codes.size >= 3 || [...codes].some((code) => home.has(code));
    });
    return firstOf(day ? events.filter((event) => event.date === day) : events);
}

function russianCinema(data, ru) {
    const kp = dayOf(ru.premiere);
    if (kp && !premiereMonthOnly(kp)) return { date: kp, country: 'RU', countries: ['RU'] };
    return firstOf(eventsOf(data, [2, 3], 'RU')) || firstOf([{ date: dayOf(data.cinema_ru_date), country: 'RU' }]);
}

/** Keep the notification label and date tied to the same decision. */
function releaseDecision(data, ru = {}) {
    const russian = isRussian(data);
    const baseline = russian ? russianCinema(data, ru) : massRelease(data);
    const world = russian ? null : worldwideRelease(data, baseline);
    const cinema =
        world ||
        baseline ||
        (!russian &&
            firstOf([
                { date: dayOf(data.cinema_release_date), country: data.cinema_release_country || null },
                { date: dayOf(data.limited_release_date), country: data.limited_release_country || null }
            ]));
    return { release: cinema || onlineDate(data, ru), worldwide: Boolean(world) };
}

function releaseDate(data, ru = {}) {
    return releaseDecision(data, ru).release;
}

/** The date AND Released are required, even when the date is long past. */
function hasCome(data, date, today) {
    return Boolean(dayOf(today) && date && date <= today && data.status === 'Released');
}

function isReleased(data, ru = {}, today) {
    return hasCome(data, releaseDate(data, ru)?.date, today);
}

/** A known digital date only. Never infer digital availability from cinema or status. */
function onlineDate(data, ru = {}) {
    return firstOf([
        ...eventsOf(data, [4]),
        { date: dayOf(data.digital_first_date), country: data.digital_first_country || null },
        { date: dayOf(data.digital_release_date), country: data.digital_release_country || null },
        { date: dayOf(ru.digital), country: 'RU' }
    ]);
}

function isOnline(data, ru = {}, today) {
    return hasCome(data, onlineDate(data, ru)?.date, today);
}

/** Persist the same selected dates used for sending, display and release history. */
function storedDates(data, ru = {}) {
    const cinema = releaseDate(data, ru);
    const online = onlineDate(data, ru);
    return {
        release_status: data.status || null,
        premiere_digital: cinema?.date || null,
        cinema_date: cinema?.date || null,
        cinema_country: cinema?.country || null,
        release_countries: cinema?.countries.join(',') || null,
        cinema_ru_date: russianCinema(data, ru)?.date || null,
        online_date: online?.date || null,
        online_estimate: false,
        digital_date: online?.date || null,
        digital_country: online?.country || null
    };
}

/** Legacy rows enter the new rule silently; future films incorrectly marked out wait again. */
function initialReleaseState(data, ru, today, previous = {}) {
    const release = releaseDate(data, ru);
    const notified = previous.notified ? !release || release.date <= today : isReleased(data, ru, today);
    return {
        notified,
        digital_notified: Boolean(previous.digital_notified || isOnline(data, ru, today)),
        release_rule_version: RELEASE_RULE_VERSION
    };
}

// Older rows predate the catalog status field.
const confirmedRelease = (row) => (row.release_status ? row.release_status === 'Released' : Boolean(row.notified));

function rowRelease(row) {
    const date = dayOf(row.cinema_date);
    if (!date) return null;
    const countries = row.release_countries
        ? row.release_countries.split(',').filter(Boolean)
        : [row.cinema_country].filter(Boolean);
    return { date, country: countries[0] || null, countries };
}

const ruCinemaDate = (row) => dayOf(row.cinema_ru_date);
const onlineCountry = (row) =>
    !row.online_estimate && row.online_date === row.digital_date ? row.digital_country || null : null;

/** Stored film dates shown by both the account list and calendar; no release decisions or writes. */
function rowFilmDates(row, digitalAlerts = false) {
    return {
        release: rowRelease(row),
        cinemaRu: ruCinemaDate(row),
        online: row.online_date && !row.online_estimate ? { date: row.online_date, country: onlineCountry(row) } : null,
        notifyDigital: Boolean(digitalAlerts && !row.digital_notified),
        ruPremiere: row.ru_premiere,
        ruDigital: row.ru_digital,
        ruServices: row.ru_services
    };
}

module.exports = {
    releaseDecision,
    isCinemaPreview,
    worldwideRelease,
    releaseDate,
    isReleased,
    onlineDate,
    isOnline,
    storedDates,
    initialReleaseState,
    confirmedRelease,
    rowRelease,
    ruCinemaDate,
    onlineCountry,
    rowFilmDates,
    isRussian,
    RELEASE_RULE_VERSION
};
