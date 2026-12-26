'use strict';

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Parses `process.env.HOLIDAYS` as a JSON array of `YYYY-MM-DD` strings.
 * Only dates explicitly listed in this array are treated as holidays.
 * Sundays are NOT treated as holidays automatically unless listed here.
 */
function parseHolidayList(raw = process.env.HOLIDAYS) {
    if (!raw || typeof raw !== 'string') return [];
    const trimmed = raw.trim();
    if (!trimmed) return [];

    let parsed;
    try {
        parsed = JSON.parse(trimmed);
    } catch {
        // Fallback if someone enters comma-separated dates
        parsed = trimmed.split(',').map((item) => item.trim());
    }

    if (!Array.isArray(parsed)) return [];

    const valid = new Set();
    for (const entry of parsed) {
        if (typeof entry !== 'string') continue;
        const value = entry.trim();
        if (!DATE_PATTERN.test(value)) continue;
        const check = new Date(`${value}T00:00:00Z`);
        if (Number.isNaN(check.getTime()) || check.toISOString().slice(0, 10) !== value) continue;
        valid.add(value);
    }

    return Array.from(valid).sort();
}

function getHolidays(year = null, raw = process.env.HOLIDAYS) {
    const all = parseHolidayList(raw);
    if (!year) return all;
    const yearPrefix = `${String(year).trim()}-`;
    if (!/^\d{4}-$/.test(yearPrefix)) return all;
    return all.filter((dateStr) => dateStr.startsWith(yearPrefix));
}

function isHoliday(dateStr, raw = process.env.HOLIDAYS) {
    if (!dateStr || typeof dateStr !== 'string') return false;
    const normalized = dateStr.trim().slice(0, 10);
    if (!DATE_PATTERN.test(normalized)) return false;
    return parseHolidayList(raw).includes(normalized);
}

module.exports = {
    parseHolidayList,
    getHolidays,
    isHoliday,
};
