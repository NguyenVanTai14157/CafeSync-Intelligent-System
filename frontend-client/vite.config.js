import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// Cấu hình Port 4001 cho trang khách hàng của Yến
export default defineConfig({
  plugins: [react()],
  // Dùng thư mục cache riêng để tránh lỗi quyền EPERM ở node_modules/.vite cũ
  cacheDir: 'node_modules/.vite-client',
  server: {
    port: 4001,
    strictPort: true,
  }
})