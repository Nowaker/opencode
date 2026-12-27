import { execFileSync, spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { relative, resolve } from 'node:path'

const files = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean)
const manifests = new Set(files.filter(file => file.endsWith('/package.json')).map(file => file.slice(0, -13)))
const testFile = /[._](?:test|spec)\.[cm]?[jt]sx?$|[._]test\.sh$/
const groups = new Map()
for (const file of files.filter(file => testFile.test(file))) {
  // build.test.sh sources this file; it has no standalone entry point.
  if (file === '.vibeterm/build-native-install.test.sh') continue
  const cwd = [...manifests].filter(dir => file.startsWith(`${dir}/`)).sort((a, b) => b.length - a.length)[0] ?? '.'
  const browser = file.startsWith('packages/app/e2e/') && !file.includes('/unit/') && file.endsWith('.spec.ts')
  const group = browser ? file.includes('/timeline-stability/') ? 'browser-stability' : file.includes('/performance/') ? 'browser-performance' : 'browser-e2e' : cwd
  if (!groups.has(group)) groups.set(group, [])
  groups.get(group).push({ file, cwd, browser, group })
}

const shards = new Map()
for (const [group, entries] of groups) {
  const width = group === 'packages/opencode' ? 16 : group === 'packages/tui' || group === 'packages/core' || group === 'packages/app' ? 24 : group.startsWith('browser-') ? 3 : 30
  const count = Math.ceil(entries.length / width)
  for (let i = 0; i < count; i++) shards.set(`${group === '.' ? 'root' : group.replaceAll('/', '-')}-${i + 1}`, entries.filter((_, index) => index % count === i))
}
for (const [name, cwd, args] of [
  ['typecheck', '.', ['run', 'typecheck']],
  ['httpapi', 'packages/opencode', ['run', 'test:httpapi']],
  ['generated-client', 'packages/client', ['run', 'check:generated']],
]) shards.set(name, [{ file: `gate:${name}`, cwd, args }])

function attempt(entry) {
  const { cwd, file } = entry
  const path = `./${relative(cwd, file)}`
  let command = 'bun'
  let args = entry.args
  const report = resolve('.fork-ci-playwright.json')
  if (entry.browser) {
    const config = entry.group === 'browser-stability' ? 'e2e/performance/timeline-stability/playwright.config.ts' : entry.group === 'browser-performance' ? 'e2e/performance/playwright.config.ts' : 'playwright.config.ts'
    const pattern = path.slice(2).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$'
    args = ['x', 'playwright', 'test', '--config', config, '--retries=0', '--reporter=json', pattern]
  } else if (file.endsWith('.sh')) {
    command = 'bash'
    args = [path]
  } else if (!args) {
    const scripts = cwd === '.' ? {} : JSON.parse(readFileSync(`${cwd}/package.json`, 'utf8')).scripts ?? {}
    const script = cwd === 'packages/app' ? file.includes('/test-browser/') ? scripts['test:browser'] : file.includes('/src/') ? scripts['test:unit'] : undefined : scripts.test
    const flags = [...(script ?? '').matchAll(/--(?:conditions=\S+|only-failures|timeout \d+|preload \S+)/g)].flatMap(match => match[0].split(' '))
    args = script?.includes('script/test.ts') ? ['run', 'test', path] : ['test', ...flags, path]
  }
  rmSync(report, { force: true })
  const env = { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0', PLAYWRIGHT_JSON_OUTPUT_FILE: report }
  if (!entry.browser) env.GITHUB_ACTIONS = 'false'
  const seconds = entry.args ? 900 : entry.browser ? 300 : 150
  const run = spawnSync('timeout', ['--kill-after=10s', `${seconds}s`, command, ...args], { cwd, env, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
  const output = `${run.stdout ?? ''}\n${run.stderr ?? ''}`
  let counts = { passed: 0, failed: 0, skipped: 0 }
  const gate = entry.args || file.endsWith('.sh')
  let ran = !!gate && run.status !== null && ![124, 126, 127, 137].includes(run.status)
  if (entry.browser && existsSync(report)) {
    const data = JSON.parse(readFileSync(report, 'utf8'))
    const { expected, unexpected, skipped } = data.stats
    counts = { passed: expected, failed: unexpected, skipped }
    ran = data.suites.length > 0 && expected + unexpected + skipped > 0
  } else if (!gate) {
    const number = label => Number(new RegExp(`^\\s*(\\d+) ${label}\\b`, 'm').exec(output)?.[1] ?? 0)
    counts = { passed: number('pass'), failed: number('fail'), skipped: number('skip') + number('todo') }
    ran = /Ran \d+ tests? across 1 file\b/.test(output) && Object.values(counts).some(Boolean)
  }
  if (file.endsWith('.sh') && ran) counts = { passed: Number(run.status === 0), failed: Number(run.status !== 0), skipped: 0 }
  const ok = run.status === 0 && ran && counts.failed === 0
  console.log(`${file}: ${ok ? 'PASS' : 'RED'} exit=${run.status} ran=${ran} ${JSON.stringify(counts)}`)
  if (!ok) {
    console.log(output)
    if (entry.browser && existsSync(report)) console.log(readFileSync(report, 'utf8'))
    if (run.error) console.error(run.error)
  }
  rmSync(report, { force: true })
  return { ok, ran, ...counts }
}

function summarize() {
  const totals = new Map()
  let bad = false
  for (const [id, planned] of shards) {
    const path = `results/result-${id}/.fork-ci-result.json`
    const rows = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : []
    const byFile = new Map(rows.map(row => [row.file, row]))
    if (rows.length !== byFile.size || rows.some(row => !planned.some(entry => entry.file === row.file))) bad = true
    for (const entry of planned) {
      const key = entry.args ? entry.file : entry.cwd
      if (!totals.has(key)) totals.set(key, { found: 0, ran: 0, passed: 0, failed: 0, skipped: 0, once: [], twice: [], missing: [] })
      const total = totals.get(key)
      const row = byFile.get(entry.file)
      total.found++
      if (!row?.first.ran && !row?.retry?.ran) total.missing.push(entry.file)
      else total.ran++
      if (!row) continue
      for (const field of ['passed', 'failed', 'skipped']) total[field] += row.first[field]
      if (!row.first.ok) (row.retry?.ok ? total.once : total.twice).push(entry.file)
    }
  }
  console.log('Test case counts are from the first attempt; skipped includes explicit Bun todo cases.')
  for (const [name, total] of totals) {
    console.log(`${name}: files ${total.ran}/${total.found}, passed ${total.passed}, failed ${total.failed}, skipped ${total.skipped}, red once ${total.once.length}, red twice ${total.twice.length}`)
    for (const [label, list] of [['RED ONCE', total.once], ['RED TWICE', total.twice], ['NOT RUN', total.missing]]) {
      for (const file of list.sort()) console.log(`${label} ${file}`)
    }
    if (total.twice.length || total.missing.length) bad = true
  }
  process.exitCode = Number(bad)
}

switch (process.argv[2]) {
  case 'plan': {
    const include = [...shards].map(([id, entries]) => ({ id, browser: entries.some(entry => entry.browser) }))
    appendFileSync(process.env.GITHUB_OUTPUT, `matrix=${JSON.stringify({ include })}\n`)
    console.log(`Discovered ${[...groups.values()].flat().length} test files, ${include.length} jobs including gates`)
    break
  }
  case 'run': {
    const planned = shards.get(process.argv[3])
    if (!planned) throw new Error(`Unknown shard: ${process.argv[3]}`)
    const rows = []
    for (const entry of planned) {
      const first = attempt(entry)
      const retry = first.ok || entry.args ? null : attempt(entry)
      rows.push({ file: entry.file, first, retry })
      writeFileSync('.fork-ci-result.json', JSON.stringify(rows))
    }
    process.exitCode = Number(rows.some(row => !row.first.ok && !row.retry?.ok))
    break
  }
  case 'summary': summarize(); break
  default: throw new Error('Expected plan, run or summary')
}
