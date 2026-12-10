// Normalize the configured base: callers pass paths starting with '/api',
// so a VITE_API_URL of 'http://host:5000/api' would otherwise produce
// '/api/api/...' 404s. A relative base ('/api' or '/') is left empty and
// served by the Vite dev/preview proxy.
const rawApiBase = import.meta.env?.VITE_API_URL || 'http://localhost:5000';
const API_BASE = rawApiBase.replace(/\/+$/, '').replace(/\/api$/, '');

export const apiFetch = async (url, options = {}) => {
    const response = await fetch(
        url.startsWith('http') ? url : `${API_BASE}${url}`,
        options
    );

    if (response.status === 401 && new Headers(options.headers).has('authorization')) {
        window.dispatchEvent(new Event('ccars:unauthorized'));
    }

    return response;
};
