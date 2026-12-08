import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import jwt from 'jsonwebtoken';
import { readFile } from 'node:fs/promises';
import { authorizeRole, createAuthenticateToken } from '../backend/auth.js';

const secret = 'middleware-test-secret-with-at-least-32-bytes';

const startServer = async account => {
    const app = express();
    const pool = { query: async () => ({ rows: [account] }) };
    app.get('/protected', createAuthenticateToken(pool, secret), (_req, res) => res.json({ ok: true }));
    const server = await new Promise(resolve => {
        const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
    });
    return { server, url: `http://127.0.0.1:${server.address().port}/protected` };
};

const token = jwt.sign({ user_id: 12, role: 'student' }, secret);

test('verified active accounts can access protected routes', async () => {
    const { server, url } = await startServer({
        user_id: 12, role: 'student', is_active: true, email_verified_at: new Date(),
        first_name: 'Test', last_name: 'User', email: 'student@example.test'
    });
    try {
        const response = await fetch(url, { headers: { authorization: `Bearer ${token}` } });
        assert.equal(response.status, 200);
    } finally {
        await new Promise(resolve => server.close(resolve));
    }
});

test('unverified accounts cannot access protected routes even with an existing token', async () => {
    const { server, url } = await startServer({
        user_id: 12, role: 'student', is_active: true, email_verified_at: null,
        first_name: 'Test', last_name: 'User', email: 'student@example.test'
    });
    try {
        const response = await fetch(url, { headers: { authorization: `Bearer ${token}` } });
        assert.equal(response.status, 403);
        assert.match((await response.json()).error, /verification/i);
    } finally {
        await new Promise(resolve => server.close(resolve));
    }
});

test('only the Staff account role passes a clinic staff route guard', async () => {
    for (const role of ['staff', 'admin', 'doctor', 'super_admin']) {
        const app = express();
        const pool = { query: async () => ({ rows: [{
            user_id: 12, role, is_active: true, email_verified_at: new Date(),
            first_name: 'Clinic', last_name: 'Account', email: 'clinic@example.test'
        }] }) };
        app.get('/staff', createAuthenticateToken(pool, secret), authorizeRole(['staff']), (_req, res) => res.json({ ok: true }));
        const server = await new Promise(resolve => {
            const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
        });
        try {
            const accessToken = jwt.sign({ user_id: 12, role }, secret);
            const response = await fetch(`http://127.0.0.1:${server.address().port}/staff`, {
                headers: { authorization: `Bearer ${accessToken}` }
            });
            assert.equal(response.status, role === 'staff' ? 200 : 403, `unexpected access for ${role}`);
        } finally {
            await new Promise(resolve => server.close(resolve));
        }
    }
});

test('server clinic route declarations no longer authorize the obsolete admin role', async () => {
    const serverSource = await readFile(new URL('../backend/server.js', import.meta.url), 'utf8');
    assert.doesNotMatch(serverSource, /authorizeRole\(\s*\[\s*['"]admin['"]/);
});

test('clinical routes are Staff-only and Super Admin settings are limited to configuration APIs', async () => {
    const serverSource = await readFile(new URL('../backend/server.js', import.meta.url), 'utf8');
    for (const route of [
        "app.get('/api/admin/appointments', authenticateToken, authorizeRole(['staff'])",
        "app.get('/api/admin/reports/appointments', authenticateToken, authorizeRole(['staff'])",
        "app.get('/api/admin/patient-records/:studentId/documents', authenticateToken, authorizeRole(['staff'])",
        "app.get('/api/admin/follow-ups', authenticateToken, authorizeRole(['staff'])"
    ]) assert.ok(serverSource.includes(route), `expected Staff-only route declaration: ${route}`);
    assert.doesNotMatch(serverSource, /app\.(?:get|post|put|patch|delete)\('\/api\/super-admin\/(?:appointments|records|patient-records|follow-ups|reports)/);
});
