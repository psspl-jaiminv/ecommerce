import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync, unwatchFile, watchFile, writeFileSync, type Stats } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ConfigEnv, Plugin, UserConfig, ViteDevServer } from 'vite'
import viteConfig from '../vite.config'
import { describe, expect, it, vi } from 'vitest'
import {
  INSTALL_MARKER,
  hasInstallFinished,
  restartOnInstall,
  watchInstallsAndRestart,
  type FileWatcher,
  type RestartableServer,
} from './restartOnInstall'

type Listener = (curr: Stats, prev: Stats) => void

const stats = (mtimeMs: number): Stats => ({ mtimeMs }) as Stats

function createFakeWatcher() {
  const listeners = new Map<string, Listener>()
  const watcher: FileWatcher = {
    watchFile: vi.fn((path: string, _options: { interval: number }, listener: Listener) => {
      listeners.set(path, listener)
    }),
    unwatchFile: vi.fn((path: string) => {
      listeners.delete(path)
    }),
  }
  const emit = (path: string, curr: number, prev: number) => listeners.get(path)?.(stats(curr), stats(prev))
  return { watcher, listeners, emit }
}

function createFakeServer(options: { withHttpServer?: boolean; restart?: () => Promise<void> } = {}) {
  const httpServer = new EventEmitter()
  const logger = { info: vi.fn(), error: vi.fn() }
  const restart = vi.fn(options.restart ?? (() => Promise.resolve()))
  const server = {
    config: { root: '/app', logger },
    httpServer: options.withHttpServer === false ? null : httpServer,
    restart,
  } as unknown as RestartableServer
  return { server, httpServer, logger, restart }
}

const marker = join('/app', INSTALL_MARKER)

describe('hasInstallFinished', () => {
  it('is true when the marker is created or rewritten', () => {
    expect(hasInstallFinished(stats(200), stats(0))).toBe(true)
    expect(hasInstallFinished(stats(200), stats(100))).toBe(true)
  })

  it('is false when the marker is deleted or unchanged', () => {
    expect(hasInstallFinished(stats(0), stats(100))).toBe(false)
    expect(hasInstallFinished(stats(100), stats(100))).toBe(false)
  })
})

describe('watchInstallsAndRestart', () => {
  it('watches node_modules/.package-lock.json under the server root', () => {
    const { watcher, listeners } = createFakeWatcher()
    watchInstallsAndRestart(createFakeServer().server, watcher)

    expect([...listeners.keys()]).toEqual([marker])
  })

  it('restarts the server when an install finishes (marker recreated after npm ci)', () => {
    const { watcher, emit } = createFakeWatcher()
    const { server, restart, logger } = createFakeServer()
    watchInstallsAndRestart(server, watcher)

    emit(marker, 0, 100) // npm ci removed node_modules: package still missing
    expect(restart).not.toHaveBeenCalled()

    emit(marker, 200, 0) // install finished
    expect(restart).toHaveBeenCalledTimes(1)
    expect(logger.info).toHaveBeenCalledOnce()
  })

  it('logs instead of throwing when the restart fails', async () => {
    const { watcher, emit } = createFakeWatcher()
    const { server, logger } = createFakeServer({ restart: () => Promise.reject(new Error('boom')) })
    watchInstallsAndRestart(server, watcher)

    emit(marker, 200, 100)

    await vi.waitFor(() => expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('boom'), expect.anything()))
  })

  it('stops watching when the server closes, so a restart does not leak watchers', () => {
    const { watcher, listeners } = createFakeWatcher()
    const { server, httpServer } = createFakeServer()
    watchInstallsAndRestart(server, watcher)

    httpServer.emit('close')

    expect(watcher.unwatchFile).toHaveBeenCalledWith(marker, expect.any(Function))
    expect(listeners.size).toBe(0)
  })

  it('does nothing in middleware mode (no HTTP server)', () => {
    const { watcher } = createFakeWatcher()
    watchInstallsAndRestart(createFakeServer({ withHttpServer: false }).server, watcher)

    expect(watcher.watchFile).not.toHaveBeenCalled()
  })
})

describe('restartOnInstall', () => {
  it('only applies to the dev server', () => {
    expect(restartOnInstall(createFakeWatcher().watcher).apply).toBe('serve')
  })
})

describe('restartOnInstall plugin wiring', () => {
  it('registers the marker watcher from configureServer', () => {
    const { watcher, listeners } = createFakeWatcher()
    const plugin = restartOnInstall(watcher)
    const { server } = createFakeServer()

    const hook = plugin.configureServer
    if (typeof hook !== 'function') throw new Error('configureServer must be a function')
    void hook.call({} as never, server as unknown as ViteDevServer)

    expect([...listeners.keys()]).toEqual([marker])
  })

  it('is registered in vite.config.ts for the dev server', () => {
    const env: ConfigEnv = { command: 'serve', mode: 'test', isSsrBuild: false, isPreview: false }
    const resolved = (typeof viteConfig === 'function' ? viteConfig(env) : viteConfig) as UserConfig
    const names = (resolved.plugins ?? []).flat().map((p) => (p as Plugin | null)?.name)

    expect(names).toContain('ecommerce:restart-on-install')
  })
})

describe('watchInstallsAndRestart with the real fs watcher', () => {
  it('restarts when npm recreates node_modules/.package-lock.json', async () => {
    const root = mkdtempSync(join(tmpdir(), 'restart-on-install-'))
    const realWatcher: FileWatcher = {
      // Short poll interval so the test stays fast; behaviour is otherwise identical.
      watchFile: (path, _options, listener) => watchFile(path, { interval: 20 }, listener),
      unwatchFile,
    }
    const { server, httpServer, restart } = createFakeServer()
    ;(server.config as { root: string }).root = root

    try {
      watchInstallsAndRestart(server, realWatcher)
      // Give the first poll a chance to record "missing" before npm writes the marker.
      await new Promise((resolve) => setTimeout(resolve, 60))
      expect(restart).not.toHaveBeenCalled()

      mkdirSync(join(root, 'node_modules'))
      writeFileSync(join(root, INSTALL_MARKER), '{}')

      await vi.waitFor(() => expect(restart).toHaveBeenCalledTimes(1), { timeout: 2000, interval: 20 })
    } finally {
      httpServer.emit('close')
      rmSync(root, { recursive: true, force: true })
    }
  })
})
