// Shared 12-hour clock formatting for display only. Stored/API values stay
// 24-hour ("HH:MM[:SS]"); never feed these formatted strings back into
// form values, URLs, or comparisons.

export const formatTime12 = (value) => {
    const match = String(value || '').slice(0, 5).match(/^(\d{1,2}):(\d{2})$/);
    if (!match) return String(value || '').slice(0, 5);
    const hours24 = Number(match[1]);
    const suffix = hours24 >= 12 ? 'PM' : 'AM';
    return `${hours24 % 12 || 12}:${match[2]} ${suffix}`;
};

export const formatMinutes12 = (minutes) => {
    const total = Number(minutes) || 0;
    return formatTime12(`${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`);
};
