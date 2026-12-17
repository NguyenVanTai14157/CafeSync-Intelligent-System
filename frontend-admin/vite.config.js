import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  server: {
    port: 4100, // Admin chạy cổng 4100 (3000 dành cho dự án khác)
    strictPort: true,
  }
})