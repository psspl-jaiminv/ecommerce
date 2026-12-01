import { describe, expect, it } from 'vitest'
import { configHelpHint } from './configHelp.js'

describe('configHelpHint', () => {
  it('points at .env.example and the Preview locally steps', () => {
    const hint = configHelpHint()

    expect(hint).toContain('.env.example')
    expect(hint).toContain('Preview locally')
  })

  it('explains how to generate JWT_SECRET', () => {
    expect(configHelpHint()).toContain('openssl rand -base64 48')
  })

  it('explains how to start and migrate the database for DATABASE_URL', () => {
    const hint = configHelpHint()

    expect(hint).toContain('npm run db:up')
    expect(hint).toContain('npm run db:migrate')
  })

  it('puts each step on its own line', () => {
    expect(configHelpHint().split('\n').length).toBeGreaterThan(1)
  })
})
