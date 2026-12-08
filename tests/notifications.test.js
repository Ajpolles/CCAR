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
let verifiedId;
let unverifiedId;

before(async () => {
    await adminPool.query(`CREATE DATABASE "${testDatabase}"`);
    pool = new Pool({ user: process.env.DB_USER, host: process.env.DB_HOST, database: testDatabase,
        password: process.env.DB_PASSWORD, port: Number(process.env.DB_PORT) || 5432 });
    await pool.query(await readFile(new URL('../backend/schema.sql', import.meta.url), 'utf8'));
    for (const migration of [
        '001_email_verification_otp.sql', '002_appointment_consent.sql', '003_notification_message_length.sql',
        '004_notification_email_outbox.sql', '005_patient_documents.sql'
    ]) await pool.query(await readFile(new URL(`../backend/migrations/${migration}`, import.meta.url), 'utf8'));
    verifiedId = (await pool.query(`INSERT INTO users (first_name,last_name,email,password_hash,role,student_number,email_verified_at)
        VALUES ('Verified','Student','verified@example.test','unused','student','MAIL-V-001',CURRENT_TIMESTAMP) RETURNING user_id`)).rows[0].user_id;
    unverifiedId = (await pool.query(`INSERT INTO users (first_name,last_name,email,password_hash,role,student_number)
        VALUES ('Unverified','Student','unverified@example.test','unused','student','MAIL-U-001') RETURNING user_id`)).rows[0].user_id;
});

after(async () => {
    await pool?.end();
    await adminPool.query(`DROP DATABASE IF EXISTS "${testDatabase}" WITH (FORCE)`);
    await adminPool.end();
});

test('notifications enqueue email only for verified users when email channel is enabled', async () => {
    const base = { type: 'appointment_completed', title: 'Appointment completed', message: 'Private follow-up details', dedupeKey: 'mail:verified' };
    const emailMessage = 'Sign in to CCAR to review your follow-up instructions.';
    await createNotification(pool, { ...base, emailMessage, userId: verifiedId }, { emailEnabled: true });
    await createNotification(pool, { ...base, userId: unverifiedId, dedupeKey: 'mail:unverified' }, { emailEnabled: true });
    await createNotification(pool, { ...base, userId: verifiedId, dedupeKey: 'mail:disabled' }, { emailEnabled: false });
    const { rows } = await pool.query(`SELECT outbox.recipient_email, outbox.subject, outbox.body
        FROM notification_email_outbox outbox JOIN notifications n ON n.id=outbox.notification_id ORDER BY n.dedupe_key`);
    assert.deepEqual(rows, [{ recipient_email: 'verified@example.test', subject: base.title, body: emailMessage }]);
    const saved = await pool.query('SELECT message FROM notifications WHERE dedupe_key=$1', [base.dedupeKey]);
    assert.equal(saved.rows[0].message, base.message);
});
