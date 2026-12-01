// Guards the ECO-4 contract that `.env.example` stays in sync with the README
// "Configuration" table, which is the source of truth for variables and defaults.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const readRepoFile = (name: string): string => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8')

/** Variables in `.env.example`, including commented-out overrides such as `# WEB_PORT=5173`. */
function parseEnvExample(source: string): Map<string, string> {
  const vars = new Map<string, string>()
  for (const line of source.split('\n')) {
    const match = /^#?\s*([A-Z][A-Z0-9_]*)=(.*)$/.exec(line.trim())
    if (match) vars.set(match[1], match[2].trim())
  }
  return vars
}

/** `Variable -> Default` from the README "### Configuration" table (backticks stripped). */
function parseConfigurationTable(readme: string): Map<string, string> {
  const section = readme.split('### Configuration')[1]?.split('\n### ')[0] ?? ''
  const defaults = new Map<string, string>()
  for (const line of section.split('\n')) {
    const cells = line.split('|').map((cell) => cell.trim())
    const name = /^`([A-Z][A-Z0-9_]*)`$/.exec(cells[1] ?? '')?.[1]
    if (name) defaults.set(name, (cells[3] ?? '').replaceAll('`', ''))
  }
  return defaults
}

describe('.env.example', () => {
  const env = parseEnvExample(readRepoFile('.env.example'))
  const table = parseConfigurationTable(readRepoFile('README.md'))

  it('parses both sources', () => {
    expect(env.size).toBeGreaterThan(10)
    expect(table.size).toBeGreaterThan(10)
  })

  it('drops SESSION_TTL_DAYS and lists the ECO-2 / ECO-4 variables', () => {
    expect(env.has('SESSION_TTL_DAYS')).toBe(false)
    expect(env.get('REFRESH_RATE_LIMIT_MAX')).toBe('60')
    expect(env.get('JWT_AUDIENCE')).toBe('ecommerce-web')
    expect(env.get('WEB_PORT')).toBe('5173')
  })

  it('keeps JWT_SECRET empty on purpose', () => {
    expect(env.get('JWT_SECRET')).toBe('')
  })

  it('lists only variables documented in the README Configuration table', () => {
    const undocumented = [...env.keys()].filter((name) => !table.has(name))
    expect(undocumented).toEqual([])
  })

  it('uses the README default for every variable that has one', () => {
    const mismatches = [...env]
      .filter(([name]) => (table.get(name) ?? '') !== '')
      .filter(([name, value]) => value !== table.get(name))
      .map(([name, value]) => `${name}: .env.example "${value}" vs README "${table.get(name)}"`)
    expect(mismatches).toEqual([])
  })
})
