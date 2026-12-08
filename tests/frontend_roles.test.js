import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('frontend authentication accepts Staff and sends them to the existing clinic workspace', async () => {
    const source = await readFile(new URL('../src/context/AuthContext.jsx', import.meta.url), 'utf8');
    assert.match(source, /\['student',\s*'staff',\s*'super_admin'\]/);
    assert.match(source, /account\.role === 'staff'\) navigate\('\/admin\/dashboard'\)/);
});

test('staff routes use the Staff role and Super Admin receives only system settings routes', async () => {
    const source = await readFile(new URL('../src/App.jsx', import.meta.url), 'utf8');
    assert.match(source, /allowedRoles=\{\['staff'\]\}/);
    assert.match(source, /path="\/super-admin\/clinic-settings"/);
    assert.match(source, /path="\/super-admin\/appointment-types"/);
    assert.doesNotMatch(source, /allowedRoles=\{\['admin'\]\}/);
});

test('Staff appointment reports use the Staff-only appointment-type endpoint', async () => {
    const source = await readFile(new URL('../src/pages/admin/AppointmentReports.jsx', import.meta.url), 'utf8');
    assert.match(source, /apiFetch\('\/api\/admin\/appointment-types'/);
    assert.doesNotMatch(source, /apiFetch\('\/api\/appointment-types'/);
});

test('Staff can confirm a pending appointment after opening its details', async () => {
    const source = await readFile(new URL('../src/pages/admin/ManageAppointments.jsx', import.meta.url), 'utf8');
    assert.match(source, /String\(viewAppt\.status \|\| ''\)\.toLowerCase\(\) === 'pending'/);
    assert.match(source, /updateStatus\(viewAppt\.id, 'confirmed'\)/);
    assert.match(source, /'Confirming\.\.\.' : 'Confirm appointment'/);
});
