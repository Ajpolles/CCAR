export const getMonday = (date) => {
    const day = new Date(date);
    day.setHours(0, 0, 0, 0);
    const offset = (day.getDay() + 6) % 7; // Monday = 0
    day.setDate(day.getDate() - offset);
    return day;
};

export const addDays = (date, days) => {
    const next = new Date(date);
    next.setDate(next.getDate() + days);
    return next;
};

export const toDateKey = (date) => {
    const copy = new Date(date);
    const month = String(copy.getMonth() + 1).padStart(2, '0');
    const day = String(copy.getDate()).padStart(2, '0');
    return `${copy.getFullYear()}-${month}-${day}`;
};

export const formatHourLabel = (hour) => {
    const suffix = hour >= 12 ? 'pm' : 'am';
    const display = hour % 12 === 0 ? 12 : hour % 12;
    return `${display} ${suffix}`;
};

export const formatRangeLabel = (weekStart) => {
    const end = addDays(weekStart, 6);
    const monthYear = end.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
    return `${weekStart.toLocaleDateString('en-US', { weekday: 'short' })} ${weekStart.getDate()} - ${end.toLocaleDateString('en-US', { weekday: 'short' })} ${end.getDate()} ${monthYear}`;
};
