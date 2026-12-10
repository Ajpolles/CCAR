import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import pg from 'pg';
import dotenv from 'dotenv';
import bcrypt from 'bcrypt';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

dotenv.config({ path: new URL('../backend/.env', import.meta.url), quiet: true });
const { Pool } = pg;
const adminPool = new Pool({
    user: process.env.DB_USER, host: process.env.DB_HOST, database: process.env.DB_NAME,
    password: process.env.DB_PASSWORD, port: Number(process.env.DB_PORT) || 5432,
    connectionTimeoutMillis: 3000
});
const testDatabase = `ccars_test_advance_${randomUUID().replaceAll('-', '')}`;
const PORT = 6200 + Math.floor(Math.random() * 300);
const base = `http://127.0.0.1:${PORT}`;
const day = (offset) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
const DATE_A = day(7);   // has a published schedule 08:00-10:00, one slot pre-booked
const DATE_FREE = day(10); // no published schedule at all
let pool;
let serverProcess;
let tokens = {};
let ids = {};

const call = async (method, path, { token, body } = {}) => {
    const res = await fetch(`${base}${path}`, {
        method,
        headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {})
    });
    return { status: res.status, data: await res.json().catch(() => ({})) };
};
const consent = { version: 1, acknowledged: true };
let fallbackAck;
const advance = (overrides = {}, token = tokens.student) => call('POST', '/api/appointments/advance', {
    token,
    body: {
        date: DATE_FREE, time: '11:00', preferred_end_time: '11:30',
        alternative_date: day(11), alternative_time: '09:00',
        reason: 'Follow-up pain', appointment_type_id: ids.typeId,
        additional_information: { urgency: 'urgent' }, consent,
        profession_acknowledgment: fallbackAck, ...overrides
    }
});
const patchStatus = (id, body, token) => call('PATCH', `/api/admin/appointments/${id}/status`, { token, body });
const notificationsOf = async (token) => {
    const res = await call('GET', '/api/notifications?limit=50&offset=0', { token });
    assert.equal(res.status, 200);
    return res.data.notifications || [];
};

before(async () => {
    await adminPool.query(`CREATE DATABASE "${testDatabase}"`);
    pool = new Pool({
        user: process.env.DB_USER, host: process.env.DB_HOST, database: testDatabase,
        password: process.env.DB_PASSWORD, port: Number(process.env.DB_PORT) || 5432
    });
    await pool.query(await readFile(new URL('../backend/schema.sql', import.meta.url), 'utf8'));

    const hash = await bcrypt.hash('advance-test-password', 10);
    const mkUser = async (sql, params) => (await pool.query(sql, params)).rows[0].user_id;
    ids.staffA = await mkUser(`INSERT INTO users (first_name,last_name,email,password_hash,role,position) VALUES ('Staff','Alpha','adv-staff-a@example.test',$1,'admin','Doctor') RETURNING user_id`, [hash]);
    ids.staffB = await mkUser(`INSERT INTO users (first_name,last_name,email,password_hash,role,position) VALUES ('Staff','Beta','adv-staff-b@example.test',$1,'admin','Nurse') RETURNING user_id`, [hash]);
    ids.otherStudent = await mkUser(`INSERT INTO users (first_name,last_name,email,password_hash,role,student_number) VALUES ('Other','Student','adv-other@example.test',$1,'student','ADV-002') RETURNING user_id`, [hash]);
    ids.student = await mkUser(`INSERT INTO users (first_name,last_name,email,password_hash,role,student_number,course,year_level,section) VALUES ('Adv','Student','adv-student@example.test',$1,'student','ADV-001','BSIT','3','A') RETURNING user_id`, [hash]);

    ids.typeId = (await pool.query(
        `INSERT INTO appointment_types (name, description, duration_minutes, capacity_per_slot, requires_approval, is_active, created_by)
         VALUES ('General consultation','General clinic visit',30,1,TRUE,TRUE,$1) RETURNING id`, [ids.staffA])).rows[0].id;
    ids.scheduleA = (await pool.query(
        `INSERT INTO staff_schedules (user_id, available_date, start_time, end_time, is_available)
         VALUES ($1,$2,'08:00','10:00',TRUE) RETURNING id`, [ids.staffA, DATE_A])).rows[0].id;
    // Pre-book the 08:00 slot on DATE_A with the other student (confirmed).
    await pool.query(
        `INSERT INTO appointments (reference_number, user_id, schedule_id, appointment_type_id, appointment_date, appointment_time, reason, status)
         VALUES ('CCAR-ADV-PREBOOK', $1, $2, $3, $4, '08:00', 'Existing booking', 'confirmed')`,
        [ids.otherStudent, ids.scheduleA, ids.typeId, DATE_A]);

    serverProcess = spawn('node', ['backend/server.js'], {
        cwd: fileURLToPath(new URL('..', import.meta.url)),
        env: {
            ...process.env, PORT: String(PORT), DB_NAME: testDatabase,
            JWT_SECRET: 'advance-test-jwt-secret-long-enough',
            NOTIFICATION_EMAIL_ENABLED: 'false'
        },
        stdio: ['ignore', 'pipe', 'pipe']
    });
    for (let i = 0; i < 40; i++) {
        try { const r = await fetch(`${base}/api/health`); if (r.ok) break; } catch { /* starting */ }
        await new Promise(resolve => setTimeout(resolve, 500));
    }
    for (const [name, email] of [['staffA', 'adv-staff-a@example.test'], ['staffB', 'adv-staff-b@example.test'], ['student', 'adv-student@example.test'], ['otherStudent', 'adv-other@example.test']]) {
        const login = await call('POST', '/api/auth/login', { body: { email, password: 'advance-test-password' } });
        assert.equal(login.status, 200, `${name} login`);
        tokens[name] = login.data.token;
    }
    const templates = await call('GET', '/api/profession-disclaimers', { token: tokens.student });
    assert.equal(templates.status, 200);
    const general = templates.data.find(template => template.profession_key === 'general');
    assert.ok(general);
    fallbackAck = { version: general.version, acknowledged: true };
});

after(async () => {
    serverProcess?.kill();
    await pool?.end();
    await adminPool.query(`DROP DATABASE IF EXISTS "${testDatabase}" WITH (FORCE)`);
    await adminPool.end();
});

test('unmatched API routes return a JSON 404 (not an HTML error page)', async () => {
    const res = await fetch(`${base}/api/definitely-not-a-route`);
    assert.equal(res.status, 404);
    assert.deepEqual(await res.json(), { error: 'API endpoint not found' });
});

test('normal booking still works on a published schedule', async () => {
    const slots = await call('GET', `/api/available-slots?date=${DATE_A}&appointment_type_id=${ids.typeId}&schedule_id=${ids.scheduleA}`, { token: tokens.student });
    assert.equal(slots.status, 200);
    assert.ok(slots.data.some(slot => slot.time === '08:30'), '08:00 taken, later slots open');

    const booked = await call('POST', '/api/appointments', {
        token: tokens.student,
        body: {
            date: DATE_A, time: '08:30', reason: 'Normal booking check', schedule_id: ids.scheduleA,
            appointment_type_id: ids.typeId, additional_information: {}, consent,
            profession_acknowledgment: fallbackAck
        }
    });
    assert.equal(booked.status, 201);
    assert.equal(booked.data.appointment.status, 'pending');
    ids.normalAppointment = booked.data.appointment.id;
});

test('advance request succeeds with no published schedule and reserves no slot', async () => {
    const res = await advance();
    assert.equal(res.status, 201);
    assert.equal(res.data.appointment.status, 'pending');
    assert.equal(res.data.appointment.schedule_id, null);
    assert.equal(res.data.appointment.additional_information.request_kind, 'advance');
    assert.equal(res.data.appointment.additional_information.preferred_end_time, '11:30');
    assert.equal(res.data.appointment.additional_information.alternative_date, day(11));
    assert.equal(res.data.appointment.additional_information.urgency, 'urgent');
    ids.advanceNoSchedule = res.data.appointment.id;

    const notes = await notificationsOf(tokens.student);
    assert.ok(notes.some(item => item.type === 'advance_request_submitted' && item.appointment_id === ids.advanceNoSchedule));

    // The other student's pre-booked slot is untouched and still the only booking at 08:00.
    const { rows } = await pool.query(
        `SELECT count(*)::int c FROM appointments WHERE appointment_date=$1 AND appointment_time='08:00' AND schedule_id=$2 AND status IN ('pending','confirmed','checked_in','in_consultation')`,
        [DATE_A, ids.scheduleA]);
    assert.equal(rows[0].c, 1);
});

test('advance request is accepted for a fully-booked time and outside published slots', async () => {
    const fullyBooked = await advance({ date: DATE_A, time: '08:00', preferred_end_time: undefined, alternative_date: undefined, alternative_time: undefined });
    assert.equal(fullyBooked.status, 201);
    ids.advanceFullyBooked = fullyBooked.data.appointment.id;

    const outsideSlots = await advance({ date: DATE_A, time: '11:00', preferred_end_time: undefined, alternative_date: undefined, alternative_time: undefined });
    assert.equal(outsideSlots.status, 201);
    ids.advanceOutsideSlots = outsideSlots.data.appointment.id;
});

test('advance validation rejects past dates and inverted time ranges', async () => {
    const past = await advance({ date: day(-1) });
    assert.equal(past.status, 400);
    const inverted = await advance({ preferred_end_time: '10:30' }); // before 11:00 start
    assert.equal(inverted.status, 400);
    const asStudent = await advance({}, tokens.otherStudent);
    assert.equal(asStudent.status, 201, 'any student may submit their own advance request');
    ids.advanceOtherStudent = asStudent.data.appointment.id;
});

test('staff direct-accept of an advance request requires and assigns a schedule', async () => {
    // No schedule_id -> cannot confirm yet.
    const noSchedule = await patchStatus(ids.advanceFullyBooked, { status: 'confirmed' }, tokens.staffB);
    assert.equal(noSchedule.status, 409);

    // Staff acceptance auto-adjusts instead of rejecting: a fully-booked
    // preferred time moves to the nearest open slot on the assigned
    // schedule, an out-of-window time snaps into the window, and a
    // mismatched date moves to the schedule's date.
    const DATE_C = day(12);
    const scheduleC = (await pool.query(
        `INSERT INTO staff_schedules (user_id, available_date, start_time, end_time, is_available)
         VALUES ($1,$2,'08:00','10:00',TRUE) RETURNING id`, [ids.staffB, DATE_C])).rows[0].id;
    await pool.query(
        `INSERT INTO appointments (reference_number, user_id, schedule_id, appointment_type_id, appointment_date, appointment_time, reason, status)
         VALUES ('CCAR-ADV-C-PREBOOK', $1, $2, $3, $4, '08:00', 'Existing booking', 'confirmed')`,
        [ids.otherStudent, scheduleC, ids.typeId, DATE_C]);

    const conflictTarget = await advance({ date: DATE_C, time: '08:00', preferred_end_time: undefined, alternative_date: undefined, alternative_time: undefined });
    assert.equal(conflictTarget.status, 201);
    const conflict = await patchStatus(conflictTarget.data.appointment.id, { status: 'confirmed', schedule_id: scheduleC }, tokens.staffB);
    assert.equal(conflict.status, 200, JSON.stringify(conflict.data));
    const conflictRow = (await pool.query('SELECT appointment_date::text AS d, appointment_time::text AS t, status FROM appointments WHERE id=$1', [conflictTarget.data.appointment.id])).rows[0];
    assert.equal(conflictRow.status, 'confirmed');
    assert.equal(conflictRow.t.slice(0, 5), '08:30', 'fully-booked 08:00 auto-adjusts to the next open slot');

    const misalignedTarget = await advance({ date: DATE_C, time: '11:00', preferred_end_time: undefined, alternative_date: undefined, alternative_time: undefined });
    assert.equal(misalignedTarget.status, 201);
    const misaligned = await patchStatus(misalignedTarget.data.appointment.id, { status: 'confirmed', schedule_id: scheduleC }, tokens.staffA);
    assert.equal(misaligned.status, 200, JSON.stringify(misaligned.data));
    const misalignedRow = (await pool.query('SELECT appointment_time::text AS t FROM appointments WHERE id=$1', [misalignedTarget.data.appointment.id])).rows[0];
    assert.equal(misalignedRow.t.slice(0, 5), '09:30', 'out-of-window 11:00 auto-adjusts to the nearest slot in the window');

    const wrongDateTarget = await advance({ date: day(13), time: '09:00', preferred_end_time: undefined, alternative_date: undefined, alternative_time: undefined });
    assert.equal(wrongDateTarget.status, 201);
    const wrongDate = await patchStatus(wrongDateTarget.data.appointment.id, { status: 'confirmed', schedule_id: scheduleC }, tokens.staffB);
    assert.equal(wrongDate.status, 200, JSON.stringify(wrongDate.data));
    const wrongDateRow = (await pool.query('SELECT appointment_date::text AS d FROM appointments WHERE id=$1', [wrongDateTarget.data.appointment.id])).rows[0];
    assert.equal(wrongDateRow.d, DATE_C, 'appointment date auto-adjusts to the assigned schedule date');

    // Staff publishes a schedule covering the no-schedule advance request, then accepts.
    const published = (await pool.query(
        `INSERT INTO staff_schedules (user_id, available_date, start_time, end_time, is_available)
         VALUES ($1,$2,'10:00','12:00',TRUE) RETURNING id`, [ids.staffB, DATE_FREE])).rows[0].id;
    const accepted = await patchStatus(ids.advanceNoSchedule, { status: 'confirmed', schedule_id: published }, tokens.staffB);
    assert.equal(accepted.status, 200);
    const { rows } = await pool.query('SELECT status, schedule_id FROM appointments WHERE id=$1', [ids.advanceNoSchedule]);
    assert.equal(rows[0].status, 'confirmed');
    assert.equal(rows[0].schedule_id, published);

    const notes = await notificationsOf(tokens.student);
    assert.ok(notes.some(item => item.type === 'appointment_confirmed' && item.appointment_id === ids.advanceNoSchedule));
});

test('staff proposal flow: student accepts one alternative and declines another', async () => {
    // Fully-booked advance: staff proposes 09:00 on DATE_A (open slot).
    const proposal = await call('POST', `/api/admin/appointments/${ids.advanceFullyBooked}/schedule-proposals`, {
        token: tokens.staffA,
        body: { schedule_id: ids.scheduleA, date: DATE_A, time: '09:00', message: 'Your preferred time is booked; 09:00 is open.' }
    });
    assert.equal(proposal.status, 201);

    let notes = await notificationsOf(tokens.student);
    assert.ok(notes.some(item => item.type === 'schedule_proposed' && item.appointment_id === ids.advanceFullyBooked));

    const accepted = await call('PATCH', `/api/appointments/${ids.advanceFullyBooked}/schedule-proposals/${proposal.data.proposal.id}`, {
        token: tokens.student, body: { decision: 'accepted' }
    });
    assert.equal(accepted.status, 200);
    const { rows: moved } = await pool.query(
        `SELECT schedule_id, appointment_time::text t, status FROM appointments WHERE id=$1`, [ids.advanceFullyBooked]);
    assert.equal(moved[0].schedule_id, ids.scheduleA);
    assert.equal(moved[0].t.slice(0, 5), '09:00');
    assert.equal(moved[0].status, 'pending', 'student acceptance assigns the slot but staff still confirms');

    const staffNotes = await notificationsOf(tokens.staffA);
    assert.ok(staffNotes.some(item => item.type === 'schedule_proposal_accepted'));

    // Now staff can confirm directly (schedule assigned, slot open).
    const confirmed = await patchStatus(ids.advanceFullyBooked, { status: 'confirmed' }, tokens.staffA);
    assert.equal(confirmed.status, 200);

    // Decline path on the outside-slots advance request.
    const proposal2 = await call('POST', `/api/admin/appointments/${ids.advanceOutsideSlots}/schedule-proposals`, {
        token: tokens.staffB,
        body: { schedule_id: ids.scheduleA, date: DATE_A, time: '09:30' }
    });
    assert.equal(proposal2.status, 201);
    const declined = await call('PATCH', `/api/appointments/${ids.advanceOutsideSlots}/schedule-proposals/${proposal2.data.proposal.id}`, {
        token: tokens.student, body: { decision: 'rejected', reason: 'Too late for me' }
    });
    assert.equal(declined.status, 200);
    const staffBNotes = await notificationsOf(tokens.staffB);
    assert.ok(staffBNotes.some(item => item.type === 'schedule_proposal_rejected'));
});

test('staff can refuse an advance request with a required reason', async () => {
    const noReason = await patchStatus(ids.advanceOtherStudent, { status: 'rejected' }, tokens.staffA);
    assert.equal(noReason.status, 400);
    const refused = await patchStatus(ids.advanceOtherStudent, { status: 'rejected', reason: 'No clinic availability in that period' }, tokens.staffA);
    assert.equal(refused.status, 200);
    const { rows: history } = await pool.query(
        `SELECT reason FROM appointment_status_history WHERE appointment_id=$1 AND new_status='rejected'`, [ids.advanceOtherStudent]);
    assert.equal(history[0].reason, 'No clinic availability in that period');
    const notes = await notificationsOf(tokens.otherStudent);
    assert.ok(notes.some(item => item.type === 'appointment_rejected' && /No clinic availability/.test(item.message)));
});

test('two staff members cannot confirm the same advance request twice', async () => {
    // Fresh advance request on DATE_FREE at 11:30 (11:00 was confirmed earlier),
    // where a 10:00-12:00 schedule now exists.
    const race = await advance({ date: DATE_FREE, time: '11:30', preferred_end_time: undefined, alternative_date: undefined, alternative_time: undefined }, tokens.otherStudent);
    assert.equal(race.status, 201);
    const published = (await pool.query(`SELECT id FROM staff_schedules WHERE available_date=$1 LIMIT 1`, [DATE_FREE])).rows[0].id;
    const [a, b] = await Promise.all([
        patchStatus(race.data.appointment.id, { status: 'confirmed', schedule_id: published }, tokens.staffA),
        patchStatus(race.data.appointment.id, { status: 'confirmed', schedule_id: published }, tokens.staffB)
    ]);
    assert.deepEqual([a.status, b.status].sort(), [200, 409]);
    const { rows } = await pool.query('SELECT status FROM appointments WHERE id=$1', [race.data.appointment.id]);
    assert.equal(rows[0].status, 'confirmed');
});

test('student consent endpoint is owner-only', async () => {
    const own = await call('GET', `/api/appointments/${ids.advanceNoSchedule}/consent`, { token: tokens.student });
    assert.equal(own.status, 200);
    assert.equal(own.data.acknowledged, true);

    const other = await call('GET', `/api/appointments/${ids.advanceNoSchedule}/consent`, { token: tokens.otherStudent });
    assert.equal(other.status, 404);
});

test('advance requests are visible to staff distinctly in the review list', async () => {
    const list = await call('GET', '/api/admin/appointments', { token: tokens.staffB });
    assert.equal(list.status, 200);
    const target = list.data.find(item => item.id === ids.advanceOutsideSlots);
    assert.ok(target);
    assert.equal(target.additional_information.request_kind, 'advance');
    assert.equal(target.student_email, 'adv-student@example.test');
});

test('booking against an unavailable schedule is saved as pending, not rejected', async () => {
    const unavailableSchedule = (await pool.query(
        `INSERT INTO staff_schedules (user_id, available_date, start_time, end_time, is_available)
         VALUES ($1,$2,'08:00','10:00',FALSE) RETURNING id`, [ids.staffA, DATE_A])).rows[0].id;

    const res = await call('POST', '/api/appointments', {
        token: tokens.student,
        body: {
            date: DATE_A, time: '08:30', reason: 'Unavailable-schedule request', schedule_id: unavailableSchedule,
            appointment_type_id: ids.typeId, additional_information: {}, consent,
            profession_acknowledgment: fallbackAck
        }
    });
    assert.equal(res.status, 201, JSON.stringify(res.data));
    assert.equal(res.data.appointment.status, 'pending', 'unavailable-schedule requests require clinic review');
    assert.equal(res.data.appointment.schedule_id, unavailableSchedule, 'requested schedule is saved');
    assert.equal(res.data.appointment.additional_information.request_kind, 'unavailable_schedule');
    assert.equal(String(res.data.appointment.appointment_time).slice(0, 5), '08:30', 'requested time is saved');
    ids.unavailableScheduleRequest = res.data.appointment.id;

    // Visible in the staff review list.
    const list = await call('GET', '/api/admin/appointments', { token: tokens.staffA });
    assert.equal(list.status, 200);
    const seen = list.data.find(item => item.id === ids.unavailableScheduleRequest);
    assert.ok(seen, 'pending unavailable-schedule request appears in admin list');
    assert.equal(seen.status, 'pending');

    // Staff can always accept: confirmation succeeds against the assigned
    // schedule even though it is flagged unavailable (date/time auto-adjust
    // to the schedule).
    const confirm = await patchStatus(ids.unavailableScheduleRequest, { status: 'confirmed' }, tokens.staffA);
    assert.equal(confirm.status, 200, JSON.stringify(confirm.data));
    const confirmedRow = (await pool.query('SELECT status, schedule_id FROM appointments WHERE id=$1', [ids.unavailableScheduleRequest])).rows[0];
    assert.equal(confirmedRow.status, 'confirmed');
    assert.equal(confirmedRow.schedule_id, unavailableSchedule);
});

test('booking outside the schedule window or on a mismatched date is saved as pending', async () => {
    const outsideWindow = await call('POST', '/api/appointments', {
        token: tokens.student,
        body: {
            date: DATE_A, time: '11:00', reason: 'Outside window request', schedule_id: ids.scheduleA,
            appointment_type_id: ids.typeId, additional_information: {}, consent,
            profession_acknowledgment: fallbackAck
        }
    });
    assert.equal(outsideWindow.status, 201, JSON.stringify(outsideWindow.data));
    assert.equal(outsideWindow.data.appointment.status, 'pending');
    assert.equal(outsideWindow.data.appointment.schedule_id, ids.scheduleA);

    const wrongDate = await call('POST', '/api/appointments', {
        token: tokens.student,
        body: {
            date: DATE_FREE, time: '08:30', reason: 'Wrong-date request', schedule_id: ids.scheduleA,
            appointment_type_id: ids.typeId, additional_information: {}, consent,
            profession_acknowledgment: fallbackAck
        }
    });
    assert.equal(wrongDate.status, 201, JSON.stringify(wrongDate.data));
    assert.equal(wrongDate.data.appointment.status, 'pending');
});

test('booking with a nonexistent schedule_id is still rejected', async () => {
    const res = await call('POST', '/api/appointments', {
        token: tokens.student,
        body: {
            date: DATE_A, time: '08:30', reason: 'Bogus schedule', schedule_id: 999999,
            appointment_type_id: ids.typeId, additional_information: {}, consent,
            profession_acknowledgment: fallbackAck
        }
    });
    assert.equal(res.status, 400);
});

test('booking with no schedule selected is saved as a pending advance request', async () => {
    const res = await call('POST', '/api/appointments', {
        token: tokens.student,
        body: {
            date: DATE_FREE, time: '11:00', reason: 'No schedule selected', schedule_id: null,
            appointment_type_id: ids.typeId, additional_information: {}, consent,
            profession_acknowledgment: fallbackAck
        }
    });
    assert.equal(res.status, 201, JSON.stringify(res.data));
    assert.equal(res.data.appointment.status, 'pending');
    assert.equal(res.data.appointment.schedule_id, null);
    assert.equal(res.data.appointment.additional_information.request_kind, 'advance');
    ids.noScheduleRequest = res.data.appointment.id;

    const list = await call('GET', '/api/admin/advance-requests', { token: tokens.staffB });
    assert.equal(list.status, 200);
    assert.ok(list.data.some(item => item.id === ids.noScheduleRequest),
        'no-schedule request appears in the staff advance-request triage list');
});

test('flexible-time request with empty schedule_id/time is saved with a NULL time', async () => {
    const res = await call('POST', '/api/appointments', {
        token: tokens.student,
        body: {
            date: DATE_FREE, time: '', flexible_time: true, reason: '123', schedule_id: '',
            appointment_type_id: ids.typeId, additional_information: {}, consent,
            profession_acknowledgment: fallbackAck
        }
    });
    assert.equal(res.status, 201, JSON.stringify(res.data));
    assert.equal(res.data.appointment.status, 'pending');
    assert.equal(res.data.appointment.schedule_id, null);
    assert.equal(res.data.appointment.appointment_time, null, 'no invented time is stored');
    assert.equal(res.data.appointment.additional_information.flexible_time, true);
    assert.equal(res.data.appointment.additional_information.request_kind, 'advance');
    ids.flexibleRequest = res.data.appointment.id;

    const { rows } = await pool.query('SELECT appointment_time FROM appointments WHERE id=$1', [ids.flexibleRequest]);
    assert.equal(rows[0].appointment_time, null);
});

test('flexible-time request with a schedule keeps the schedule and a NULL time', async () => {
    const res = await call('POST', '/api/appointments', {
        token: tokens.student,
        body: {
            date: DATE_A, time: '', flexible_time: true, reason: 'Flexible with schedule', schedule_id: ids.scheduleA,
            appointment_type_id: ids.typeId, additional_information: {}, consent,
            profession_acknowledgment: fallbackAck
        }
    });
    assert.equal(res.status, 201, JSON.stringify(res.data));
    assert.equal(res.data.appointment.status, 'pending');
    assert.equal(res.data.appointment.schedule_id, ids.scheduleA);
    assert.equal(res.data.appointment.appointment_time, null);
    assert.equal(res.data.appointment.additional_information.request_kind, 'unavailable_schedule');
    assert.equal(res.data.appointment.additional_information.flexible_time, true);
});

test('staff confirmation of a flexible request assigns schedule and time', async () => {
    const bare = await patchStatus(ids.flexibleRequest, { status: 'confirmed' }, tokens.staffB);
    assert.equal(bare.status, 409, 'cannot confirm without schedule/time');

    const published = (await pool.query(`SELECT id FROM staff_schedules WHERE available_date=$1 LIMIT 1`, [DATE_FREE])).rows[0].id;
    const confirmed = await patchStatus(ids.flexibleRequest,
        { status: 'confirmed', schedule_id: published, appointment_time: '10:30' }, tokens.staffB);
    assert.equal(confirmed.status, 200, JSON.stringify(confirmed.data));
    const { rows } = await pool.query('SELECT status, schedule_id, appointment_time::text AS t FROM appointments WHERE id=$1', [ids.flexibleRequest]);
    assert.equal(rows[0].status, 'confirmed');
    assert.equal(rows[0].schedule_id, published);
    assert.equal(rows[0].t.slice(0, 5), '10:30');

    // Accepting a no-schedule request with only a schedule assigned also
    // auto-adjusts to a free slot on that schedule (no time needed).
    const autoAssigned = await patchStatus(ids.noScheduleRequest, { status: 'confirmed', schedule_id: published }, tokens.staffB);
    assert.equal(autoAssigned.status, 200, JSON.stringify(autoAssigned.data));
    const autoRow = (await pool.query('SELECT status, appointment_time::text AS t FROM appointments WHERE id=$1', [ids.noScheduleRequest])).rows[0];
    assert.equal(autoRow.status, 'confirmed');
    assert.equal(autoRow.t.slice(0, 5), '10:00', 'nearest free slot to the preferred 11:00 on the 10:00-12:00 schedule');
});

test('missing date, reason, type, consent, or a silent empty time are rejected', async () => {
    const base = {
        date: DATE_FREE, time: '11:00', reason: 'Validation check', schedule_id: null,
        appointment_type_id: ids.typeId, additional_information: {}, consent,
        profession_acknowledgment: fallbackAck
    };
    const post = body => call('POST', '/api/appointments', { token: tokens.student, body });

    assert.equal((await post({ ...base, date: '' })).status, 400, 'missing date');
    assert.equal((await post({ ...base, reason: '' })).status, 400, 'missing reason');
    assert.equal((await post({ ...base, appointment_type_id: '' })).status, 400, 'missing appointment type');
    assert.equal((await post({ ...base, consent: undefined })).status, 400, 'missing consent');
    assert.equal((await post({ ...base, time: '' })).status, 400, 'empty time without flexible_time');
    assert.equal((await post({ ...base, flexible_time: true })).status, 400, 'time together with flexible_time');
});
