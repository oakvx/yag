import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const host = 'http://127.0.0.1:8080'
export default defineConfig({
  plugins: [react()],
  // The Host allows files from its own address only, so nothing may be inlined as a data: URL.
  build: { license: { fileName: 'licenses.md' }, assetsInlineLimit: 0 },
  // The manual is read from ../docs.
  server: { host: '0.0.0.0', allowedHosts: true, fs: { allow: ['..'] }, proxy: { '/api': host, '/v1': host, '/health': host } },
})
