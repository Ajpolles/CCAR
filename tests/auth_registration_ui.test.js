import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const registrationPage = await readFile(new URL('../src/pages/auth/register.jsx', import.meta.url), 'utf8');
const landingPage = await readFile(new URL('../src/pages/landingpage/LandingPage.jsx', import.meta.url), 'utf8');
const loginPage = await readFile(new URL('../src/pages/auth/login.jsx', import.meta.url), 'utf8');
const profilePage = await readFile(new URL('../src/pages/student/Profile.jsx', import.meta.url), 'utf8');
const appRoutes = await readFile(new URL('../src/App.jsx', import.meta.url), 'utf8');

test('both registration forms sign in with the server response instead of redirecting to email verification', () => {
    const handlers = [
        ['registration page', registrationPage.split('const handleSubmit')[1].split('    return (')[0]],
        ['landing page', landingPage.split('const handleRegisterSubmit')[1].split('// ------------------- HELPER LOGIC')[0]]
    ];
    for (const [name, handler] of handlers) {
        assert.ok(handler.includes('login(data)'), `${name} should establish the registered session`);
        assert.equal(handler.includes('/verify-email'), false, `${name} should not require an email verification step`);
    }
});

test('login, profile edits, and application routes do not expose verification steps', () => {
    assert.ok(loginPage.includes('login(data)'));
    assert.equal(loginPage.includes('verification_required'), false);
    assert.equal(profilePage.includes('verification_required'), false);
    assert.equal(appRoutes.includes('/verify-email'), false);
});
