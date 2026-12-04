// SPDX-License-Identifier: AGPL-3.0-only
import { spawn } from 'node:child_process'
import path from 'node:path'
import { pathExists, parseJsonLoose } from './util.js'
import { helperError } from './errors.js'

function combineSignals(externalSignal, timeoutMs) {
  const timeoutController = new AbortController()
  const timer = Number.isFinite(timeoutMs) && timeoutMs > 0
    ? setTimeout(() => timeoutController.abort(new Error(`process timed out after ${timeoutMs}ms`)), timeoutMs)
    : undefined
  const signals = [timeoutController.signal, externalSignal].filter(Boolean)
  return {
    signal: signals.length === 1 ? signals[0] : AbortSignal.any(signals),
    timeoutSignal: timeoutController.signal,
    clear: () => {
      if (timer) clearTimeout(timer)
    },
  }
}

function fallbackRun(argv, options = {}) {
  return new Promise((resolve, reject) => {
    const merged = combineSignals(options.signal, options.timeoutMs)
    const child = spawn(argv[0], argv.slice(1), {
      cwd: options.cwd ?? process.cwd(),
      env: options.env ? { ...process.env, ...options.env } : process.env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const stdout = []
    const stderr = []
    let spawnError
    child.stdout?.on('data', chunk => stdout.push(Buffer.from(chunk)))
    child.stderr?.on('data', chunk => stderr.push(Buffer.from(chunk)))
    child.once('error', error => {
      spawnError = error
      merged.clear()
      reject(error)
    })
    child.once('close', (exitCode, signal) => {
      merged.clear()
      resolve({
        exitCode,
        signal,
        stdout: Buffer.concat(stdout).toString('utf8'),
        stderr: Buffer.concat(stderr).toString('utf8'),
        stdoutBuffer: Buffer.concat(stdout),
        stderrBuffer: Buffer.concat(stderr),
        timedOut: merged.timeoutSignal.aborted,
        aborted: Boolean(options.signal?.aborted) && !merged.timeoutSignal.aborted,
        spawnError,
      })
    })
    merged.signal.addEventListener('abort', () => child.kill('SIGTERM'), { once: true })
  })
}

export class CommandRunner {
  constructor(ctx) {
    this.ctx = ctx
    this.service = ctx?.subprocess
  }

  async resolveExecutable(program) {
    if (!program) throw helperError('EXECUTABLE_EMPTY', '空的可执行文件路径')
    if (path.isAbsolute(program) || program.includes('/') || program.includes('\\')) return program
    if (this.service?.resolveExecutable) {
      try {
        return await this.service.resolveExecutable(program)
      } catch {}
    }
    return program
  }

  async run(argv, options = {}) {
    if (!Array.isArray(argv) || argv.length === 0) {
      throw helperError('INVALID_ARGV', 'argv 不能为空')
    }
    const program = await this.resolveExecutable(argv[0])
    const finalArgv = [program, ...argv.slice(1)]
    if (!this.service) return fallbackRun(finalArgv, options)

    const merged = combineSignals(options.signal, options.timeoutMs)
    let handle
    try {
      handle = this.service.spawn({
        argv: finalArgv,
        cwd: options.cwd ?? process.cwd(),
        stdio: {
          stdin: 'ignore',
          stdout: { maxBytes: options.maxBytes ?? 2 * 1024 * 1024 },
          stderr: { maxBytes: options.maxBytes ?? 2 * 1024 * 1024 },
        },
        graceMs: options.graceMs ?? 3000,
        signal: merged.signal,
        ...(options.env === undefined ? {} : { env: options.env }),
      })
    } catch (error) {
      merged.clear()
      throw error
    }
    try {
      const outcome = await handle.done
      const stdoutRead = handle.collected.stdout?.readFrom(0)
      const stderrRead = handle.collected.stderr?.readFrom(0)
      return {
        exitCode: outcome.exitCode,
        signal: outcome.signal,
        stdout: stdoutRead?.text ?? '',
        stderr: stderrRead?.text ?? '',
        stdoutLossy: stdoutRead?.lossy ?? false,
        stderrLossy: stderrRead?.lossy ?? false,
        timedOut: merged.timeoutSignal.aborted,
        aborted: Boolean(options.signal?.aborted) && !merged.timeoutSignal.aborted,
      }
    } finally {
      merged.clear()
    }
  }

  async runChecked(argv, options = {}) {
    const result = await this.run(argv, options)
    if (result.exitCode !== 0) {
      throw helperError(
        'PROCESS_FAILED',
        `${path.basename(argv[0])} 执行失败`,
        {
          argv,
          exitCode: result.exitCode,
          signal: result.signal,
          stdout: result.stdout?.slice(-4000),
          stderr: result.stderr?.slice(-4000),
          timedOut: result.timedOut,
        },
      )
    }
    return result
  }

  async runBuffer(argv, options = {}) {
    if (!Array.isArray(argv) || argv.length === 0) throw helperError('INVALID_ARGV', 'argv 不能为空')
    const program = await this.resolveExecutable(argv[0])
    const finalArgv = [program, ...argv.slice(1)]
    if (!this.service) {
      const result = await fallbackRun(finalArgv, options)
      return { ...result, stdoutBuffer: result.stdoutBuffer ?? Buffer.alloc(0) }
    }

    const merged = combineSignals(options.signal, options.timeoutMs)
    let handle
    try {
      handle = this.service.spawn({
        argv: finalArgv,
        cwd: options.cwd ?? process.cwd(),
        stdio: {
          stdin: 'ignore',
          stdout: 'pipe',
          stderr: { maxBytes: options.maxBytes ?? 256 * 1024 },
        },
        graceMs: options.graceMs ?? 3000,
        signal: merged.signal,
        ...(options.env === undefined ? {} : { env: options.env }),
      })
    } catch (error) {
      merged.clear()
      throw error
    }

    const chunks = []
    const readStdout = (async () => {
      if (!handle.stdout) return
      for await (const chunk of handle.stdout) chunks.push(Buffer.from(chunk))
    })()
    try {
      const outcome = await handle.done
      await readStdout.catch(() => {})
      const stdoutBuffer = Buffer.concat(chunks)
      const stderrRead = handle.collected.stderr?.readFrom(0)
      return {
        exitCode: outcome.exitCode,
        signal: outcome.signal,
        stdoutBuffer,
        stderr: stderrRead?.text ?? '',
        timedOut: merged.timeoutSignal.aborted,
        aborted: Boolean(options.signal?.aborted) && !merged.timeoutSignal.aborted,
      }
    } finally {
      merged.clear()
    }
  }

  async powershell(script, options = {}) {
    return this.run(
      ['powershell.exe', '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { timeoutMs: 20_000, ...options },
    )
  }

  async powershellJson(script, options = {}) {
    const result = await this.powershell(script, options)
    if (result.exitCode !== 0) {
      throw helperError('POWERSHELL_FAILED', 'PowerShell 查询失败', {
        exitCode: result.exitCode,
        stderr: result.stderr?.slice(-4000),
      })
    }
    const parsed = parseJsonLoose(result.stdout)
    return parsed ?? null
  }
}

export function launchDetached(program, args = [], { cwd = undefined, env = undefined } = {}) {
  const child = spawn(program, args, {
    cwd,
    env: env ? { ...process.env, ...env } : process.env,
    detached: true,
    stdio: 'ignore',
    windowsHide: false,
  })
  child.unref()
  return child.pid
}

export async function canExecute(file) {
  return pathExists(file)
}
