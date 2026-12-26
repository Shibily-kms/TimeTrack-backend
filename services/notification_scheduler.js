'use strict';

const cron = require('node-cron');
const StaffModel = require('../models/staff-model');
const StaffWorksModel = require('../models/staff_works_model');
const LeaveAppModel = require('../models/leave-letter-model');
const TodoModel = require('../models/todo_model');
const { isHoliday } = require('../helpers/holidays-helper');
const { sendWorkerNotification } = require('./notification_service');

const IST_TIMEZONE = 'Asia/Kolkata';
const HHMM_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;

function getIstParts(date = new Date()) {
    const formatter = new Intl.DateTimeFormat('en-CA', {
        timeZone: IST_TIMEZONE,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
    });
    const parts = Object.fromEntries(formatter.formatToParts(date).map((p) => [p.type, p.value]));
    const year = Number(parts.year);
    const month = Number(parts.month);
    const day = Number(parts.day);
    const hour = Number(parts.hour);
    const minute = Number(parts.minute);
    return {
        dateStr: `${parts.year}-${parts.month}-${parts.day}`,
        year,
        month,
        day,
        hour,
        minute,
        minutesOfDay: hour * 60 + minute,
    };
}

function parseHHmmToMinutes(raw) {
    if (!raw || typeof raw !== 'string') return null;
    const match = raw.trim().match(HHMM_PATTERN);
    if (!match) return null;
    return Number(match[1]) * 60 + Number(match[2]);
}

function getMonthDayFromDateString(raw) {
    if (!raw || typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    const ymd = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (ymd) {
        return { year: Number(ymd[1]), month: Number(ymd[2]), day: Number(ymd[3]) };
    }
    const parsed = new Date(trimmed);
    if (Number.isNaN(parsed.getTime())) return null;
    const p = getIstParts(parsed);
    return { year: p.year, month: p.month, day: p.day };
}

function ordinalSuffix(num) {
    const mod100 = num % 100;
    if (mod100 >= 11 && mod100 <= 13) return `${num}th`;
    switch (num % 10) {
        case 1: return `${num}st`;
        case 2: return `${num}nd`;
        case 3: return `${num}rd`;
        default: return `${num}th`;
    }
}

function shouldSendPunchOutReminder({ staff, todayStr, minutesOfDay, hasOpenPunch, holidayRaw = process.env.HOLIDAYS }) {
    if (!staff?.uuid || !hasOpenPunch) return false;
    if (isHoliday(todayStr, holidayRaw)) return false;
    const endMinutes = parseHHmmToMinutes(staff.shift_end_time);
    if (endMinutes === null) return false;
    return minutesOfDay >= endMinutes && minutesOfDay < endMinutes + 30;
}

function shouldSendPunchInReminder({
    staff,
    todayStr,
    minutesOfDay,
    hasAnyPunchToday,
    hasApprovedLeaveToday,
    holidayRaw = process.env.HOLIDAYS,
}) {
    if (!staff?.uuid || hasAnyPunchToday || hasApprovedLeaveToday) return false;
    if (isHoliday(todayStr, holidayRaw)) return false;
    const startMinutes = parseHHmmToMinutes(staff.shift_start_time);
    if (startMinutes === null) return false;
    const triggerAt = startMinutes + 30;
    return minutesOfDay >= triggerAt && minutesOfDay < triggerAt + 30;
}

function buildBirthdayNotification(staff, istParts) {
    if (!staff?.uuid || !staff?.dob) return null;
    const dobParts = getMonthDayFromDateString(staff.dob);
    if (!dobParts || dobParts.month !== istParts.month || dobParts.day !== istParts.day) return null;
    const fullName = `${staff.first_name || ''} ${staff.last_name || ''}`.trim() || 'Team Member';
    return {
        notificationId: `birthday:${staff.uuid}:${istParts.year}`,
        workerUuids: [staff.uuid],
        category: 'other',
        subType: 'birthday',
        title: `Happy Birthday, ${fullName}!`,
        body: 'Wishing you a wonderful birthday and a great year ahead from the Alliance team!',
        route: 'home',
    };
}

function buildAnniversaryNotification(staff, istParts) {
    if (!staff?.uuid || !staff?.join_date) return null;
    const joinParts = getMonthDayFromDateString(staff.join_date);
    if (!joinParts || joinParts.month !== istParts.month || joinParts.day !== istParts.day) return null;
    const years = istParts.year - joinParts.year;
    if (years <= 0) return null;
    const fullName = `${staff.first_name || ''} ${staff.last_name || ''}`.trim() || 'Team Member';
    return {
        notificationId: `anniversary:${staff.uuid}:${istParts.year}`,
        workerUuids: [staff.uuid],
        category: 'other',
        subType: 'work_anniversary',
        title: `Happy ${ordinalSuffix(years)} Work Anniversary!`,
        body: `Congratulations ${fullName} on completing ${years} ${years === 1 ? 'year' : 'years'} with Alliance!`,
        route: 'home',
    };
}

function buildDailyTodoDigest(workerUuid, tasks, todayStr) {
    if (!workerUuid || !Array.isArray(tasks) || tasks.length === 0) return null;
    const preview = tasks.slice(0, 3).map((t) => t.title).filter(Boolean).join(', ');
    const more = tasks.length > 3 ? ` +${tasks.length - 3} more` : '';
    return {
        notificationId: `todo_daily:${workerUuid}:${todayStr}`,
        workerUuids: [workerUuid],
        category: 'todo',
        subType: 'todo_daily_digest',
        title: tasks.length === 1 ? '1 task for today' : `${tasks.length} tasks for today`,
        body: preview ? `${preview}${more}` : 'Open My To-Do to review your tasks for today.',
        route: 'todo',
        data: { count: tasks.length, date: todayStr },
    };
}

const dispatchedKeysMemory = new Set();
let memoryDateStr = '';

function markAndShouldDispatch(key, todayStr) {
    if (memoryDateStr !== todayStr) {
        dispatchedKeysMemory.clear();
        memoryDateStr = todayStr;
    }
    if (dispatchedKeysMemory.has(key)) return false;
    dispatchedKeysMemory.add(key);
    return true;
}

async function runShiftAndTimedTodoTick(now = new Date()) {
    const ist = getIstParts(now);
    const todayStr = ist.dateStr;

    const staffList = await StaffModel.find(
        { delete: { $ne: true }, uuid: { $ne: null } },
        { _id: 1, uuid: 1, first_name: 1, last_name: 1, shift_start_time: 1, shift_end_time: 1 }
    ).lean();
    if (!staffList.length) return;

    const staffById = new Map(staffList.map((s) => [String(s._id), s]));

    // 1.b & 1.c — Shift reminders ONLY if today is NOT in HOLIDAYS env array
    if (!isHoliday(todayStr)) {
        const shiftStaff = staffList.filter(
            (s) => parseHHmmToMinutes(s.shift_start_time) !== null || parseHHmmToMinutes(s.shift_end_time) !== null
        );
        if (shiftStaff.length > 0) {
            const ids = shiftStaff.map((s) => s._id);
            const [todayWorks, approvedLeaves] = await Promise.all([
                StaffWorksModel.find(
                    { name: { $in: ids }, date: todayStr },
                    { name: 1, punch_list: 1 }
                ).lean(),
                LeaveAppModel.find(
                    {
                        staff_id: { $in: ids },
                        leave_status: 'Approved',
                        approved_days: { $elemMatch: { $elemMatch: { $eq: todayStr } } },
                    },
                    { staff_id: 1 }
                ).lean(),
            ]);

            const workByStaffId = new Map(todayWorks.map((w) => [String(w.name), w]));
            const approvedLeaveSet = new Set(approvedLeaves.map((l) => String(l.staff_id)));

            for (const staff of shiftStaff) {
                const sid = String(staff._id);
                const work = workByStaffId.get(sid);
                const punches = Array.isArray(work?.punch_list) ? work.punch_list : [];
                const hasAnyPunchToday = punches.length > 0;
                const hasOpenPunch = punches.some((p) => p && !p.out);
                const hasApprovedLeaveToday = approvedLeaveSet.has(sid);

                if (shouldSendPunchOutReminder({ staff, todayStr, minutesOfDay: ist.minutesOfDay, hasOpenPunch })) {
                    const notificationId = `punch_out:${staff.uuid}:${todayStr}`;
                    if (markAndShouldDispatch(notificationId, todayStr)) {
                        await sendWorkerNotification({
                            workerUuids: [staff.uuid],
                            notificationId,
                            category: 'attendance',
                            subType: 'punch_out_reminder',
                            title: 'Reminder: Punch out',
                            body: `Your shift ended at ${staff.shift_end_time}, and you haven't punched out yet.`,
                            route: 'home',
                        });
                    }
                }

                if (shouldSendPunchInReminder({
                    staff,
                    todayStr,
                    minutesOfDay: ist.minutesOfDay,
                    hasAnyPunchToday,
                    hasApprovedLeaveToday,
                })) {
                    const notificationId = `punch_in:${staff.uuid}:${todayStr}`;
                    if (markAndShouldDispatch(notificationId, todayStr)) {
                        await sendWorkerNotification({
                            workerUuids: [staff.uuid],
                            notificationId,
                            category: 'attendance',
                            subType: 'punch_in_reminder',
                            title: 'Reminder: Punch in',
                            body: `Your shift started at ${staff.shift_start_time}. Please punch in if you are working today.`,
                            route: 'home',
                        });
                    }
                }
            }
        }
    }

    // 2.b — Timed To-Do reminders (30 minutes before due_date)
    const windowStart = new Date(now.getTime() + 29 * 60 * 1000);
    const windowEnd = new Date(now.getTime() + 31 * 60 * 1000);
    const timedTodos = await TodoModel.find(
        {
            status: 1,
            is_daily: false,
            due_date: { $gte: windowStart, $lt: windowEnd },
            deleted_by: { $in: [null, undefined] },
        },
        { _id: 1, title: 1, due_date: 1, assigned_to: 1 }
    ).lean();

    for (const task of timedTodos) {
        const staff = staffById.get(String(task.assigned_to));
        if (!staff?.uuid) continue;
        const dueIst = getIstParts(new Date(task.due_date));
        const timeLabel = `${String(dueIst.hour).padStart(2, '0')}:${String(dueIst.minute).padStart(2, '0')}`;
        const notificationId = `todo_timed:${task._id}:${dueIst.dateStr}T${timeLabel}`;
        if (!markAndShouldDispatch(notificationId, todayStr)) continue;
        await sendWorkerNotification({
            workerUuids: [staff.uuid],
            notificationId,
            category: 'todo',
            subType: 'todo_timed_reminder',
            title: `Upcoming task at ${timeLabel}`,
            body: task.title || 'You have a task due in 30 minutes.',
            route: 'todo',
            targetId: String(task._id),
            data: { task_id: String(task._id), due_date: new Date(task.due_date).toISOString() },
        });
    }
}

async function runDailyTodoDigest(now = new Date()) {
    const ist = getIstParts(now);
    const todayStr = ist.dateStr;
    const startUtc = new Date(`${todayStr}T00:00:00+05:30`);
    const endUtc = new Date(`${todayStr}T23:59:59.999+05:30`);

    const dailyTasks = await TodoModel.find(
        {
            status: 1,
            is_daily: true,
            due_date: { $gte: startUtc, $lte: endUtc },
            deleted_by: { $in: [null, undefined] },
        },
        { _id: 1, title: 1, assigned_to: 1 }
    ).lean();
    if (!dailyTasks.length) return;

    const staffIds = Array.from(new Set(dailyTasks.map((t) => String(t.assigned_to)).filter(Boolean)));
    const staffRows = await StaffModel.find(
        { _id: { $in: staffIds }, delete: { $ne: true }, uuid: { $ne: null } },
        { _id: 1, uuid: 1 }
    ).lean();
    const uuidById = new Map(staffRows.map((s) => [String(s._id), s.uuid]));

    const grouped = new Map();
    for (const task of dailyTasks) {
        const uuid = uuidById.get(String(task.assigned_to));
        if (!uuid) continue;
        if (!grouped.has(uuid)) grouped.set(uuid, []);
        grouped.get(uuid).push(task);
    }

    for (const [uuid, tasks] of grouped.entries()) {
        const payload = buildDailyTodoDigest(uuid, tasks, todayStr);
        if (!payload) continue;
        await sendWorkerNotification(payload);
    }
}

async function runBirthdayAndAnniversaryPush(now = new Date()) {
    const ist = getIstParts(now);
    const staffList = await StaffModel.find(
        { delete: { $ne: true }, uuid: { $ne: null } },
        { uuid: 1, first_name: 1, last_name: 1, dob: 1, join_date: 1 }
    ).lean();

    for (const staff of staffList) {
        const birthday = buildBirthdayNotification(staff, ist);
        if (birthday) await sendWorkerNotification(birthday);

        const anniversary = buildAnniversaryNotification(staff, ist);
        if (anniversary) await sendWorkerNotification(anniversary);
    }
}

let minuteTickBusy = false;

function registerNotificationSchedulers() {
    // Shift punch-in/punch-out reminders & timed To-Do reminders (every minute in IST)
    cron.schedule('0 * * * * *', async () => {
        if (minuteTickBusy) return;
        minuteTickBusy = true;
        try {
            await runShiftAndTimedTodoTick(new Date());
        } catch (err) {
            console.error('Notification minute tick failed:', err?.message || err);
        } finally {
            minuteTickBusy = false;
        }
    }, {
        scheduled: true,
        timezone: IST_TIMEZONE,
    });

    // Daily date-only To-Do digest at 09:30 AM IST
    cron.schedule('0 30 9 * * *', async () => {
        try {
            await runDailyTodoDigest(new Date());
        } catch (err) {
            console.error('Daily To-Do digest failed:', err?.message || err);
        }
    }, {
        scheduled: true,
        timezone: IST_TIMEZONE,
    });

    // Birthday & Work Anniversary wishes at 10:00 AM IST
    cron.schedule('0 0 10 * * *', async () => {
        try {
            await runBirthdayAndAnniversaryPush(new Date());
        } catch (err) {
            console.error('Birthday/Anniversary push failed:', err?.message || err);
        }
    }, {
        scheduled: true,
        timezone: IST_TIMEZONE,
    });
}

module.exports = {
    IST_TIMEZONE,
    getIstParts,
    parseHHmmToMinutes,
    shouldSendPunchOutReminder,
    shouldSendPunchInReminder,
    buildBirthdayNotification,
    buildAnniversaryNotification,
    buildDailyTodoDigest,
    runShiftAndTimedTodoTick,
    runDailyTodoDigest,
    runBirthdayAndAnniversaryPush,
    registerNotificationSchedulers,
};
