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
const testDatabase = `ccars_test_recur_${randomUUID().replaceAll('-', '')}`;
const PORT = 7400 + Math.floor(Math.random() * 200);
const base = `http://127.0.0.1:${PORT}`;
let pool;
let serverProcess;
let staffToken;
let studentToken;
let typeId;
let templateId;
let fallbackAck;
let mondayA;
let mondayB;
let tuesdayA;

const dateKey = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
const addDays = (date, days) => { const d = new Date(date); d.setDate(d.getDate() + days); return d; };

const call = async (method, path, { token, body } = {}) => {
    const res = await fetch(`${base}${path}`, {
        method,
        headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {})
    });
    return { status: res.status, data: await res.json().catch(() => ({})) };
};
const slotsFor = (date) => call('GET', `/api/available-slots?date=${date}&appointment_type_id=${typeId}`, { token: studentToken });
const book = (overrides = {}) => call('POST', '/api/appointments', {
    token: studentToken,
    body: {
        date: dateKey(mondayB), time: '08:00', reason: 'Recurring schedule check',
        schedule_id: templateId, appointment_type_id: typeId,
        additional_information: { urgency: 'normal' },
        consent: { version: 1, acknowledged: true },
        profession_acknowledgment: fallbackAck,
        ...overrides
    }
});

before(async () => {
    await adminPool.query(`CREATE DATABASE "${testDatabase}"`);
    pool = new Pool({
        user: process.env.DB_USER, host: process.env.DB_HOST, database: testDatabase,
        password: process.env.DB_PASSWORD, port: Number(process.env.DB_PORT) || 5432
    });
    await pool.query(await readFile(new URL('../backend/schema.sql', import.meta.url), 'utf8'));

    const hash = await bcrypt.hash('recur-password', 10);
    const staffId = (await pool.query(
        `INSERT INTO users (first_name,last_name,email,password_hash,role,position)
         VALUES ('Recur','Staff','recur-staff@example.test',$1,'admin','Dentist') RETURNING user_id`, [hash])).rows[0].user_id;
    await pool.query(
        `INSERT INTO users (first_name,last_name,email,password_hash,role,student_number)
         VALUES ('Recur','Student','recur-student@example.test',$1,'student','RECUR-001') RETURNING user_id`, [hash]);
    typeId = (await pool.query(
        `INSERT INTO appointment_types (name, duration_minutes, capacity_per_slot, requires_approval, is_active, created_by)
         VALUES ('General consultation',30,1,TRUE,TRUE,$1) RETURNING id`, [staffId])).rows[0].id;

    const today = new Date();
    const toMonday = ((8 - today.getDay()) % 7) || 7;
    mondayA = addDays(today, toMonday);
    mondayB = addDays(mondayA, 7);
    tuesdayA = addDays(mondayA, 1);

    serverProcess = spawn('node', ['backend/server.js'], {
        cwd: fileURLToPath(new URL('..', import.meta.url)),
        env: {
            ...process.env, PORT: String(PORT), DB_NAME: testDatabase,
            JWT_SECRET: 'recurring-schedules-test-jwt-secret',
            NOTIFICATION_EMAIL_ENABLED: 'false'
        },
        stdio: ['ignore', 'pipe', 'pipe']
    });
    for (let i = 0; i < 40; i++) {
        try { const r = await fetch(`${base}/api/health`); if (r.ok) break; } catch { /* starting */ }
        await new Promise(resolve => setTimeout(resolve, 500));
    }
    const staffLogin = await call('POST', '/api/auth/login', { body: { email: 'recur-staff@example.test', password: 'recur-password' } });
    assert.equal(staffLogin.status, 200);
    staffToken = staffLogin.data.token;
    const studentLogin = await call('POST', '/api/auth/login', { body: { email: 'recur-student@example.test', password: 'recur-password' } });
    assert.equal(studentLogin.status, 200);
    studentToken = studentLogin.data.token;

    const templates = await call('GET', '/api/profession-disclaimers', { token: studentToken });
    const general = (Array.isArray(templates.data) ? templates.data : []).find(t => t.profession_key === 'general');
    fallbackAck = { version: general?.version ?? 1, acknowledged: true };
});

after(async () => {
    serverProcess?.kill();
    await pool?.end();
    await adminPool.query(`DROP DATABASE IF EXISTS "${testDatabase}" WITH (FORCE)`);
    await adminPool.end();
});

test('staff create a recurring Monday template; overlaps and bad weekdays rejected', async () => {
    const created = await call('POST', '/api/admin/schedules', {
        token: staffToken, body: { weekday: 1, start_time: '08:00', end_time: '12:00' }
    });
    assert.equal(created.status, 201);
    assert.equal(created.data.schedule.is_recurring, true);
    assert.equal(Number(created.data.schedule.weekday), 1);
    assert.equal(created.data.schedule.available_date, null);
    templateId = created.data.schedule.id;

    const overlap = await call('POST', '/api/admin/schedules', {
        token: staffToken, body: { weekday: 1, start_time: '10:00', end_time: '13:00' }
    });
    assert.equal(overlap.status, 409);

    const badWeekday = await call('POST', '/api/admin/schedules', {
        token: staffToken, body: { weekday: 7, start_time: '08:00', end_time: '09:00' }
    });
    assert.equal(badWeekday.status, 400);

    const badRange = await call('POST', '/api/admin/schedules', {
        token: staffToken, body: { weekday: 3, start_time: '12:00', end_time: '08:00' }
    });
    assert.equal(badRange.status, 400);
});

test('slots repeat on the same weekday in later weeks; other weekdays have none', async () => {
    const a = await slotsFor(dateKey(mondayA));
    assert.equal(a.status, 200);
    assert.ok(a.data.length > 0, 'first Monday has slots');
    assert.ok(a.data.every(slot => slot.date === dateKey(mondayA) && slot.schedule_id === templateId));

    const b = await slotsFor(dateKey(mondayB));
    assert.equal(b.status, 200);
    assert.ok(b.data.length > 0, 'the following Monday repeats automatically');
    assert.deepEqual(b.data.map(s => s.time), a.data.map(s => s.time));

    const tue = await slotsFor(dateKey(tuesdayA));
    assert.equal(tue.status, 200);
    assert.deepEqual(tue.data, [], 'Tuesday has no template and no slots');
});

test('student can book against the template weeks ahead; conflicts blocked', async () => {
    const booked = await book();
    assert.equal(booked.status, 201, JSON.stringify(booked.data));
    const { rows: bookedRows } = await pool.query(
        `SELECT appointment_date::text AS d FROM appointments WHERE id=$1`, [booked.data.appointment.id]);
    assert.equal(bookedRows[0].d, dateKey(mondayB));
    assert.equal(booked.data.appointment.schedule_id, templateId);

    const conflict = await book({ date: dateKey(mondayB), time: '08:00' });
    assert.ok([400, 409].includes(conflict.status), `second booking at same slot must fail, got ${conflict.status}`);

    const wrongWeekday = await book({ date: dateKey(tuesdayA), time: '08:00' });
    assert.equal(wrongWeekday.status, 400, 'template does not match Tuesday');
});

test('editing Monday affects only Mondays and preserves the existing booking; deactivate stops slots', async () => {
    // Extending the window must not disturb the existing 08:00 booking.
    const edited = await call('PUT', `/api/admin/schedules/${templateId}`, {
        token: staffToken, body: { weekday: 1, start_time: '08:00', end_time: '13:00' }
    });
    assert.equal(edited.status, 200, JSON.stringify(edited.data));

    const { rows } = await pool.query(
        `SELECT appointment_date::text AS d, appointment_time::text AS t, status FROM appointments WHERE schedule_id=$1`, [templateId]);
    assert.equal(rows.length, 1, 'existing appointment preserved after template edit');
    assert.equal(rows[0].d, dateKey(mondayB));
    assert.equal(rows[0].t.slice(0, 5), '08:00');

    const slots = await slotsFor(dateKey(mondayB));
    assert.ok(slots.data.some(slot => slot.time === '12:00'), 'extended Monday window applies');

    const disabled = await call('PATCH', `/api/admin/schedules/${templateId}/availability`, {
        token: staffToken, body: { is_available: false }
    });
    // Deactivation is refused while a live appointment uses the template; cancel first.
    if (disabled.status === 409) {
        const mine = await call('GET', '/api/appointments', { token: studentToken });
        const appt = mine.data.find(a => a.schedule_id === templateId);
        await call('PATCH', `/api/appointments/${appt.id}/cancel`, { token: studentToken });
        const retry = await call('PATCH', `/api/admin/schedules/${templateId}/availability`, {
            token: staffToken, body: { is_available: false }
        });
        assert.equal(retry.status, 200);
    } else {
        assert.equal(disabled.status, 200, JSON.stringify(disabled.data));
    }
    const after = await slotsFor(dateKey(mondayA));
    assert.deepEqual(after.data, [], 'inactive template generates no slots');
});
