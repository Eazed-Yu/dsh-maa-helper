// SPDX-License-Identifier: AGPL-3.0-only
import { runSetupWorkflow } from './workflow.js'
import { toErrorPayload } from './errors.js'

function fmtProgress(message) {
  return String(message).replace(/\s+/g, ' ').trim().slice(0, 240)
}

export function getJobsService(ctx) {
  try {
    return ctx.get('jobs') ?? ctx.jobs ?? null
  } catch {
    return null
  }
}

export function startSetupJob({ ctx, runtime, exec, config, stateStore, runner, consent }) {
  const jobs = getJobsService(ctx)
  if (!jobs) return null
  const owner = exec.agent?.id

  if (runtime.activeSetupJobId) {
    try {
      const existing = jobs.get(runtime.activeSetupJobId, owner)
      if (existing.status === 'running' || existing.status === 'stopping') {
        return { existingJobId: runtime.activeSetupJobId, reused: true }
      }
    } catch {}
    runtime.activeSetupJobId = null
  }

  const jobId = jobs.start({
    kind: 'maa-setup',
    label: 'MAA Helper 一键初始化',
    ...(owner ? { owner } : {}),
    toolCall: { callId: exec.callId, rootCallId: exec.rootCallId },
    outputLimitBytes: 256 * 1024,
    run(job) {
      runtime.activeSetupJobId = job.id
      const controller = new AbortController()
      let cancelReason = null
      const done = (async () => {
        try {
          const report = await runSetupWorkflow({
            config,
            stateStore,
            runner,
            consent,
            signal: controller.signal,
            onProgress(message) {
              job.updateProgress(fmtProgress(message))
              job.append(`${message}\n`)
            },
          })
          const text = JSON.stringify(report, null, 2)
          job.append(`\n${text}\n`)
          return {
            status: 'completed',
            detail: report.status,
            result: text,
          }
        } catch (error) {
          const payload = toErrorPayload(error)
          const text = JSON.stringify(payload, null, 2)
          if (controller.signal.aborted) {
            job.append(`\n初始化已取消：${cancelReason ?? '用户取消'}\n`)
            return { status: 'killed', detail: cancelReason ?? 'cancelled' }
          }
          job.append(`\n${text}\n`)
          return {
            status: 'failed',
            detail: payload.message,
            result: text,
          }
        } finally {
          if (runtime.activeSetupJobId === job.id) runtime.activeSetupJobId = null
        }
      })()
      return {
        cancel(reason) {
          cancelReason = reason ?? '初始化已取消'
          controller.abort(new Error(cancelReason))
        },
        done,
      }
    },
  })
  return { jobId, reused: false }
}
