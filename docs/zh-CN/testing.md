# 测试指南

这份文档告诉开发者如何安全地测试 MAA Helper。

核心原则：测试会修改环境的层级和只读层级要分开。不要在已有真实 MAA、MuMu、游戏账号和游戏数据的电脑上随意运行完整安装测试。

## 测试层级

| 层级 | 内容 | 需要 Windows 虚拟机 | 会修改本机 MAA/MuMu |
|---|---|---|---|
| 单元测试 | 解析、配置 diff、consent、安全规则 | 否 | 否 |
| DSH 加载测试 | 安装插件、导入 schema、检查工具注册 | 否 | 否 |
| 只读实机测试 | checklist、status、config get、logs | 否 | 否 |
| 完整 E2E | setup、安装 MAA、改配置、改模拟器、装游戏 | 强烈建议 | 是 |

## 1. 单元测试

```powershell
cd C:\path\to\dsh-maa-helper
npm ci
npm test
npm pack --dry-run
```

当前测试覆盖：

- 默认清单和覆盖项校验。
- MAA 配置白名单修改。
- 配置版本拒绝。
- 原子写入和备份。
- MuMu 信息规范化。
- ADB 分辨率解析。
- PNG 尺寸解析。
- 下载域名白名单。
- MAA 版本门禁。
- 日志脱敏。
- 插件工具注册。

## 2. DSH 加载测试

创建一个隔离的测试 profile：

```powershell
$dsh = "$env:LOCALAPPDATA\Programs\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd"

& $dsh plugin --profile maa-test add .
& $dsh --profile maa-test --dump-config-schema
```

预期结果中应包含：

```text
"id": "maa-helper"
"name": "dsh-maa-helper"
"status": "schema"
```

如果 `status` 是 `absent` 或 `error`，先检查模块导入和 `Config` 导出，不要继续测试工具。

测试完成后可以删除临时 profile：

```powershell
Remove-Item "$env:USERPROFILE\.dsh\profiles\maa-test" -Recurse -Force
```

## 3. 只读实机测试

在真实电脑上，只调用：

- `maa_checklist`
- `maa_status`
- `maa_config` 的 `get`
- `maa_logs`

不要调用：

- `maa_setup`
- `maa_config` 的 `patch` 或 `restore`
- `maa_device` 的安装 APK 和输入动作
- `maa_launch`

这几项会实际修改电脑或启动进程。

## 4. 完整 E2E 测试

完整安装会实际下载和安装软件，可能消耗数 GB 磁盘空间和较大流量。

建议使用 Windows 10/11 x64 虚拟机：

- 4 个以上 vCPU。
- 8 GB 以上内存。
- 40 GB 以上空闲磁盘。
- 开启嵌套虚拟化。
- 能访问 GitHub、MAA API、MuMu 官方源和明日方舟官方源。
- 使用一次性测试账号。
- 开始时创建 VM 快照。

没有嵌套虚拟化时，VM 里的安卓模拟器可能无法启动。Windows Sandbox 通常不适合这个测试。

测试顺序：

1. 在 VM 中安装 DSH。
2. 安装构建好的 tgz。
3. 运行 `maa_checklist`。
4. 运行 `maa_consent`，接受默认清单。
5. 运行 `maa_setup`。
6. 用 `job_output` 查看进度。
7. 手动处理 UAC、MuMu 协议和游戏登录。
8. 检查 MAA 配置备份、ADB 连接、游戏安装和截图。
9. 测试失败后直接恢复 VM 快照。

## 5. 不下载游戏的轻量 E2E

如果只想测试 MAA 和 MuMu 初始化，可以覆盖游戏配置：

```json
{
  "game": {
    "source": "none",
    "installIfMissing": false,
    "launchAfterInstall": false
  }
}
```

这样 `maa_setup` 会完成 MAA 和模拟器准备，然后把游戏缺失作为待处理项返回，不会下载约 2 GB 的 APK。

## 6. 提交前检查

- 运行 `npm test`。
- 运行 `npm pack --dry-run`。
- 确认没有提交 `node_modules`、tgz、日志、截图、APK 或真实路径。
- 确认新增的下载地址在白名单中。
- 确认新增的写操作仍然遵守 consent 和版本门禁。
- 在 PR 描述中说明是否改动了 ADB、文件系统、下载或 MAA 配置行为。

## 7. 测试完成后的清理

如果是本地隔离测试，删除：

```powershell
Remove-Item "$env:USERPROFILE\.dsh\profiles\maa-test" -Recurse -Force
Remove-Item "$env:USERPROFILE\.dsh\maa-helper" -Recurse -Force
```

这两个目录属于测试环境，不是 MAA 的安装目录。不要在未确认路径的情况下删除真实的 MAA 或模拟器数据。
