# MAA Helper for DeepSeek Harness

[中文](README.md) | [English](README.en.md)

MAA Helper 是一个面向 Windows 的 DSH 插件，用对话帮助用户完成 MAA 的安装、配置、模拟器连接、游戏安装和问题诊断。

它不是 MAA 的替代品，也不是一个新的游戏自动化引擎。它更像一位安装与配置助教：

- 帮你检查电脑上已经有什么。
- 帮你补齐缺少的软件。
- 帮你把 MAA 和模拟器连接起来。
- 出问题时，帮你查看配置、日志和截图。
- 真正执行任务时，仍然使用 MAA 自身的能力。

当前版本是 v0.1.0，属于第一阶段实现。

## 这个插件适合谁

适合：

- 第一次使用 MAA，不知道 ADB、模拟器端口和连接配置是什么。
- 已经装了 MAA，但连接模拟器经常失败。
- 想让 DSH 帮自己检查环境、解释配置或生成可恢复的 MAA 配置。
- 希望在聊天里完成 MuMu 模拟器、官服明日方舟和 MAA 的初始化。

暂时不适合：

- 想完全替代 MAA GUI 的用户。
- 想自动登录游戏、处理验证码、支付、抽卡或实名认证的用户。
- 使用非 MuMu 模拟器并要求全自动安装的用户。
- 使用 B 服、国际服并要求自动下载 APK 的用户。
- 希望完全不下载、不安装任何第三方软件的用户。

## 最重要的安全规则

MAA Helper 只在两种情况下工作：

1. 你主动让 DSH 调用它。
2. 你已经确认过一次性安装清单。

插件加载时不会自动下载、安装、启动或修改任何东西。

所有会改变电脑状态的操作都必须经过 `maa_consent` 保存的安装清单授权。清单不是 DSH 的审批弹窗，而是一份可持久化的配置和授权记录。

MAA 配置写入遵循以下规则：

- 只修改白名单字段。
- 修改前必须关闭 MAA。
- 修改前自动备份。
- 修改后返回 diff。
- 未识别的 MAA 版本进入只读诊断模式。
- 不认识的配置字段原样保留。
- 写入使用临时文件加原子替换。

## 目录

- [快速开始](#快速开始)
- [第一次完整初始化](#第一次完整初始化)
- [工具说明](#工具说明)
- [它到底做了什么](#它到底做了什么)
- [运行环境和支持范围](#运行环境和支持范围)
- [数据保存位置](#数据保存位置)
- [常见问题](#常见问题)
- [中文文档索引](docs/zh-CN/index.md)
- [详细教程](docs/zh-CN/tutorial.md)
- [实现原理](docs/zh-CN/internals.md)
- [测试指南](docs/zh-CN/testing.md)

## 快速开始

### 方式一：安装预打包文件

先准备 DSH 和 Windows 10/11 x64。

```powershell
$dsh = "$env:LOCALAPPDATA\Programs\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd"

& $dsh plugin --profile desktop add "C:\路径\dsh-maa-helper-0.1.0.tgz"
```

安装后重启 DSH。

### 方式二：从源码安装

```powershell
git clone https://github.com/Eazed-Yu/dsh-maa-helper.git
cd dsh-maa-helper
npm ci
npm test
npm pack
```

然后把生成的 `dsh-maa-helper-0.1.0.tgz` 安装到 DSH：

```powershell
$dsh = "$env:LOCALAPPDATA\Programs\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd"

& $dsh plugin --profile desktop add .\dsh-maa-helper-0.1.0.tgz
```

再次强调：安装插件本身不会自动安装 MAA 或模拟器。真正的初始化要等你完成清单确认后调用 `maa_setup`。

## 第一次完整初始化

在 DSH 聊天里按顺序说下面的话。你可以直接复制，也可以用自己的说法。

### 第 1 步：只检查，不修改

> 请调用 maa_checklist，检查我的 MAA、MuMu、ADB 和游戏状态。现在不要安装，不要修改任何配置。

这一步是只读的。它可能查询 ADB 和读取 MAA 配置，但不会写入。

### 第 2 步：确认默认清单

> 按默认清单确认。先不要开始安装。

对应工具参数：

```json
{
  "acceptDefaults": true
}
```

这会保存授权，但不会立即下载或安装。

### 第 3 步：开始初始化

> 调用 maa_setup，在后台开始初始化。安装过程中有 UAC 或厂商协议时停下来告诉我。

对应工具参数：

```json
{
  "background": true
}
```

`maa_setup` 会启动一个后台 job，不会一直阻塞聊天。

### 第 4 步：查看进度

> 查看 maa_setup 的 job 进度，把关键错误和下一步操作告诉我。

DSH 会用 `job_output` 读取进度。你可以随时让 DSH 取消 job。

### 第 5 步：验证结果

初始化完成后，检查：

- MAA 版本和安装路径。
- MAA 配置是否有备份。
- MuMu 实例是否启动。
- ADB 是否连接。
- 游戏是否安装。
- 截图是否正常。
- 日志中是否有明显错误。

插件不会替你登录游戏。游戏启动到登录界面后，需要你手动登录。

## 工具说明

| 工具 | 作用 | 是否修改环境 |
|---|---|---|
| `maa_checklist` | 显示环境和安装清单 | 否 |
| `maa_consent` | 保存一次性授权 | 只写插件状态 |
| `maa_status` | 检查 MAA、MuMu、ADB、游戏 | 否 |
| `maa_setup` | 执行完整初始化 | 是 |
| `maa_screenshot` | 截取模拟器画面 | 只写截图缓存 |
| `maa_device` | 执行受控 ADB 操作 | 取决于动作 |
| `maa_config` | 读取、修改或恢复 MAA 配置 | patch/restore 会修改 |
| `maa_launch` | 启动 MAA、MuMu 或游戏 | 会启动进程 |
| `maa_logs` | 读取脱敏后的 MAA 日志 | 否 |

日常测试时，最开始只用 `maa_checklist`、`maa_status`、`maa_config` 的 `get` 动作和 `maa_logs`。

## 它到底做了什么

可以把一次初始化理解成下面的流水线：

1. 发现已有的 MAA、MuMu 和 ADB。
2. 检查安装清单是否已确认。
3. 必要时下载并安装 MAA。
4. 必要时启动 MuMu 并设置连接参数。
5. 通过 ADB 检查设备、分辨率和游戏状态。
6. 下载并安装官方渠道的明日方舟。
7. 在 MAA 关闭时修改连接配置。
8. 生成备份和 diff。
9. 截图并读取日志做验证。
10. 输出结果，或者告诉用户下一步需要手动做什么。

MAA 的配置不是公开 API。插件只支持当前校验过的版本范围和字段集合；遇到未知版本时不会贸然修改。

## 运行环境和支持范围

- Windows 10/11 x64
- DSH 0.2.x
- Node.js 24.9 或更新，仅源码开发和测试时需要
- MuMu 模拟器是 v1 的一等支持对象
- 官服明日方舟支持自动下载官方 APK
- B 服、EN、JP、KR、台服需要本地 APK 或后续适配
- 模拟器安装器可能需要 UAC、厂商协议和手动确认
- 不自动保存游戏账号密码
- 不自动处理登录、验证码、实名认证和支付
- 默认不开放游戏内点击、滑动和输入

## 数据保存位置

插件自己的数据默认保存在：

```text
$DSH_HOME/maa-helper/
```

主要目录：

- `consent.json`：一次性安装授权
- `state.json`：检测到的安装路径和版本
- `backups/`：MAA 配置备份
- `cache/`：截图等临时诊断产物
- `downloads/`：可复用的下载缓存

MAA 本身的数据仍在 MAA 安装目录的 `config/`、`cache/` 和 `debug/` 下。插件不会修改 MAA 的用户账号数据。

## 常见问题

### 安装完成后为什么什么都没发生？

这是正常的。插件加载后不会自动执行操作。你需要让 DSH 调用 `maa_setup`。

### 为什么要求关闭 MAA？

MAA GUI 会定时把内存中的配置写回 `gui.new.json`。如果一边运行 MAA 一边从外部修改，文件可能被覆盖。插件因此要求写入前关闭 MAA。

### 会自动覆盖我原来的 MAA 配置吗？

不会静默覆盖。插件只修改白名单字段，并在修改前备份。`maa_setup` 发现 MAA 正在运行时会停下来，要求先关闭。

### 为什么没有自动登录游戏？

登录、验证码、实名认证和支付属于高风险操作。插件只负责安装和启动，登录必须由用户完成。

### 下载失败或进度很慢怎么办？

下载支持断点续传。重新运行 `maa_setup`，或者只重新执行对应步骤即可。如果网络环境需要代理，请在启动 DSH 前设置标准 `HTTPS_PROXY` 环境变量。

## 开发和测试

```powershell
npm ci
npm test
npm pack --dry-run
```

完整测试分层说明见 [测试指南](docs/zh-CN/testing.md)。

本机已有真实 MAA、MuMu 或游戏数据时，不要运行会修改环境的 E2E 测试。完整安装测试建议使用开启了嵌套虚拟化的 Windows 虚拟机。

## 项目文档

- [中文文档索引](docs/zh-CN/index.md)
- [详细教程](docs/zh-CN/tutorial.md)
- [实现原理](docs/zh-CN/internals.md)
- [测试指南](docs/zh-CN/testing.md)
- [贡献指南](CONTRIBUTING.md)
- [安全策略](SECURITY.md)
- [更新日志](CHANGELOG.md)

## 许可证

AGPL-3.0-only。

MAA 和 maa-cli 是独立的上游项目，拥有各自的许可证和使用条款。本插件在运行时从官方渠道下载它们的发布物，不随插件分发这些二进制文件。
