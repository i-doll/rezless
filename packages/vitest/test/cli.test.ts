import { describe, it, expect, vi, afterEach } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import * as os from 'node:os'
import { parse } from '@rezless/parser'
import { Script } from '@rezless/vm'

function tmpdir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

const dir = tmpdir('rezless-cli-')
const lslFile = path.join(dir, 'a.lsl')
const sluaFile = path.join(dir, 'b.luau')
const LSL = 'default { state_entry() { llSay(0, "hi"); } }'
const SLUA = 'll.Say(0, "hi")'
fs.writeFileSync(lslFile, LSL)
fs.writeFileSync(sluaFile, SLUA)

function lslReport() {
  const s = new Script(parse(LSL, lslFile).script, { filename: lslFile, source: LSL, coverage: true })
  s.start()
  return s.coverage!
}

function sluaReport() {
  const s = Script.fromSlua(SLUA, { filename: sluaFile, source: SLUA, coverage: true })
  s.start()
  return s.coverage!
}

/** Run the rezless-coverage CLI in this process, as `node cli.js ...args` would. */
async function runCli(args: string[], out?: string[]): Promise<string> {
  const argv = process.argv
  const write = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    out?.push(String(chunk))
    return true
  })
  try {
    process.argv = ['node', 'rezless-coverage', ...args]
    vi.resetModules()
    await import('../src/cli.js')
    return write.mock.calls.map((c) => String(c[0])).join('')
  } finally {
    process.argv = argv
    write.mockRestore()
  }
}

describe('rezless-coverage CLI', () => {
  afterEach(() => vi.restoreAllMocks())

  it('points at the setup file when a run left no dumps', async () => {
    const errors = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    vi.spyOn(process, 'exit').mockImplementation((code) => {
      throw new Error(`exit ${code}`)
    })
    await expect(runCli(['--dump-dir', tmpdir('rezless-cli-empty-')])).rejects.toThrow('exit 1')
    const message = errors.mock.calls.map((c) => String(c[0])).join('')
    expect(message).toContain('LSL_COVERAGE=1')
    expect(message).toContain("needs '@rezless/vitest/coverage-setup' in your Vitest setupFiles")
  })

  it('writes LSL and SLua scripts to separate directories', async () => {
    const dumps = tmpdir('rezless-cli-dumps-')
    const lsl = path.join(dir, 'out-lsl')
    const slua = path.join(dir, 'out-slua')
    fs.writeFileSync(path.join(dumps, 'w.json'), JSON.stringify([lslReport(), sluaReport()]))
    const out = await runCli(['--dump-dir', dumps, '-o', lsl, '--slua-output', slua])
    expect(fs.readFileSync(path.join(lsl, 'lcov.info'), 'utf8')).toContain('a.lsl')
    expect(fs.readFileSync(path.join(lsl, 'lcov.info'), 'utf8')).not.toContain('b.luau')
    expect(fs.readFileSync(path.join(slua, 'lcov.info'), 'utf8')).toContain('b.luau')
    expect(out).toContain(`Wrote ${path.join(slua, 'lcov.info')}`)
    // Dumps are consumed unless --keep-dumps.
    expect(fs.readdirSync(dumps)).toEqual([])
  })

  it('writes only the languages it has reports for', async () => {
    const dumps = tmpdir('rezless-cli-dumps-')
    const lsl = path.join(dir, 'only-lsl')
    const slua = path.join(dir, 'only-slua')
    fs.writeFileSync(path.join(dumps, 'w.json'), JSON.stringify([lslReport()]))
    const out = await runCli(['--dump-dir', dumps, '-o', lsl, '--slua-output', slua, '--silent'])
    expect(fs.existsSync(path.join(lsl, 'lcov.info'))).toBe(true)
    expect(fs.existsSync(slua)).toBe(false)
    expect(out).toBe('')
  })

  it('writes no LSL directory when only SLua ran', async () => {
    const dumps = tmpdir('rezless-cli-dumps-')
    const lsl = path.join(dir, 'none-lsl')
    const slua = path.join(dir, 'some-slua')
    fs.writeFileSync(path.join(dumps, 'w.json'), JSON.stringify([sluaReport()]))
    await runCli(['--dump-dir', dumps, '-o', lsl, '--slua-output', slua, '--silent'])
    expect(fs.existsSync(lsl)).toBe(false)
    expect(fs.existsSync(path.join(slua, 'lcov.info'))).toBe(true)
  })

  it('heads the summary "SLua coverage" when only SLua ran with --slua-output', async () => {
    const dumps = tmpdir('rezless-cli-dumps-')
    const slua = path.join(dir, 'heading-slua')
    fs.writeFileSync(path.join(dumps, 'w.json'), JSON.stringify([sluaReport()]))
    const out = await runCli(['--dump-dir', dumps, '-o', path.join(dir, 'heading-lsl'), '--slua-output', slua])
    expect(out).toContain('\nSLua coverage\n')
    expect(out).not.toContain('LSL coverage')
    expect(out).toContain('b.luau')
    expect(fs.readFileSync(path.join(slua, 'html', 'index.html'), 'utf8')).toContain('<title>SLua coverage</title>')
  })

  it('preserves dumps with --keep-dumps, includes inline scripts with --include-fixtures, and warns on malformed dumps', async () => {
    const dumps = tmpdir('rezless-cli-keep-')
    const lsl = path.join(dir, 'keep-lsl')
    const slua = path.join(dir, 'keep-slua')
    const s = new Script(parse(LSL, '<inline>').script, { filename: '<inline>', source: LSL, coverage: true })
    s.start()
    fs.writeFileSync(path.join(dumps, 'w.json'), JSON.stringify([s.coverage!]))
    fs.writeFileSync(path.join(dumps, 'bad.json'), '{not json')
    const errors = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    await runCli(['--dump-dir', dumps, '-o', lsl, '--slua-output', slua, '--keep-dumps', '--include-fixtures', '--silent'])
    expect(fs.readFileSync(path.join(lsl, 'lcov.info'), 'utf8')).toContain('<inline>')
    expect(fs.readdirSync(dumps).sort()).toEqual(['bad.json', 'w.json'])
    expect(errors.mock.calls.map((c) => String(c[0])).join('')).toContain('skipping malformed dump')
  })

  it('prints usage for --help and exits 0', async () => {
    const out: string[] = []
    vi.spyOn(process, 'exit').mockImplementation((code) => {
      throw new Error(`exit ${code}`)
    })
    await expect(runCli(['--help'], out)).rejects.toThrow('exit 0')
    expect(out.join('')).toContain('Usage: rezless-coverage')
  })

  it('rejects unknown arguments with exit 2', async () => {
    const errors = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    vi.spyOn(process, 'exit').mockImplementation((code) => {
      throw new Error(`exit ${code}`)
    })
    await expect(runCli(['--bogus'])).rejects.toThrow('exit 2')
    expect(errors.mock.calls.map((c) => String(c[0])).join('')).toContain('unknown argument: --bogus')
  })
})
