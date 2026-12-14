import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

const DEFAULT_MAX_BUFFER = 16 * 1024 * 1024
const DEFAULT_TIMEOUT_MS = 30_000

export type SvnExecOptions = {
  cwd?: string
  signal?: AbortSignal
  timeoutMs?: number
  maxBuffer?: number
}

function buildSvnEnv(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    LC_ALL: 'C.UTF-8',
    LANG: 'C.UTF-8'
  }
}

export async function svnExecFileBuffer(
  args: readonly string[],
  options: SvnExecOptions = {}
): Promise<{ stdout: Buffer; stderr: Buffer }> {
  const { stdout, stderr } = await execFileAsync('svn', [...args], {
    cwd: options.cwd,
    encoding: 'buffer',
    maxBuffer: options.maxBuffer ?? DEFAULT_MAX_BUFFER,
    timeout: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    signal: options.signal,
    windowsHide: true,
    env: buildSvnEnv()
  })
  return {
    stdout: Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout),
    stderr: Buffer.isBuffer(stderr) ? stderr : Buffer.from(stderr)
  }
}

export async function svnExecFileUtf8(
  args: readonly string[],
  options: SvnExecOptions = {}
): Promise<{ stdout: string; stderr: string }> {
  const { stdout, stderr } = await svnExecFileBuffer(args, options)
  return {
    stdout: stdout.toString('utf8'),
    stderr: stderr.toString('utf8')
  }
}

export function formatSvnError(error: unknown, fallback: string): string {
  if (error && typeof error === 'object') {
    const err = error as { stderr?: unknown; stdout?: unknown; message?: unknown }
    const stderr = Buffer.isBuffer(err.stderr)
      ? err.stderr.toString('utf8').trim()
      : typeof err.stderr === 'string'
        ? err.stderr.trim()
        : ''
    if (stderr) {
      return stderr
    }
    const stdout = Buffer.isBuffer(err.stdout)
      ? err.stdout.toString('utf8').trim()
      : typeof err.stdout === 'string'
        ? err.stdout.trim()
        : ''
    if (stdout) {
      return stdout
    }
    if (typeof err.message === 'string' && err.message.trim().length > 0) {
      return err.message.trim()
    }
  }
  return error instanceof Error ? error.message : fallback
}
