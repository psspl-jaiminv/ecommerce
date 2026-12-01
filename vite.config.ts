import { defineConfig, loadEnv, type ProxyOptions } from 'vite'
import react from '@vitejs/plugin-react'
import { restartOnInstall } from './config/restartOnInstall'
import { parseWebPort } from './config/webPort'

// Forward API calls to the Express server (`npm run dev:server`), so the `rt`
// refresh cookie stays same-origin with the web app.
const apiProxy: Record<string, string | ProxyOptions> = {
  '/api': 'http://localhost:3001',
}

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  // The '' prefix loads every variable (not only VITE_*) from .env files and
  // the shell; shell values win. WEB_PORT is never exposed to client code.
  const port = parseWebPort(loadEnv(mode, process.cwd(), '').WEB_PORT)

  // strictPort: exit if the port is taken instead of moving to the next one,
  // because the API's APP_ORIGIN must name this exact port (CSRF check).
  const server = { port, strictPort: true, proxy: apiProxy }

  return {
    // restartOnInstall: a dev server that saw a package missing mid-install
    // keeps failing to resolve it until restarted (ECO-5).
    plugins: [react(), restartOnInstall()],
    server,
    preview: server,
  }
})
