// Vite dev-server plugin: restart the server when an `npm install`/`npm ci`
// finishes (used by vite.config.ts).
//
// If a package is missing while the dev server runs (for example `npm ci`
// wiped node_modules and is still reinstalling), Vite answers with
// `Failed to resolve import "<pkg>"` and keeps failing after the install
// completes, until the server is restarted. npm writes
// node_modules/.package-lock.json as the last step of every install, so a
// change to that file is the signal to restart.

import { unwatchFile, watchFile, type Stats } from 'node:fs'
import { join } from 'node:path'
import type { Plugin, ViteDevServer } from 'vite'

/** Written by npm at the end of every successful install. */
export const INSTALL_MARKER = join('node_modules', '.package-lock.json')

const POLL_INTERVAL_MS = 1000

type StatsListener = (curr: Stats, prev: Stats) => void

/** The subset of node:fs used here, injectable for tests. */
export interface FileWatcher {
  watchFile: (path: string, options: { interval: number }, listener: StatsListener) => void
  unwatchFile: (path: string, listener: StatsListener) => void
}

const nodeFileWatcher: FileWatcher = { watchFile, unwatchFile }

/**
 * True when the marker exists and was (re)written. A missing file reports
 * mtimeMs 0, so a deletion (npm ci starting) does not count.
 */
export function hasInstallFinished(curr: Pick<Stats, 'mtimeMs'>, prev: Pick<Stats, 'mtimeMs'>): boolean {
  return curr.mtimeMs > 0 && curr.mtimeMs !== prev.mtimeMs
}

export type RestartableServer = Pick<ViteDevServer, 'config' | 'httpServer' | 'restart'>

/** Restarts `server` whenever an npm install finishes in its root. */
export function watchInstallsAndRestart(server: RestartableServer, fileWatcher: FileWatcher): void {
  // Middleware mode has no HTTP server to tie the watcher's lifetime to; the
  // host process owns restarts there.
  const httpServer = server.httpServer
  if (httpServer === null) return

  const { logger, root } = server.config
  const marker = join(root, INSTALL_MARKER)
  const listener: StatsListener = (curr, prev) => {
    if (!hasInstallFinished(curr, prev)) return
    logger.info('Dependencies changed (npm install finished); restarting the dev server.', {
      timestamp: true,
    })
    server.restart().catch((error: unknown) => {
      logger.error(`Dev server restart failed: ${String(error)}`, { timestamp: true })
    })
  }

  // watchFile polls stat(), so it survives node_modules being deleted and
  // recreated, which an fs.watch handle would not.
  fileWatcher.watchFile(marker, { interval: POLL_INTERVAL_MS }, listener)
  // A restart closes this server; the new one registers its own watcher.
  httpServer.once('close', () => fileWatcher.unwatchFile(marker, listener))
}

export function restartOnInstall(fileWatcher: FileWatcher = nodeFileWatcher): Plugin {
  return {
    name: 'ecommerce:restart-on-install',
    apply: 'serve',
    configureServer(server) {
      watchInstallsAndRestart(server, fileWatcher)
    },
  }
}
