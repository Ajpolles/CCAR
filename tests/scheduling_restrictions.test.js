import test from 'node:test';
import assert from 'node:assert/strict';
import { scheduleRestrictionError, validSchedulingRestrictions } from '../backend/schedulingRestrictions.js';

test('scheduling restriction validation keeps empty and legacy settings compatible', () => {
    assert.equal(validSchedulingRestrictions({}), true);
    assert.equal(validSchedulingRestrictions({ legacy_setting: true }), true);
    assert.equal(validSchedulingRestrictions({ allowed_weekdays: [1, 5], max_days_ahead: 30, allowed_staff_ids: [2, 9] }), true);
    assert.equal(validSchedulingRestrictions({ allowed_weekdays: [7] }), false);
    assert.equal(validSchedulingRestrictions({ max_days_ahead: 0 }), false);
    assert.equal(validSchedulingRestrictions({ allowed_staff_ids: ['staff'] }), false);
});

test('appointment type restrictions reject disallowed weekdays, staff, and distant dates', () => {
    const restrictions = { allowed_weekdays: [3, 4], max_days_ahead: 30, allowed_staff_ids: [4] };
    assert.equal(scheduleRestrictionError(restrictions, { date: '2026-12-09', staffId: 4, today: '2026-12-08' }), null);
    assert.match(scheduleRestrictionError(restrictions, { date: '2026-12-11', staffId: 4, today: '2026-12-08' }), /weekday/);
    assert.match(scheduleRestrictionError(restrictions, { date: '2026-12-09', staffId: 5, today: '2026-12-08' }), /staff/);
    assert.match(scheduleRestrictionError(restrictions, { date: '2027-01-20', staffId: 4, today: '2026-12-08' }), /booking window/);
    assert.match(scheduleRestrictionError({ allowed_staff_ids: {} }, { date: '2026-12-09', staffId: 4, today: '2026-12-08' }), /invalid schedule restrictions/);
});
