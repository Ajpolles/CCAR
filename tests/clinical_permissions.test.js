import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import dotenv from 'dotenv';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import process from 'node:process';
import {
    updateClinicalPermissionsForUsers,
    validateClinicalPermissionBulkRequest
} from '../backend/clinicalPermissions.js';

dotenv.config({ path: new URL('../backend/.env', import.meta.url) });
const { Pool } = pg;
const adminPool = new Pool({
    user: process.env.DB_USER, host: process.env.DB_HOST, database: process.env.DB_NAME,
    password: process.env.DB_PASSWORD, port: Number(process.env.DB_PORT) || 5432,
    connectionTimeoutMillis: 3000
});
const testDatabase = `ccars_test_clinical_permissions_${randomUUID().replaceAll('-', '')}`;
let pool;
let superAdminId;
let staffIds;

before(async () => {
    await adminPool.query(`CREATE DATABASE "${testDatabase}"`);
    pool = new Pool({
        user: process.env.DB_USER, host: process.env.DB_HOST, database: testDatabase,
        password: process.env.DB_PASSWORD, port: Number(process.env.DB_PORT) || 5432
    });
    await pool.query(await readFile(new URL('../backend/schema.sql', import.meta.url), 'utf8'));
    const admin = await pool.query(
        `INSERT INTO users (first_name, last_name, email, password_hash, role, email_verified_at)
         VALUES ('Root', 'Admin', 'root@example.test', 'unused', 'super_admin', CURRENT_TIMESTAMP) RETURNING user_id`
    );
    superAdminId = admin.rows[0].user_id;
    const staff = await pool.query(
        `INSERT INTO users (first_name, last_name, email, password_hash, role, email_verified_at)
         VALUES ('Clinic', 'One', 'one@example.test', 'unused', 'admin', CURRENT_TIMESTAMP),
                ('Clinic', 'Two', 'two@example.test', 'unused', 'admin', CURRENT_TIMESTAMP)
         RETURNING user_id`
    );
    staffIds = staff.rows.map(row => row.user_id);
});

after(async () => {
    await pool?.end();
    await adminPool.query(`DROP DATABASE IF EXISTS "${testDatabase}" WITH (FORCE)`);
    await adminPool.end();
});

test('bulk clinical permission validation requires unique IDs, valid dependencies, and a reason', () => {
    assert.deepEqual(validateClinicalPermissionBulkRequest({
        user_ids: [1, 2], can_view_records: true, can_document: true,
        can_finalize: false, reason: 'Authorized clinical staff'
    }), {
        userIds: [1, 2],
        permissions: { can_view_records: true, can_document: true, can_finalize: false },
        reason: 'Authorized clinical staff'
    });
    assert.throws(() => validateClinicalPermissionBulkRequest({
        user_ids: [1, 1], can_view_records: true, can_document: false,
        can_finalize: false, reason: 'Duplicate account'
    }), { code: 'INVALID_CLINICAL_PERMISSION_BULK_REQUEST' });
    assert.throws(() => validateClinicalPermissionBulkRequest({
        user_ids: [1], can_view_records: false, can_document: true,
        can_finalize: false, reason: 'Missing view access'
    }), { code: 'INVALID_CLINICAL_PERMISSION_BULK_REQUEST' });
    assert.throws(() => validateClinicalPermissionBulkRequest({
        user_ids: [2147483648], can_view_records: false, can_document: false,
        can_finalize: false, reason: 'Invalid account ID'
    }), { code: 'INVALID_CLINICAL_PERMISSION_BULK_REQUEST' });
});

test('bulk update saves every selected account and creates per-account history and activity records', async () => {
    const request = validateClinicalPermissionBulkRequest({
        user_ids: staffIds, can_view_records: true, can_document: true,
        can_finalize: false, reason: 'Approved for consultation work'
    });
    const result = await updateClinicalPermissionsForUsers(pool, { ...request, changedBy: superAdminId });

    assert.equal(result.updated, staffIds.length);
    const permissions = await pool.query(
        `SELECT user_id, can_view_records, can_document, can_finalize
         FROM staff_clinical_permissions WHERE user_id=ANY($1::int[]) ORDER BY user_id`, [staffIds]
    );
    assert.equal(permissions.rows.length, staffIds.length);
    assert.ok(permissions.rows.every(row => row.can_view_records && row.can_document && !row.can_finalize));
    const history = await pool.query(
        `SELECT user_id, reason FROM staff_clinical_permission_history WHERE user_id=ANY($1::int[])`, [staffIds]
    );
    assert.equal(history.rows.length, staffIds.length);
    assert.ok(history.rows.every(row => row.reason === 'Approved for consultation work'));
    const activity = await pool.query(
        `SELECT details FROM activity_logs WHERE actor_id=$1 AND action='clinical_permissions_updated'`, [superAdminId]
    );
    assert.equal(activity.rows.length, staffIds.length);
});

test('bulk update rolls back all accounts when one selected account is inactive or missing', async () => {
    const missingId = Math.max(...staffIds) + 10000;
    await assert.rejects(
        updateClinicalPermissionsForUsers(pool, {
            userIds: [staffIds[0], missingId],
            permissions: { can_view_records: false, can_document: false, can_finalize: false },
            reason: 'Remove access', changedBy: superAdminId
        }),
        { code: 'CLINICAL_PERMISSION_TARGET_NOT_FOUND' }
    );
    const existing = await pool.query(
        'SELECT can_view_records, can_document FROM staff_clinical_permissions WHERE user_id=$1', [staffIds[0]]
    );
    assert.equal(existing.rows[0].can_view_records, true);
    assert.equal(existing.rows[0].can_document, true);
});
