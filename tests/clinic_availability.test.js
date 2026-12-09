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
const testDatabase = `ccars_test_avail_${randomUUID().replaceAll('-', '')}`;
const PORT = 7000 + Math.floor(Math.random() * 200);
const base = `http://127.0.0.1:${PORT}`;
let pool;
let serverProcess;
let staffToken;
let studentToken;
let staffId;
let typeId;
let mondayKey;
let mondayWeekday;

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

    const hash = await bcrypt.hash('clinic-avail-password', 10);
    staffId = (await pool.query(
        `INSERT INTO users (first_name,last_name,email,password_hash,role,position)
         VALUES ('Clinic','Staff','avail-staff@example.test',$1,'admin','Dentist') RETURNING user_id`, [hash])).rows[0].user_id;
    const studentId = (await pool.query(
        `INSERT INTO users (first_name,last_name,email,password_hash,role,student_number)
         VALUES ('Avail','Student','avail-student@example.test',$1,'student','AVAIL-001') RETURNING user_id`, [hash])).rows[0].user_id;
    assert.ok(studentId);
    typeId = (await pool.query(
        `INSERT INTO appointment_types (name, duration_minutes, capacity_per_slot, requires_approval, is_active, created_by)
         VALUES ('General consultation',30,1,TRUE,TRUE,$1) RETURNING id`, [staffId])).rows[0].id;

    const monday = new Date();
    monday.setDate(monday.getDate() + ((8 - monday.getDay()) % 7 || 7));
    mondayWeekday = monday.getDay();
    mondayKey = `${monday.getFullYear()}-${String(monday.getMonth() + 1).padStart(2, '0')}-${String(monday.getDate()).padStart(2, '0')}`;
    await pool.query(
        `INSERT INTO staff_schedules (user_id, available_date, start_time, end_time, is_available)
         VALUES ($1,$2,'08:00','12:00',TRUE)`, [staffId, mondayKey]);

    serverProcess = spawn('node', ['backend/server.js'], {
        cwd: fileURLToPath(new URL('..', import.meta.url)),
        env: {
            ...process.env, PORT: String(PORT), DB_NAME: testDatabase,
            JWT_SECRET: 'clinic-availability-test-jwt-secret-long-enough',
            NOTIFICATION_EMAIL_ENABLED: 'false'
        },
        stdio: ['ignore', 'pipe', 'pipe']
    });
    for (let i = 0; i < 40; i++) {
        try { const r = await fetch(`${base}/api/health`); if (r.ok) break; } catch { /* starting */ }
        await new Promise(resolve => setTimeout(resolve, 500));
    }
    const staffLogin = await call('POST', '/api/auth/login', { body: { email: 'avail-staff@example.test', password: 'clinic-avail-password' } });
    assert.equal(staffLogin.status, 200);
    staffToken = staffLogin.data.token;
    const studentLogin = await call('POST', '/api/auth/login', { body: { email: 'avail-student@example.test', password: 'clinic-avail-password' } });
    assert.equal(studentLogin.status, 200);
    studentToken = studentLogin.data.token;
});

after(async () => {
    serverProcess?.kill();
    await pool?.end();
    await adminPool.query(`DROP DATABASE IF EXISTS "${testDatabase}" WITH (FORCE)`);
    await adminPool.end();
});

test('clinic hours persist, validate, and are staff-only', async () => {
    const initial = await call('GET', '/api/admin/clinic-hours', { token: staffToken });
    assert.equal(initial.status, 200);
    assert.deepEqual(initial.data, []);

    const invalid = await call('PUT', `/api/admin/clinic-hours/${mondayWeekday}`, {
        token: staffToken, body: { open_time: '16:00', close_time: '10:00', is_closed: false }
    });
    assert.equal(invalid.status, 400);

    const saved = await call('PUT', `/api/admin/clinic-hours/${mondayWeekday}`, {
        token: staffToken, body: { open_time: '10:00', close_time: '16:00', is_closed: false }
    });
    assert.equal(saved.status, 200);
    assert.equal(saved.data.clinic_hours.open_time.slice(0, 5), '10:00');

    const reloaded = await call('GET', '/api/admin/clinic-hours', { token: staffToken });
    assert.equal(reloaded.data.length, 1);
    assert.equal(reloaded.data[0].weekday, mondayWeekday);

    const closed = await call('PUT', '/api/admin/clinic-hours/3', {
        token: staffToken, body: { open_time: null, close_time: null, is_closed: true }
    });
    assert.equal(closed.status, 200);
    assert.equal(closed.data.clinic_hours.is_closed, true);
    assert.equal(closed.data.clinic_hours.open_time, null);

    const asStudent = await call('PUT', `/api/admin/clinic-hours/${mondayWeekday}`, {
        token: studentToken, body: { open_time: '09:00', close_time: '17:00', is_closed: false }
    });
    assert.equal(asStudent.status, 403);

    const unauthenticated = await fetch(`${base}/api/admin/clinic-hours`);
    assert.equal(unauthenticated.status, 401);
});

test('available slots respect saved clinic operating hours', async () => {
    const slots = await call('GET', `/api/available-slots?date=${mondayKey}&appointment_type_id=${typeId}`, { token: studentToken });
    assert.equal(slots.status, 200);
    assert.ok(slots.data.length > 0);
    assert.equal(slots.data[0].time, '10:00', 'slots before opening time are excluded');
    assert.ok(slots.data.every(slot => slot.time >= '10:00' && slot.time < '12:00'));
});

test('schedule exceptions create, validate, and toggle', async () => {
    const invalid = await call('POST', '/api/admin/schedule-exceptions', {
        token: staffToken,
        body: { kind: 'leave', staff_id: staffId, start_date: mondayKey, end_date: mondayKey, start_time: '12:00', end_time: '09:00', reason: 'Bad range' }
    });
    assert.equal(invalid.status, 400);

    const created = await call('POST', '/api/admin/schedule-exceptions', {
        token: staffToken,
        body: { kind: 'leave', staff_id: staffId, start_date: mondayKey, end_date: mondayKey, start_time: null, end_time: null, reason: 'Dentist leave' }
    });
    assert.equal(created.status, 201);

    const slots = await call('GET', `/api/available-slots?date=${mondayKey}&appointment_type_id=${typeId}`, { token: studentToken });
    assert.deepEqual(slots.data, [], 'all-day exception removes the day\'s slots');

    const toggled = await call('PATCH', `/api/admin/schedule-exceptions/${created.data.exception.id}`, {
        token: staffToken, body: { is_active: false }
    });
    assert.equal(toggled.status, 200);
    assert.equal(toggled.data.exception.is_active, false);

    const restored = await call('GET', `/api/available-slots?date=${mondayKey}&appointment_type_id=${typeId}`, { token: studentToken });
    assert.ok(restored.data.length > 0, 'deactivating the exception restores slots');

    const asStudent = await call('POST', '/api/admin/schedule-exceptions', {
        token: studentToken,
        body: { kind: 'leave', staff_id: null, start_date: mondayKey, end_date: mondayKey, start_time: null, end_time: null, reason: 'Student attempt' }
    });
    assert.equal(asStudent.status, 403);
});

test('staff can add, edit, and disable their own schedules; overlaps rejected', async () => {
    const date = (offset) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
    const created = await call('POST', '/api/admin/schedules', {
        token: staffToken, body: { available_date: date(16), start_time: '09:00', end_time: '12:00' }
    });
    assert.equal(created.status, 201);
    assert.equal(created.data.schedule.user_id, staffId, 'schedule is owned by the authenticated staff member');
    const scheduleId = created.data.schedule.id;

    const overlap = await call('POST', '/api/admin/schedules', {
        token: staffToken, body: { available_date: date(16), start_time: '11:00', end_time: '13:00' }
    });
    assert.equal(overlap.status, 409);

    const invalid = await call('POST', '/api/admin/schedules', {
        token: staffToken, body: { available_date: date(17), start_time: '12:00', end_time: '09:00' }
    });
    assert.equal(invalid.status, 400);

    const listed = await call('GET', '/api/admin/schedules', { token: staffToken });
    assert.equal(listed.status, 200);
    assert.ok(listed.data.some(row => row.id === scheduleId && row.user_id === staffId));

    const edited = await call('PUT', `/api/admin/schedules/${scheduleId}`, {
        token: staffToken, body: { available_date: date(16), start_time: '10:00', end_time: '13:00' }
    });
    assert.equal(edited.status, 200);

    const disabled = await call('PATCH', `/api/admin/schedules/${scheduleId}/availability`, {
        token: staffToken, body: { is_available: false }
    });
    assert.equal(disabled.status, 200);

    const asStudent = await call('POST', '/api/admin/schedules', {
        token: studentToken, body: { available_date: date(18), start_time: '09:00', end_time: '10:00' }
    });
    assert.equal(asStudent.status, 403);
});

test('appointment types create inactive, activate for students, edit, and deactivate', async () => {
    const created = await call('POST', '/api/admin/appointment-types', {
        token: staffToken,
        body: { name: 'Dental Checkup', description: 'Routine dental check', duration_minutes: 45, capacity_per_slot: 2, requires_approval: true, required_information: [], scheduling_restrictions: {} }
    });
    assert.equal(created.status, 201);
    const typeIdNew = created.data.appointmentType.id;
    assert.equal(created.data.appointmentType.is_active, false, 'new types start inactive');

    const duplicate = await call('POST', '/api/admin/appointment-types', {
        token: staffToken,
        body: { name: 'Dental Checkup', description: '', duration_minutes: 30, capacity_per_slot: 1, requires_approval: true, required_information: [], scheduling_restrictions: {} }
    });
    assert.equal(duplicate.status, 409);

    const studentTypesBefore = await call('GET', '/api/appointment-types', { token: studentToken });
    assert.ok(!studentTypesBefore.data.some(type => type.id === typeIdNew), 'inactive type hidden from students');

    const activated = await call('PATCH', `/api/admin/appointment-types/${typeIdNew}`, { token: staffToken, body: { is_active: true } });
    assert.equal(activated.status, 200);
    const studentTypesAfter = await call('GET', '/api/appointment-types', { token: studentToken });
    assert.ok(studentTypesAfter.data.some(type => type.id === typeIdNew), 'active type visible to students');

    const edited = await call('PUT', `/api/admin/appointment-types/${typeIdNew}`, {
        token: staffToken,
        body: { name: 'Dental Checkup Pro', description: 'Updated', duration_minutes: 60, capacity_per_slot: 1, requires_approval: false, required_information: ['concern'], scheduling_restrictions: {} }
    });
    assert.equal(edited.status, 200);
    assert.equal(edited.data.appointmentType.name, 'Dental Checkup Pro');

    const deactivated = await call('PATCH', `/api/admin/appointment-types/${typeIdNew}`, { token: staffToken, body: { is_active: false } });
    assert.equal(deactivated.status, 200);
    const studentTypesFinal = await call('GET', '/api/appointment-types', { token: studentToken });
    assert.ok(!studentTypesFinal.data.some(type => type.id === typeIdNew), 'deactivated type hidden again');
});
