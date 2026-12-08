import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import jwt from 'jsonwebtoken';
import { createAuthenticateToken } from '../backend/auth.js';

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

test('active accounts can access protected routes without an email verification field', async () => {
    const { server, url } = await startServer({
        user_id: 12, role: 'student', is_active: true,
        first_name: 'Test', last_name: 'User', email: 'student@example.test'
    });
    try {
        const response = await fetch(url, { headers: { authorization: `Bearer ${token}` } });
        assert.equal(response.status, 200);
    } finally {
        await new Promise(resolve => server.close(resolve));
    }
});

test('inactive accounts remain blocked independently of email verification', async () => {
    const { server, url } = await startServer({
        user_id: 12, role: 'student', is_active: false,
        first_name: 'Test', last_name: 'User', email: 'student@example.test'
    });
    try {
        const response = await fetch(url, { headers: { authorization: `Bearer ${token}` } });
        assert.equal(response.status, 401);
        assert.match((await response.json()).error, /inactive/i);
    } finally {
        await new Promise(resolve => server.close(resolve));
    }
});
