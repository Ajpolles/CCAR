// Normalize the configured base: callers pass paths starting with '/api',
// so a VITE_API_URL of 'http://host:5000/api' would otherwise produce
// '/api/api/...' 404s. A relative base ('/api' or '/') is left empty and
// served by the Vite dev/preview proxy.
//
// Production (Vercel) MUST set VITE_API_URL to the deployed Render backend
// origin, e.g. https://ccar-backend.onrender.com. It must never silently
// fall back to a developer's localhost in a production build, so the
// localhost default below applies only to local development (import.meta.env.DEV,
// which is false for `vite build`); production builds without VITE_API_URL use
// same-origin relative requests and log a loud warning instead.
const configuredApiBase = import.meta.env?.VITE_API_URL;

if (!configuredApiBase && !import.meta.env?.DEV) {
    console.error(
        '[CCAR] VITE_API_URL is not set in this production build. '
        + 'Set it in the Vercel project environment variables to the Render backend URL '
        + 'and redeploy; until then API requests will fail against the frontend origin.'
    );
}

const rawApiBase = configuredApiBase || (import.meta.env?.DEV ? 'http://localhost:5000' : '');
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
