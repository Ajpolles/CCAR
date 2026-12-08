import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { ACCOUNT_ROLES, isAccountRole, normalizeLegacyRole, validateAccountRoleChange } from '../backend/accountRoles.js';

test('account role model contains only the three supported roles', () => {
    assert.deepEqual(ACCOUNT_ROLES, ['student', 'staff', 'super_admin']);
    for (const role of ACCOUNT_ROLES) assert.equal(isAccountRole(role), true);
    for (const role of ['admin', 'doctor', 'owner', null]) assert.equal(isAccountRole(role), false);
});

test('legacy clinic roles normalize to Staff without changing supported roles', () => {
    assert.equal(normalizeLegacyRole('admin'), 'staff');
    assert.equal(normalizeLegacyRole('doctor'), 'staff');
    assert.equal(normalizeLegacyRole('student'), 'student');
    assert.equal(normalizeLegacyRole('super_admin'), 'super_admin');
});

test('role changes enforce account safety rules', () => {
    const validate = overrides => validateAccountRoleChange({
        accountId: 20, actorId: 10, currentRole: 'staff', isActive: true,
        requestedRole: 'student', studentNumber: 'STU-20', ...overrides
    });
    assert.equal(validate({ requestedRole: 'admin' }).status, 400);
    assert.equal(validate({ accountId: 10 }).status, 400, 'a Super Admin cannot change their own role');
    assert.equal(validate({ hasActiveClinicWork: true }).status, 409, 'active schedules and appointments must be resolved');
    assert.equal(validate({ studentNumber: null }).status, 400, 'Student accounts need a student number');
    assert.equal(validate({ hasActiveClinicWork: false }), null);
    assert.equal(validate({ currentRole: 'super_admin', activeSuperAdminCount: 1 }).status, 409);
    assert.equal(validate({ currentRole: 'super_admin', activeSuperAdminCount: 2 }), null);
});

test('Super Admin account endpoints create Staff accounts and guard role updates', async () => {
    const source = await readFile(new URL('../backend/server.js', import.meta.url), 'utf8');
    assert.match(source, /app\.get\('\/api\/super-admin\/staff'.*sendManagedAccountList\('staff'\)/);
    assert.match(source, /\['\/api\/super-admin\/staff', '\/api\/super-admin\/admins'\]/);
    assert.match(source, /VALUES \(\$1, \$2, \$3, \$4, 'staff'/);
    assert.match(source, /app\.patch\('\/api\/super-admin\/users\/:id\/role', authenticateToken, authorizeRole\(\['super_admin'\]\)/);
    assert.match(source, /validateAccountRoleChange\(/);
    assert.match(source, /has_active_clinic_work/);
    assert.match(source, /account_role_updated/);
});
