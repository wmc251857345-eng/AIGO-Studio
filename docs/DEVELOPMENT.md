# AIGO Studio 开发文档

> 面向想改代码、重新打包或排查问题的开发者。普通用户请回到 [项目主页](../README.md)。

## 目录结构

```text
.
├─ README.md / LICENSE / CREDITS.md
├─ docs/
│  ├─ DEVELOPMENT.md        本文件
│  └─ images/               README 使用的产品截图
├─ app/                     完整应用源码，也是便携运行的根目录
│  ├─ server.js             本地 HTTP 服务、渲染调度与设备编排
│  ├─ render.js / duet.js / dream.js   10 套主题的双屏绘制
│  ├─ profile.js / weather.js / gpu.js / media.js / playback.js
│  ├─ device.js             双屏生命周期、重连与健康检查
│  ├─ discovery.js / Discover.cs       只读枚举 HID 接口与序列号
│  ├─ direct-worker.js / direct-codec.js / direct-ack.js   直驱协议
│  ├─ fixed-frame.js        725×360 JPEG 定量到 43,275 字节
│  ├─ DirectHid.cs          Windows 系统 HID 栈工作进程（无第三方依赖）
│  ├─ Launcher.cs / AppHost.cs         托盘启动器 / 单文件自解压壳
│  ├─ hardware.js           首次启动自动识别双屏并生成 hardware.json
│  ├─ public/               本机控制台（无框架、无外链）
│  ├─ assets/               公共主题素材与字体
│  ├─ *.test.js             node:test 离线测试
│  ├─ build.ps1             编译 AigoStudio.exe / DirectHid.exe / Discover.exe
│  └─ build-single.ps1      打成单文件 EXE（输出到 ../release/）
├─ .github/workflows/ci.yml Windows CI：npm ci + npm test
└─ release/                 本地打包产物（不纳入 Git）
```

## 运行环境

- Windows 10 / 11 x64
- Node.js **24.x**（开发使用 v24.18.1）
- PowerShell 7（`pwsh`）
- .NET Framework 4.x 的 `csc.exe`（Windows 自带，用于编译 C# 启动器与 HID 助手）
- 可选：FFmpeg（用户导入视频时使用）

## 本地开发

```powershell
cd app
npm ci                 # 安装 @napi-rs/canvas
npm test               # 离线测试（缺少个人素材时会自动跳过对应 2 项）
npm run preview        # 仅预览模式：http://127.0.0.1:39323 ，不访问 HID
npm start              # 预览模式（server.js 无 --managed-direct 时为仅预览）
```

> 真实直驱模式只能由托盘启动器以 `--managed-direct` 启动，并会独占两块副屏；调试时请先退出正在运行的 AIGO Studio，避免端口 39321 冲突。

### 首次识别双屏

`hardware.js` 在 `hardware.json` 不存在或没有有效序列号时调用 `Discover.exe`，把枚举到的前两块 `1D6B:0160` 设备依次写为左屏、右屏。枚举顺序与本机实测的左右顺序一致；如个别机器顺序相反，交换 `hardware.json` 中两个 `serial` 即可。手动配置始终优先。

```json
{
  "vendorId": 7531,
  "productId": 352,
  "screens": [
    { "name": "左屏", "serial": "<左屏序列号>" },
    { "name": "右屏", "serial": "<右屏序列号>" }
  ],
  "openTimeoutMs": 5500,
  "ffmpegPath": ""
}
```

`hardware.json` 属于本机配置，已在 `.gitignore` 中忽略；仓库只提交 `app/hardware.example.json`。

## 构建

```powershell
cd app
npm ci
Copy-Item (Get-Command node).Source .\node.exe   # 准备运行时（构建产物，不入库）
./build.ps1                                     # AigoStudio.exe / DirectHid.exe / Discover.exe
./build-single.ps1                              # ../release/AIGO-Studio-1.0.0-win-x64.exe
```

`build-single.ps1` 会把运行所需的 JS、`public/`、公共 `assets/`、`node_modules/`、`node.exe` 与三个本机 EXE 打成 ZIP，追加到 `AppHost.exe` 尾部：

- 首次运行解压到 `%LOCALAPPDATA%\AIGO Studio\app`，写入 `.payload` 版本标记；
- 之后的启动只校验标记并拉起 `AigoStudio.exe`；
- 解压路径做了 `../` 越界校验；ZIP 不含个人素材、`data/` 和 `hardware.json`；
- 输出目录同时生成 `.sha256` 校验文件。

`AppHost.cs` 中的 `Version` 必须与 `app/package.json` 的 `version` 一致，脚本会检查。

> 本机自用包：把个人素材（`app/assets/dream/`、`app/local/`、`app/themes/`）放好后执行 `./build-single.ps1 -IncludePrivate -Output ..\release\AIGO-Studio-1.0.0-win-x64-personal.exe`，即可生成包含「绮丽幻梦」等本机片源的完整单文件 EXE。这类素材已在 `.gitignore` 中忽略，**不要上传到公开仓库或 Release**。

## 架构与数据流

```text
AigoStudio.exe (托盘 / WinForms)
  └─ node.exe server.js --managed-direct
       ├─ 渲染：render.js → duet.js / dream.js → @napi-rs/canvas → JPEG 725×360
       ├─ 打包：fixed-frame.js 调整 JPEG 质量并补齐到 43,275 字节
       ├─ 设备：device.js → direct-worker.js → DirectHid.exe --pipe <HID路径> <序列号>
       │        └─ CreateFile/WriteFile 直接写 HID 报告，每屏独立工作进程
       ├─ 发现：Discover.exe（只读枚举 VID 1D6B / PID 0160 的序列号与接口路径）
       ├─ 监控：os.cpus / os.totalmem / nvidia-smi
       └─ 控制台：127.0.0.1:39321（静态页 + /api、/frame/N、/thumb/id 等）
```

- **直驱协议**：握手命令 `conn` / `power` / `realtimeDisplay` 需要三条 200 回执；图像按 44 × 1024 字节的 `0x5C` 报告分片，带序号与 CRC 形状校验（`DirectHid.cs`、`direct-codec.js`）。
- **两套屏相互隔离**：每块屏一个 `DirectHid.exe` 子进程；一侧超时或退出不影响另一侧刷新。
- **首帧就绪**：`/startup-ready` 只有在两屏各有 3 条握手回执、在线且都提交过首帧后才返回 `AIGO-DIRECT-READY`；启动器等待 12 秒仍不满足就释放句柄并退出，避免黑屏状态下假装成功。
- **配置持久化**：`data/settings.json`（+ `.bak`），主题、城市、亮度、收藏、轮播等都在这里；`data/` 在单文件安装模式下位于 `%LOCALAPPDATA%\AIGO Studio\app\data`。
- **控制台安全**：只监听 `127.0.0.1`；写操作要求 `X-Studio` 头；Host/Origin 校验；不暴露任意文件路径接口。

## 测试

```powershell
cd app
npm test               # 41 项：硬件识别、协议解析、JPEG 定量、10 套主题渲染、GPU/天气解析等
```

- 缺少 `assets/dream/` 时，2 项本机片源测试自动跳过；
- `weather.test.js` 含一项真实网络测试（Open-Meteo 南宁），离线环境会失败，其余为离线用例；
- CI 在 `windows-latest` 上运行 `npm ci && npm test`。

提交前建议额外跑一次 `build.ps1` 和 `build-single.ps1`，并用 `/extract-only` 验证单文件安装包能完整解压。

## 排查

| 现象 | 排查方向 |
| --- | --- |
| 单文件 EXE 双击无窗口 | 先手动执行 `AIGO-Studio-1.0.0-win-x64.exe /extract-only`；查看 `%LOCALAPPDATA%\AIGO Studio\app` 是否完整、`.payload` 是否存在 |
| 启动器等待超时 | 看 `data/studio-direct.log` 与 `backend-status.txt`；常见是副屏未枚举、序列号不匹配、另一套程序占用端口 39321 |
| 只识别到一块屏 | 运行 `Discover.exe` 对照序列号；检查 `hardware.json`；确认没有其他 HID 占用程序 |
| 更换机器后黑屏 | 删除旧的 `hardware.json` 让程序重新识别；不同批次副屏序列号不同 |
| 天气一直 `—` | 检查网络与代理；查看 `data/weather-cache.json` 与日志中的天气失败记录 |
| GPU 项显示 `—` | 确认是 NVIDIA 显卡且 `nvidia-smi` 可用 |

## 发布流程

1. 更新 `app/package.json` 与 `app/AppHost.cs` 的版本号（保持一致）。
2. `npm test` → `./build.ps1` → `./build-single.ps1`。
3. 运行 `/extract-only` 并在解压目录执行 `node.exe server.js`（仅预览，端口 39323）做冒烟测试。
4. 打 tag `vX.Y.Z`，把 `release/AIGO-Studio-X.Y.Z-win-x64.exe` 与 `.sha256` 上传到 GitHub Release。
5. 仓库不提交 EXE、`node.exe`、`node_modules/`、`data/`、`release/` 与本机 `hardware.json`。
