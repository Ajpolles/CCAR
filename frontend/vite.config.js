
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const apiProxy = { '/api': 'http://localhost:5000' }

export default defineConfig({
  root: '..',
  plugins: [react()],
  server: { proxy: apiProxy },
  preview: { proxy: apiProxy },
  build: {
    outDir: '../frontend/dist',
    emptyOutDir: true,
    rollupOptions: {
      input: '../index.html',
    },
  },
})
