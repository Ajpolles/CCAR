// Display label for appointment statuses. Stored/API values stay snake_case
// (e.g. 'no_show'); only the rendered text changes.
const STATUS_LABELS = {
    no_show: 'Did Not Show'
};

export const formatStatusLabel = (status) => {
    const value = String(status || '');
    return STATUS_LABELS[value.toLowerCase()] || value.replace(/_/g, ' ');
};
