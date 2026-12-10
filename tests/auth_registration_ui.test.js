import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const registrationPage = await readFile(new URL('../frontend/src/pages/auth/register.jsx', import.meta.url), 'utf8');
const landingPage = await readFile(new URL('../frontend/src/pages/landingpage/LandingPage.jsx', import.meta.url), 'utf8');
const loginPage = await readFile(new URL('../frontend/src/pages/auth/login.jsx', import.meta.url), 'utf8');
const profilePage = await readFile(new URL('../frontend/src/pages/student/Profile.jsx', import.meta.url), 'utf8');
const appRoutes = await readFile(new URL('../frontend/src/App.jsx', import.meta.url), 'utf8');

test('registration signs in with the server response instead of redirecting to email verification', () => {
    const handler = registrationPage.split('const handleSubmit')[1].split('    return (')[0];
    assert.ok(handler.includes('login(data)'), 'registration should establish the registered session');
    assert.equal(handler.includes('/verify-email'), false, 'registration should not require an email verification step');
});

test('landing navigates to the dedicated login and register pages', () => {
    assert.ok(landingPage.includes('to="/login"'), 'landing Sign In links to /login');
    assert.ok(landingPage.includes('to="/register"'), 'landing Register links to /register');
    assert.equal(landingPage.includes('handleLoginSubmit'), false, 'landing no longer duplicates login in a modal');
    assert.equal(landingPage.includes('handleRegisterSubmit'), false, 'landing no longer duplicates registration in a modal');
    assert.ok(loginPage.includes('to="/register"'), 'login links to register');
    assert.ok(registrationPage.includes('to="/login"'), 'register links back to login');
});

test('login, profile edits, and application routes do not expose verification steps', () => {
    assert.ok(loginPage.includes('login(data)'));
    assert.equal(loginPage.includes('verification_required'), false);
    assert.equal(profilePage.includes('verification_required'), false);
    assert.equal(appRoutes.includes('/verify-email'), false);
});
