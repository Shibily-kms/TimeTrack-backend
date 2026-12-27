'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseHolidayList, getHolidays, isHoliday } = require('../helpers/holidays-helper');
const {
    parseHHmmToMinutes,
    formatHourMinute12Hour,
    formatTime12Hour,
    getPunchOutReminderStage,
    shouldSendPunchOutReminder,
    shouldSendPunchInReminder,
    findShiftReminderCandidates,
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

test('formatTime12Hour and formatHourMinute12Hour format AM/PM cleanly', () => {
    assert.equal(formatTime12Hour('00:05'), '12:05 AM');
    assert.equal(formatTime12Hour('09:30'), '9:30 AM');
    assert.equal(formatTime12Hour('12:00'), '12:00 PM');
    assert.equal(formatTime12Hour('17:30'), '5:30 PM');
    assert.equal(formatTime12Hour('23:45'), '11:45 PM');
    assert.equal(formatHourMinute12Hour(18, 0), '6:00 PM');
});

test('Punch-out reminder fires at +5m and +30m when shift_end_time is set and punch is open', () => {
    const base = { todayStr: '2026-12-28', minutesOfDay: parseHHmmToMinutes('17:35'), hasOpenPunch: true, holidayRaw: '[]' };
    assert.equal(getPunchOutReminderStage({ ...base, staff: { uuid: 'u1', shift_end_time: null } }), null);
    assert.equal(getPunchOutReminderStage({ ...base, staff: { uuid: 'u1', shift_end_time: '' } }), null);
    assert.equal(getPunchOutReminderStage({ ...base, staff: { uuid: 'u1', shift_end_time: '17:30' } }), '5m');
    assert.equal(shouldSendPunchOutReminder({ ...base, staff: { uuid: 'u1', shift_end_time: '17:30' } }), true);
    assert.equal(getPunchOutReminderStage({ ...base, minutesOfDay: parseHHmmToMinutes('17:30'), staff: { uuid: 'u1', shift_end_time: '17:30' } }), null);
    assert.equal(getPunchOutReminderStage({ ...base, minutesOfDay: parseHHmmToMinutes('17:34'), staff: { uuid: 'u1', shift_end_time: '17:30' } }), null);
    assert.equal(getPunchOutReminderStage({ ...base, minutesOfDay: parseHHmmToMinutes('17:59'), staff: { uuid: 'u1', shift_end_time: '17:30' } }), '5m');
    assert.equal(getPunchOutReminderStage({ ...base, minutesOfDay: parseHHmmToMinutes('18:00'), staff: { uuid: 'u1', shift_end_time: '17:30' } }), '30m');
    assert.equal(getPunchOutReminderStage({ ...base, minutesOfDay: parseHHmmToMinutes('18:29'), staff: { uuid: 'u1', shift_end_time: '17:30' } }), '30m');
    assert.equal(getPunchOutReminderStage({ ...base, minutesOfDay: parseHHmmToMinutes('18:30'), staff: { uuid: 'u1', shift_end_time: '17:30' } }), null);
    assert.equal(shouldSendPunchOutReminder({ ...base, hasOpenPunch: false, staff: { uuid: 'u1', shift_end_time: '17:30' } }), false);
    assert.equal(shouldSendPunchOutReminder({ ...base, holidayRaw: '["2026-12-28"]', staff: { uuid: 'u1', shift_end_time: '17:30' } }), false);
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

test('findShiftReminderCandidates exits early off-hours and on holidays', () => {
    const staffList = [
        { _id: '1', uuid: 'u1', shift_start_time: '09:00', shift_end_time: '17:30' },
        { _id: '2', uuid: 'u2', shift_start_time: '10:00', shift_end_time: '18:30' },
    ];
    // 03:00 AM IST -> zero DB queries needed
    const offHours = findShiftReminderCandidates(staffList, '2026-12-28', parseHHmmToMinutes('03:00'), '[]');
    assert.equal(offHours.punchInCandidates.length, 0);
    assert.equal(offHours.punchOutCandidates.length, 0);

    // Holiday -> zero DB queries needed
    const holiday = findShiftReminderCandidates(staffList, '2026-12-28', parseHHmmToMinutes('09:35'), '["2026-12-28"]');
    assert.equal(holiday.punchInCandidates.length, 0);
    assert.equal(holiday.punchOutCandidates.length, 0);

    // 09:35 AM IST -> only u1 is in punch-in window (+30m..+60m)
    const morning = findShiftReminderCandidates(staffList, '2026-12-28', parseHHmmToMinutes('09:35'), '[]');
    assert.deepEqual(morning.punchInCandidates.map((c) => c.staff.uuid), ['u1']);
    assert.equal(morning.punchOutCandidates.length, 0);

    // 18:05 PM IST -> u1 in 30m punch-out window, u2 not yet in 5m window (18:35)
    const evening = findShiftReminderCandidates(staffList, '2026-12-28', parseHHmmToMinutes('18:05'), '[]');
    assert.equal(evening.punchInCandidates.length, 0);
    assert.deepEqual(evening.punchOutCandidates.map((c) => [c.staff.uuid, c.stage]), [['u1', '30m']]);
});
