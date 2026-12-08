import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import dotenv from 'dotenv';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import process from 'node:process';
import { createNotification } from '../backend/notifications.js';

dotenv.config({ path: new URL('../backend/.env', import.meta.url) });
const { Pool } = pg;
const adminPool = new Pool({ user: process.env.DB_USER, host: process.env.DB_HOST, database: process.env.DB_NAME,
    password: process.env.DB_PASSWORD, port: Number(process.env.DB_PORT) || 5432, connectionTimeoutMillis: 3000 });
const testDatabase = `ccars_test_notifications_${randomUUID().replaceAll('-', '')}`;
let pool;
let activeId;
let inactiveId;

before(async () => {
    await adminPool.query(`CREATE DATABASE "${testDatabase}"`);
    pool = new Pool({ user: process.env.DB_USER, host: process.env.DB_HOST, database: testDatabase,
        password: process.env.DB_PASSWORD, port: Number(process.env.DB_PORT) || 5432 });
    await pool.query(await readFile(new URL('../backend/schema.sql', import.meta.url), 'utf8'));
    for (const migration of [
        '002_appointment_consent.sql', '003_notification_message_length.sql',
        '004_notification_email_outbox.sql', '005_patient_documents.sql'
    ]) await pool.query(await readFile(new URL(`../backend/migrations/${migration}`, import.meta.url), 'utf8'));
    activeId = (await pool.query(`INSERT INTO users (first_name,last_name,email,password_hash,role,student_number)
        VALUES ('Active','Student','active@example.test','unused','student','MAIL-A-001') RETURNING user_id`)).rows[0].user_id;
    inactiveId = (await pool.query(`INSERT INTO users (first_name,last_name,email,password_hash,role,student_number,is_active)
        VALUES ('Inactive','Student','inactive@example.test','unused','student','MAIL-I-001',FALSE) RETURNING user_id`)).rows[0].user_id;
});

after(async () => {
    await pool?.end();
    await adminPool.query(`DROP DATABASE IF EXISTS "${testDatabase}" WITH (FORCE)`);
    await adminPool.end();
});

test('notifications enqueue email for active users and skip inactive accounts', async () => {
    const base = { type: 'appointment_completed', title: 'Appointment completed', message: 'Private follow-up details', dedupeKey: 'mail:active' };
    const emailMessage = 'Sign in to CCAR to review your follow-up instructions.';
    await createNotification(pool, { ...base, emailMessage, userId: activeId }, { emailEnabled: true });
    await createNotification(pool, { ...base, userId: inactiveId, dedupeKey: 'mail:inactive' }, { emailEnabled: true });
    await createNotification(pool, { ...base, userId: activeId, dedupeKey: 'mail:disabled' }, { emailEnabled: false });
    const { rows } = await pool.query(`SELECT outbox.recipient_email, outbox.subject, outbox.body
        FROM notification_email_outbox outbox JOIN notifications n ON n.id=outbox.notification_id ORDER BY n.dedupe_key`);
    assert.deepEqual(rows, [{ recipient_email: 'active@example.test', subject: base.title, body: emailMessage }]);
    const saved = await pool.query('SELECT message FROM notifications WHERE dedupe_key=$1', [base.dedupeKey]);
    assert.equal(saved.rows[0].message, base.message);
});
