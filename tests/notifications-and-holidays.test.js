'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseHolidayList, getHolidays, isHoliday } = require('../helpers/holidays-helper');
const {
    parseHHmmToMinutes,
    shouldSendPunchOutReminder,
    shouldSendPunchInReminder,
    buildBirthdayNotification,
    buildAnniversaryNotification,
    buildDailyTodoDigest,
} = require('../services/notification_scheduler');

test('HOLIDAYS parses JSON array and ignores invalid entries', () => {
    const raw = '["2026-08-15","2026-01-26","invalid","2026-02-30","2026-01-26"]';
    assert.deepEqual(parseHolidayList(raw), ['2026-01-26', '2026-08-15']);
    assert.deepEqual(getHolidays('2026', raw), ['2026-01-26', '2026-08-15']);
    assert.deepEqual(getHolidays('2025', raw), []);
});

test('Sundays are NOT automatically treated as holidays unless listed in HOLIDAYS', () => {
    // 2026-12-27 is a Sunday
    const empty = '[]';
    assert.equal(isHoliday('2026-12-27', empty), false);
    assert.equal(isHoliday('2026-12-27', '["2026-12-27"]'), true);
});

test('Punch-out reminder fires ONLY when shift_end_time is explicitly set and punch is open', () => {
    const base = { todayStr: '2026-12-28', minutesOfDay: parseHHmmToMinutes('17:35'), hasOpenPunch: true, holidayRaw: '[]' };
    assert.equal(shouldSendPunchOutReminder({ ...base, staff: { uuid: 'u1', shift_end_time: null } }), false);
    assert.equal(shouldSendPunchOutReminder({ ...base, staff: { uuid: 'u1', shift_end_time: '' } }), false);
    assert.equal(shouldSendPunchOutReminder({ ...base, staff: { uuid: 'u1', shift_end_time: '17:30' } }), true);
    assert.equal(shouldSendPunchOutReminder({ ...base, hasOpenPunch: false, staff: { uuid: 'u1', shift_end_time: '17:30' } }), false);
    assert.equal(shouldSendPunchOutReminder({ ...base, holidayRaw: '["2026-12-28"]', staff: { uuid: 'u1', shift_end_time: '17:30' } }), false);
    assert.equal(shouldSendPunchOutReminder({ ...base, minutesOfDay: parseHHmmToMinutes('17:29'), staff: { uuid: 'u1', shift_end_time: '17:30' } }), false);
    assert.equal(shouldSendPunchOutReminder({ ...base, minutesOfDay: parseHHmmToMinutes('18:00'), staff: { uuid: 'u1', shift_end_time: '17:30' } }), false);
});

test('Punch-in reminder fires ONLY when shift_start_time is set, +30m elapsed, no punch, no approved leave', () => {
    const staff = { uuid: 'u1', shift_start_time: '09:30' };
    const base = {
        staff,
        todayStr: '2026-12-27', // Sunday NOT in HOLIDAYS
        minutesOfDay: parseHHmmToMinutes('10:00'),
        hasAnyPunchToday: false,
        hasApprovedLeaveToday: false,
        holidayRaw: '[]',
    };
    assert.equal(shouldSendPunchInReminder(base), true);
    assert.equal(shouldSendPunchInReminder({ ...base, staff: { uuid: 'u1', shift_start_time: null } }), false);
    assert.equal(shouldSendPunchInReminder({ ...base, hasAnyPunchToday: true }), false);
    assert.equal(shouldSendPunchInReminder({ ...base, hasApprovedLeaveToday: true }), false);
    assert.equal(shouldSendPunchInReminder({ ...base, holidayRaw: '["2026-12-27"]' }), false);
    assert.equal(shouldSendPunchInReminder({ ...base, minutesOfDay: parseHHmmToMinutes('09:59') }), false);
    assert.equal(shouldSendPunchInReminder({ ...base, minutesOfDay: parseHHmmToMinutes('10:30') }), false);
});

test('Birthday and anniversary builders produce deterministic notification IDs', () => {
    const ist = { year: 2026, month: 12, day: 26, dateStr: '2026-12-26' };
    const staff = { uuid: 'worker-1', first_name: 'Asha', last_name: 'K', dob: '1995-12-26', join_date: '2023-12-26' };
    const bday = buildBirthdayNotification(staff, ist);
    const ann = buildAnniversaryNotification(staff, ist);
    assert.equal(bday.notificationId, 'birthday:worker-1:2026');
    assert.equal(bday.category, 'other');
    assert.equal(ann.notificationId, 'anniversary:worker-1:2026');
    assert.match(ann.title, /3rd Work Anniversary/);

    const sameYearJoin = buildAnniversaryNotification({ ...staff, join_date: '2026-12-26' }, ist);
    assert.equal(sameYearJoin, null);
});

test('Daily To-Do digest groups tasks cleanly', () => {
    const payload = buildDailyTodoDigest(
        'worker-1',
        [{ title: 'A' }, { title: 'B' }, { title: 'C' }, { title: 'D' }],
        '2026-12-26'
    );
    assert.equal(payload.notificationId, 'todo_daily:worker-1:2026-12-26');
    assert.equal(payload.category, 'todo');
    assert.equal(payload.title, '4 tasks for today');
    assert.equal(payload.body, 'A, B, C +1 more');
});
