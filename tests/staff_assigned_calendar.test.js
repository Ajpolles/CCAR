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
const testDatabase = `ccars_test_staffcal_${randomUUID().replaceAll('-', '')}`;
const PORT = 6800 + Math.floor(Math.random() * 200);
const base = `http://127.0.0.1:${PORT}`;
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

before(async () => {
    await adminPool.query(`CREATE DATABASE "${testDatabase}"`);
    pool = new Pool({
        user: process.env.DB_USER, host: process.env.DB_HOST, database: testDatabase,
        password: process.env.DB_PASSWORD, port: Number(process.env.DB_PORT) || 5432
    });
    await pool.query(await readFile(new URL('../backend/schema.sql', import.meta.url), 'utf8'));

    const hash = await bcrypt.hash('staff-calendar-password', 10);
    const mk = async (sql, params) => (await pool.query(sql, params)).rows[0].user_id;
    ids.staffA = await mk(`INSERT INTO users (first_name,last_name,email,password_hash,role,position) VALUES ('Alpha','Staff','cal-a@example.test',$1,'admin','Dentist') RETURNING user_id`, [hash]);
    ids.staffB = await mk(`INSERT INTO users (first_name,last_name,email,password_hash,role,position) VALUES ('Beta','Staff','cal-b@example.test',$1,'admin','Clinic Physician') RETURNING user_id`, [hash]);
    ids.student1 = await mk(`INSERT INTO users (first_name,last_name,email,password_hash,role,student_number) VALUES ('One','Student','cal-s1@example.test',$1,'student','CAL-001') RETURNING user_id`, [hash]);
    ids.student2 = await mk(`INSERT INTO users (first_name,last_name,email,password_hash,role,student_number) VALUES ('Two','Student','cal-s2@example.test',$1,'student','CAL-002') RETURNING user_id`, [hash]);
    ids.typeId = (await pool.query(
        `INSERT INTO appointment_types (name, duration_minutes, capacity_per_slot, requires_approval, is_active, created_by)
         VALUES ('General consultation',30,1,TRUE,TRUE,$1) RETURNING id`, [ids.staffA])).rows[0].id;
    const day = (offset) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
    const schedA = (await pool.query(
        `INSERT INTO staff_schedules (user_id, available_date, start_time, end_time, is_available) VALUES ($1,$2,'08:00','12:00',TRUE) RETURNING id`, [ids.staffA, day(2)])).rows[0].id;
    const schedB = (await pool.query(
        `INSERT INTO staff_schedules (user_id, available_date, start_time, end_time, is_available) VALUES ($1,$2,'08:00','12:00',TRUE) RETURNING id`, [ids.staffB, day(2)])).rows[0].id;
    ids.apptA = (await pool.query(
        `INSERT INTO appointments (reference_number, user_id, schedule_id, appointment_type_id, appointment_date, appointment_time, reason, status)
         VALUES ('CCAR-CAL-A', $1, $2, $3, $4, '09:00', 'Toothache', 'pending') RETURNING id`, [ids.student1, schedA, ids.typeId, day(2)])).rows[0].id;
    ids.apptB = (await pool.query(
        `INSERT INTO appointments (reference_number, user_id, schedule_id, appointment_type_id, appointment_date, appointment_time, reason, status)
         VALUES ('CCAR-CAL-B', $1, $2, $3, $4, '10:00', 'Fever', 'pending') RETURNING id`, [ids.student2, schedB, ids.typeId, day(2)])).rows[0].id;

    serverProcess = spawn('node', ['backend/server.js'], {
        cwd: fileURLToPath(new URL('..', import.meta.url)),
        env: {
            ...process.env, PORT: String(PORT), DB_NAME: testDatabase,
            JWT_SECRET: 'staff-calendar-test-jwt-secret-long-enough',
            NOTIFICATION_EMAIL_ENABLED: 'false'
        },
        stdio: ['ignore', 'pipe', 'pipe']
    });
    for (let i = 0; i < 40; i++) {
        try { const r = await fetch(`${base}/api/health`); if (r.ok) break; } catch { /* starting */ }
        await new Promise(resolve => setTimeout(resolve, 500));
    }
    for (const [name, email] of [['staffA', 'cal-a@example.test'], ['staffB', 'cal-b@example.test'], ['student', 'cal-s1@example.test']]) {
        const login = await call('POST', '/api/auth/login', { body: { email, password: 'staff-calendar-password' } });
        assert.equal(login.status, 200, `${name} login`);
        tokens[name] = login.data.token;
    }
});

after(async () => {
    serverProcess?.kill();
    await pool?.end();
    await adminPool.query(`DROP DATABASE IF EXISTS "${testDatabase}" WITH (FORCE)`);
    await adminPool.end();
});

test('student list includes every student with per-caller assignment counts', async () => {
    const a = await call('GET', '/api/admin/my-students', { token: tokens.staffA });
    assert.equal(a.status, 200);
    assert.deepEqual(a.data.map(row => row.id).sort(), [ids.student1, ids.student2].sort());
    const aById = Object.fromEntries(a.data.map(row => [row.id, row]));
    assert.ok(aById[ids.student1].assigned_to_me_count >= 1);
    assert.equal(aById[ids.student2].assigned_to_me_count, 0);
    assert.ok(aById[ids.student2].other_assigned_count >= 1);

    const b = await call('GET', '/api/admin/my-students', { token: tokens.staffB });
    assert.equal(b.status, 200);
    assert.deepEqual(b.data.map(row => row.id).sort(), [ids.student1, ids.student2].sort());
    const bById = Object.fromEntries(b.data.map(row => [row.id, row]));
    assert.ok(bById[ids.student2].assigned_to_me_count >= 1);
    assert.equal(bById[ids.student1].assigned_to_me_count, 0);
});

test('all-students mode returns only the caller\'s assigned appointments', async () => {
    const a = await call('GET', '/api/admin/my-appointments', { token: tokens.staffA });
    assert.equal(a.status, 200);
    assert.deepEqual(a.data.map(row => row.id), [ids.apptA]);

    const b = await call('GET', '/api/admin/my-appointments', { token: tokens.staffB });
    assert.equal(b.status, 200);
    assert.deepEqual(b.data.map(row => row.id), [ids.apptB]);

    const asStudent = await call('GET', '/api/admin/my-appointments', { token: tokens.student });
    assert.equal(asStudent.status, 403);
});

test('all-students mode returns every assigned appointment across students', async () => {
    // A third student assigned to Staff A with an appointment on the same
    // date as student1's, plus a second appointment for student1.
    const student3 = (await pool.query(
        `INSERT INTO users (first_name,last_name,email,password_hash,role,student_number)
         VALUES ('Three','Student','cal-s3@example.test','unused','student','CAL-003') RETURNING user_id`)).rows[0].user_id;
    const day = (offset) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
    const schedA2 = (await pool.query(
        `INSERT INTO staff_schedules (user_id, available_date, start_time, end_time, is_available)
         VALUES ($1,$2,'08:00','12:00',TRUE) RETURNING id`, [ids.staffA, day(3)])).rows[0].id;
    await pool.query(
        `INSERT INTO appointments (reference_number, user_id, schedule_id, appointment_type_id, appointment_date, appointment_time, reason, status)
         VALUES ('CCAR-CAL-A2', $1, $2, $3, $4, '09:30', 'Second visit', 'confirmed')`, [ids.student1, schedA2, ids.typeId, day(3)]);
    await pool.query(
        `INSERT INTO appointments (reference_number, user_id, schedule_id, appointment_type_id, appointment_date, appointment_time, reason, status)
         VALUES ('CCAR-CAL-A3', $1, $2, $3, $4, '10:00', 'Same-day overlap', 'pending')`, [student3, schedA2, ids.typeId, day(3)]);

    const all = await call('GET', '/api/admin/my-appointments', { token: tokens.staffA });
    assert.equal(all.status, 200);
    const mine = all.data.filter(row => row.id !== ids.apptB);
    assert.equal(mine.length, 3, 'all three Staff A appointments across two students');
    assert.deepEqual([...new Set(mine.map(row => row.user_id))].sort(), [ids.student1, student3].sort());

    const students = await call('GET', '/api/admin/my-students', { token: tokens.staffA });
    assert.equal(students.data.length, 3, 'all student accounts are listed, including Staff B\'s student');

    const onlyStudent3 = await call('GET', `/api/admin/my-students/${student3}/appointments`, { token: tokens.staffA });
    assert.equal(onlyStudent3.status, 200);
    assert.equal(onlyStudent3.data.length, 1);
    assert.equal(onlyStudent3.data[0].user_id, student3);
});

test('assigned-student appointments are enforced server-side', async () => {
    const own = await call('GET', `/api/admin/my-students/${ids.student1}/appointments`, { token: tokens.staffA });
    assert.equal(own.status, 200);
    assert.ok(own.data.map(row => row.id).includes(ids.apptA));
    assert.ok(own.data.every(row => row.user_id === ids.student1));

    // Clinic-wide staff authorization: Staff B may view Student 1's
    // appointments in the individual view (default combined view still
    // excludes appointments assigned only to Staff A).
    const intruder = await call('GET', `/api/admin/my-students/${ids.student1}/appointments`, { token: tokens.staffB });
    assert.equal(intruder.status, 200);
    assert.ok(intruder.data.map(row => row.id).includes(ids.apptA));

    const asStudent = await call('GET', `/api/admin/my-students/${ids.student1}/appointments`, { token: tokens.student });
    assert.equal(asStudent.status, 403);

    const unauthenticated = await fetch(`${base}/api/admin/my-students`);
    assert.equal(unauthenticated.status, 401);
});

test('student list is deduplicated and combined calendar returns every appointment (3 students / 6 appointments)', async () => {
    const day = (offset) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
    const student3Id = (await pool.query(`SELECT user_id FROM users WHERE email='cal-s3@example.test'`)).rows[0].user_id;
    const sched = async (date) => (await pool.query(
        `INSERT INTO staff_schedules (user_id, available_date, start_time, end_time, is_available)
         VALUES ($1,$2,'08:00','17:00',TRUE) RETURNING id`, [ids.staffA, date])).rows[0].id;
    const addAppt = async (ref, studentId, scheduleId, date, time) => pool.query(
        `INSERT INTO appointments (reference_number, user_id, schedule_id, appointment_type_id, appointment_date, appointment_time, reason, status)
         VALUES ($1,$2,$3,$4,$5,$6,'Follow-up visit','confirmed')`, [ref, studentId, scheduleId, ids.typeId, date, time]);
    // Student A (student1): +1 → 3 total. Student B (student2): +2 with A. Student C (student3): stays 1.
    await addAppt('CCAR-CAL-A4', ids.student1, await sched(day(4)), day(4), '09:00');
    await addAppt('CCAR-CAL-A5', ids.student2, await sched(day(5)), day(5), '10:00');
    await addAppt('CCAR-CAL-A6', ids.student2, await sched(day(6)), day(6), '11:00');

    const students = await call('GET', '/api/admin/my-students', { token: tokens.staffA });
    assert.equal(students.status, 200);
    assert.equal(students.data.length, 3, 'exactly one entry per student');
    assert.equal(new Set(students.data.map(row => row.id)).size, 3);
    const byId = Object.fromEntries(students.data.map(row => [row.id, row]));
    assert.equal(byId[ids.student1].assigned_to_me_count, 3);
    assert.equal(byId[ids.student2].assigned_to_me_count, 2);
    assert.equal(byId[student3Id].assigned_to_me_count, 1);

    const all = await call('GET', '/api/admin/my-appointments', { token: tokens.staffA });
    assert.equal(all.status, 200);
    assert.equal(all.data.length, 6, 'all six appointments across the three students');
    assert.equal(new Set(all.data.map(row => row.id)).size, 6, 'no duplicated appointment records');
    const perStudent = {};
    for (const row of all.data) perStudent[row.user_id] = (perStudent[row.user_id] || 0) + 1;
    assert.deepEqual(perStudent, { [ids.student1]: 3, [ids.student2]: 2, [student3Id]: 1 });

    // Individual view is clinic-wide: student2 also has an appointment with Staff B.
    for (const [studentId, expected] of [[ids.student1, 3], [ids.student2, 3], [student3Id, 1]]) {
        const own = await call('GET', `/api/admin/my-students/${studentId}/appointments`, { token: tokens.staffA });
        assert.equal(own.status, 200);
        assert.equal(own.data.length, expected);
        assert.ok(own.data.every(row => row.user_id === studentId));
    }

    const bAll = await call('GET', '/api/admin/my-appointments', { token: tokens.staffB });
    assert.equal(bAll.status, 200);
    assert.deepEqual(bAll.data.map(row => row.id), [ids.apptB], 'Staff B combined view unchanged');
});

test('students with no appointments and unassigned appointments appear correctly', async () => {
    const day = (offset) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
    const student4 = (await pool.query(
        `INSERT INTO users (first_name,last_name,email,password_hash,role,student_number)
         VALUES ('Four','Student','cal-s4@example.test','unused','student','CAL-004') RETURNING user_id`)).rows[0].user_id;

    const list = await call('GET', '/api/admin/my-students', { token: tokens.staffA });
    assert.equal(list.status, 200);
    const entry = list.data.find(row => row.id === student4);
    assert.ok(entry, 'student with no appointments is still listed once');
    assert.equal(entry.appointment_count, 0);

    const own = await call('GET', `/api/admin/my-students/${student4}/appointments`, { token: tokens.staffA });
    assert.equal(own.status, 200);
    assert.deepEqual(own.data, [], 'empty schedule for a student with no appointments');

    const unassignedId = (await pool.query(
        `INSERT INTO appointments (reference_number, user_id, schedule_id, appointment_type_id, appointment_date, appointment_time, reason, additional_information, status)
         VALUES ('CCAR-CAL-U1', $1, NULL, $2, $3, '09:00', 'Unassigned visit', '{"request_kind":"advance"}', 'pending') RETURNING id`,
        [student4, ids.typeId, day(12)])).rows[0].id;

    for (const token of [tokens.staffA, tokens.staffB]) {
        const combined = await call('GET', '/api/admin/my-appointments', { token });
        assert.equal(combined.status, 200);
        assert.ok(combined.data.map(row => row.id).includes(unassignedId), 'unassigned appointment appears in combined view for any staff');
    }
    const after = await call('GET', `/api/admin/my-students/${student4}/appointments`, { token: tokens.staffB });
    assert.equal(after.status, 200);
    assert.deepEqual(after.data.map(row => row.id), [unassignedId]);
    const { rows } = await pool.query('SELECT schedule_id FROM appointments WHERE id=$1', [unassignedId]);
    assert.equal(rows[0].schedule_id, null, 'reading the calendar never auto-assigns the appointment');
});
