# 素材来源与许可

AIGO Studio 的程序源码以 MIT License 发布。以下随附内容遵循各自许可。

## 随仓库分发的素材

| 内容 | 位置 | 来源 / 许可 |
| --- | --- | --- |
| 极光延时帧 `polar01.jpg`–`polar20.jpg` | `app/assets/` | 裁切、抽帧、压缩自 Eric Kilby 的 [Fast Moving Aurora – Timelapse](https://commons.wikimedia.org/wiki/File:Fast_Moving_Aurora_-_Timelapse.webm)，按 [CC BY-SA 2.0](https://creativecommons.org/licenses/by-sa/2.0/) 使用 |
| 由极光帧派生的「极光观测站」「霓光双生」默认画面 | 程序运行时渲染 | 同上，CC BY-SA 2.0 |
| Space Grotesk 字体 `Space.ttf` | `app/assets/` | SIL Open Font License 1.1，见 `app/assets/OFL.txt` |
| 主题背景 `cat.png` `city.png` `dawn.png` `gear.png` `night.png` `rail.png` | `app/assets/` | 由图像生成工具制作，随项目以 MIT License 提供 |
| 程序图标 `studio.ico` | `app/assets/` | 项目自制 |
| Node.js 运行时 | 安装包 / 构建输入 | Node.js 许可，见 `app/NODE-LICENSE.txt` |
| `@napi-rs/canvas` 及平台二进制 | `node_modules/` | MIT License |

## 仅在作者本机保留、不分发的内容

- **「绮丽幻梦」视频帧**（`assets/dream/`）：由用户自备视频抽帧生成，版权归原素材权利人，不纳入仓库、源码包或公开安装包。
- **「星野电车」**（`local/tram*.jpg` 与 `Midnight-Tram.mp4`）：来自 Midnight Tram，仅限本机个人使用，不纳入仓库或公开安装包。
- **原厂风格主题片段**（`themes/` 下的 5 套视频片段）：由原厂 AIGO DualScreen 媒体派生，仅限本机个人使用，不纳入仓库或公开安装包。
- **本机硬件信息**（真实 `hardware.json`）：包含设备序列号，仓库只提供 `app/hardware.example.json` 模板；程序首次启动会在本机自动识别并生成。

## 数据服务

- 天气：[Open-Meteo](https://open-meteo.com/)（数据按 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) 提供）、备用 [wttr.in](https://wttr.in/)。商用前请另行核实服务条款。
- 显卡读数：调用本机 NVIDIA 驱动附带的 `nvidia-smi`，不随项目分发。
- FFmpeg：仅在用户自行导入视频时调用系统已安装的版本，不随项目分发。

## 致谢

感谢 AIGO 星璨大岚机箱的玩家社区，以及所有开源运行时与素材的作者。
