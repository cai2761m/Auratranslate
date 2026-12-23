# 本地语音字幕

视频没有 YouTube 字幕时，AuraTranslate 可通过本机服务获取视频音频，用 Parakeet、Qwen3-ASR 或 Whisper 生成带时间戳的原文字幕，再复用扩展的翻译、列表与总结。

这是**预先生成整段字幕**的模式，需要等待转写完成；拖动进度和倍速播放沿用视频时间轴。设置中可切回平台字幕，Google Drive 继续使用原有转录稿。

## Windows 快速开始

需要 Python 3.12、Node.js（用于 YouTube 音频提取）及 [uv](https://docs.astral.sh/uv/getting-started/installation/)。建议先用 CPU 可运行的 Whisper 确认连接：

```powershell
# 在项目根目录运行。第一次安装独立环境，之后可省略 -Install。
.\local-asr\start.ps1 -Engine faster-whisper -Device cpu -Install
```

首次点击识别才下载模型。扩展设置中可选择 Whisper 模型，默认 `large-v3`，CPU 识别长视频可能较慢；`tiny` 适合快速检查连接，识别质量不同。脚本的 `-WhisperModel` 只设置未指定模型的其他客户端默认值，扩展以设置页选择为准。

1. 重新加载扩展，刷新 YouTube 页面。
2. 打开 **设置 → 实时字幕 → 原文字幕来源 → 本地语音识别**。
3. 地址保持 `http://127.0.0.1:8765`，复制服务窗口的 **Access token**，引擎选 **Whisper**。
4. 选择源语言，点击 **测试本地服务连接**。
5. 在 YouTube 播放器的 **AuraTranslate 菜单 → 生成本地字幕** 启动，菜单显示下载、模型加载及转写进度。
6. 完成后自动显示字幕；翻译为中文仍需配置原有的文字翻译服务。

只切换设置或打开视频，不会启动音频下载和推理。切换视频、关闭字幕或点击“取消本地识别”会取消任务；当前模型加载或推理片段结束后才释放资源。关闭服务窗口可停止整个服务。

## 其他引擎

| 引擎 | 用途 | 依赖文件 |
| --- | --- | --- |
| Parakeet v3 | 英文及欧洲语言，自带片段时间戳；不支持中文 | `requirements-parakeet.txt` |
| Qwen3-ASR 1.7B | 中文及多语，配套 ForcedAligner 生成对齐时间戳 | `requirements-qwen.txt` |
| Whisper large-v3 | 多语，支持 CTranslate2 CPU / GPU 推理 | `requirements-whisper.txt` |

Qwen 和 Parakeet 建议在带 NVIDIA GPU 的 Linux / WSL2 环境运行；各自依赖 PyTorch / NeMo，安装体积较大，CUDA 版本需与硬件和框架匹配。使用独立虚拟环境。

Windows 原生安装入口如下；NeMo 的 Windows 依赖支持可能受限，失败时使用 WSL2：

```powershell
.\local-asr\start.ps1 -Engine qwen3-asr -Device cuda -Install
.\local-asr\start.ps1 -Engine parakeet -Device cuda -Install
```

手动安装（Linux / WSL2 或不用 uv）：

```sh
python3.12 -m venv .venv-asr/qwen
# Linux / WSL2:
. .venv-asr/qwen/bin/activate
# Windows PowerShell: .venv-asr/qwen/Scripts/Activate.ps1
python -m pip install -r local-asr/requirements-qwen.txt
python local-asr/server.py --device cuda
```

服务只监听 `127.0.0.1`。WSL2 的 localhost 转发是否可用，需用扩展“测试连接”确认。此版本不提供手机连接电脑服务的局域网入口。

## 缓存、访问限制与隐私

- 令牌和最多 40 份原文转写保存在 `.local-asr-data/`（已忽略）。临时音频在任务完成、失败或取消后清理；模型缓存放在 `.local-asr-data/models/`，不依赖系统缓存目录。
- 浏览器另存字幕与译文。引擎、源语言、服务地址不同不会混用；清空扩展缓存会使用新的服务缓存版本。删除 `.local-asr-data/transcripts/` 可清除服务原文缓存。
- 服务要求本机地址和访问令牌，只接受 YouTube 视频 ID，不自动读取浏览器 Cookie。登录视频可手动导出 Netscape Cookie 文件，以 `python local-asr/server.py --cookies-file <path>` 启动。不要分享令牌或 Cookie。
- 本地识别不调用 YouTube 字幕接口，但仍需能取得视频音频。登录、地区限制、反自动化校验或 yt-dlp 失效都可能造成失败，可先更新 yt-dlp。暂不支持直播；视频最多 3 小时、下载音频最多 250 MiB。
- 音频识别在本机运行，首次下载模型需要网络；文字翻译和总结仍按翻译服务设置发送字幕文本。
- 不保证比 YouTube 更准。Parakeet / Qwen 分块转写，块边界、噪音和专业词仍可能出现错误。

遇到 YouTube 登录 / 反机器人校验时，可用启动脚本传入自己有权使用的 Cookie 文件：

```powershell
.\local-asr\start.ps1 -Engine faster-whisper -CookiesFile 'D:\private\youtube-cookies.txt'
```

Cookie 导出格式与失效处理参见 [yt-dlp 官方说明](https://github.com/yt-dlp/yt-dlp/wiki/Extractors#exporting-youtube-cookies)。

## 验证

```sh
python -m unittest discover -s local-asr -p 'test_*.py'
npm test
node scripts/check-local-asr-browser.cjs
```

协议和浏览器模拟测试不等于真实模型准确率评测。Qwen / Parakeet 推理与真实 YouTube 音频获取需要分别验证。

本次开发验证：Whisper tiny 对本地合成英文音频完成真实 CPU 识别；桌面 Chromium 的真实扩展与本地 HTTP 模拟服务完成连接、启动、取消、缓存恢复和时间跳转。真实 YouTube 下载测试被登录 / 反机器人校验拦截，尚未完成带授权 Cookie 的整条链路；Parakeet / Qwen 的适配器协议已测，真实模型推理尚未验证。

官方接口：[Parakeet](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3)、[Qwen3-ASR](https://huggingface.co/Qwen/Qwen3-ASR-1.7B)、[faster-whisper](https://github.com/SYSTRAN/faster-whisper)、[yt-dlp](https://github.com/yt-dlp/yt-dlp)。
