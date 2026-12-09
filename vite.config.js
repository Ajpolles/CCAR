import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// Proxy API calls to the backend (default port 5000) so a relative
// VITE_API_URL such as '/api' works in dev and preview instead of 404ing
// on the Vite server itself. Absolute VITE_API_URL values bypass the proxy.
const apiProxy = { '/api': 'http://localhost:5000' }

export default defineConfig({
  plugins: [react()],
  server: { proxy: apiProxy },
  preview: { proxy: apiProxy },
})
