// SPDX-License-Identifier: AGPL-3.0-only
import Schema from '@deepseek-ai/schemastery'
import { StateStore } from './state.js'
import { CommandRunner } from './runner.js'
import { registerTools } from './tools.js'

export const name = 'maa-helper'
export const inject = ['tools', 'subprocess']

export const Config = Schema.object({
  dataDir: Schema.string().default('').description('插件状态目录；留空使用 $DSH_HOME/maa-helper'),
  maa: Schema.object({
    path: Schema.string().default('').description('已有 MAA.exe 或 MAA 安装目录；留空自动检测'),
    installRoot: Schema.string().default('').description('新安装 MAA 的目标目录；留空使用 LOCALAPPDATA/Programs/MaaAssistantArknights'),
    channel: Schema.string().default('stable').description('MAA 更新通道；v1 只支持 stable'),
  }),
  emulator: Schema.object({
    path: Schema.string().default('').description('已有 MuMu 安装目录；留空自动检测'),
    vendor: Schema.string().default('mumu').description('v1 只支持 mumu'),
    instanceIndex: Schema.natural().default(0).description('MuMu 实例编号'),
  }),
})

export function apply(ctx, config) {
  const stateStore = new StateStore(config)
  const runner = new CommandRunner(ctx)
  const runtime = {
    config,
    stateStore,
    runner,
    activeSetupJobId: null,
    disposed: false,
  }
  void stateStore.ensure().catch(error => {
    console.error('[maa-helper] failed to create state directory:', error)
  })
  registerTools(ctx, runtime)
  ctx.effect(() => () => {
    runtime.disposed = true
  })
  try { ctx.logger?.('maa-helper')?.info?.('MAA Helper loaded') } catch {}
}
