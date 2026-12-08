export const validSchedulingRestrictions = restrictions => {
    if (!restrictions || typeof restrictions !== 'object' || Array.isArray(restrictions)) return false;
    const { allowed_weekdays: weekdays, max_days_ahead: maxDaysAhead, allowed_staff_ids: staffIds } = restrictions;
    return (weekdays === undefined || (Array.isArray(weekdays) && weekdays.length > 0 && weekdays.length <= 7
        && weekdays.every(day => Number.isInteger(day) && day >= 0 && day <= 6) && new Set(weekdays).size === weekdays.length))
        && (maxDaysAhead === undefined || (Number.isInteger(maxDaysAhead) && maxDaysAhead >= 1 && maxDaysAhead <= 365))
        && (staffIds === undefined || (Array.isArray(staffIds) && staffIds.length > 0 && staffIds.length <= 500
            && staffIds.every(id => Number.isInteger(id) && id > 0) && new Set(staffIds).size === staffIds.length));
};

export const scheduleRestrictionError = (restrictions = {}, { date, staffId, today = new Date().toISOString().slice(0, 10) }) => {
    if (!validSchedulingRestrictions(restrictions)) return 'This appointment type has invalid schedule restrictions; contact the clinic';
    if (restrictions.allowed_weekdays) {
        const weekday = new Date(`${date}T00:00:00.000Z`).getUTCDay();
        if (!restrictions.allowed_weekdays.includes(weekday)) return 'This appointment type is not bookable on the selected weekday';
    }
    if (restrictions.allowed_staff_ids && !restrictions.allowed_staff_ids.includes(Number(staffId))) {
        return 'This appointment type is restricted to other clinic staff';
    }
    if (restrictions.max_days_ahead !== undefined) {
        const dateValue = Date.parse(`${date}T00:00:00.000Z`);
        const todayValue = Date.parse(`${today}T00:00:00.000Z`);
        if (!Number.isFinite(dateValue) || !Number.isFinite(todayValue)) return 'Choose a valid appointment date';
        const daysAhead = Math.floor((dateValue - todayValue) / 86_400_000);
        if (daysAhead < 0 || daysAhead > restrictions.max_days_ahead) return 'The selected date is outside this appointment type booking window';
    }
    return null;
};
