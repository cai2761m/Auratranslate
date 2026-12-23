import {useEffect, useRef, useState} from "react";
import {Core} from "../shared/settings";

export function LocalAsrSettings({settings, update}) {
    const [status, setStatus] = useState("");
    const [testing, setTesting] = useState(false);
    const revision = useRef(0);
    useEffect(() => {
        revision.current++;
        setStatus("");
        setTesting(false);
        return () => { revision.current++; };
    }, [settings.subtitleSource, settings.localAsrUrl, settings.localAsrToken, settings.localAsrEngine, settings.localAsrWhisperModel]);

    async function testConnection() {
        const version = ++revision.current;
        setTesting(true);
        setStatus("正在连接本地服务…");
        try {
            const result = await Core.sendRuntimeMessage(chrome.runtime, {type: "LOCAL_ASR", action: "health",
                config: {url: settings.localAsrUrl, token: settings.localAsrToken}}, 20000);
            if (version !== revision.current) return;
            if (!result || !result.ok) throw new Error(result && result.error || "本地服务没有响应。");
            if (result.service !== "auratranslate-local-asr") throw new Error("该地址不是 AuraTranslate 本地识别服务。");
            const engine = result.engines?.find((item) => item.id === settings.localAsrEngine);
            if (!engine?.installed) throw new Error("连接成功，但所选识别引擎尚未安装，请按本地服务说明安装依赖。");
            if (!result.downloaderReady) throw new Error("连接成功，但尚未安装 yt-dlp 或 FFmpeg，暂时无法获取视频音频。");
            setStatus("连接成功。打开 YouTube 视频，点击 AuraTranslate → 生成本地字幕。");
        } catch (error) {
            if (version === revision.current) setStatus(error.message || String(error));
        } finally {
            if (version === revision.current) setTesting(false);
        }
    }

    return <>
        <h3 className="preference-heading">字幕来源</h3>
        <label className="field">
            <span>原文字幕来源</span>
            <select id="subtitleSource" value={settings.subtitleSource || "youtube"}
                    onChange={(event) => update({subtitleSource: event.target.value})}>
                <option value="youtube">平台字幕（YouTube / Google Drive）</option>
                <option value="local-asr">本地语音识别（YouTube）</option>
            </select>
            <small>本地识别直接处理视频音频，视频没有平台字幕也能使用；Google Drive 继续使用平台字幕。</small>
        </label>
        {settings.subtitleSource === "local-asr" && <>
            <div className="grid">
                <label className="field">
                    <span>本地服务地址</span>
                    <input id="localAsrUrl" type="url" value={settings.localAsrUrl}
                           placeholder="http://127.0.0.1:8765" spellCheck={false}
                           onChange={(event) => update({localAsrUrl: event.target.value}, false)}/>
                </label>
                <label className="field">
                    <span>识别引擎</span>
                    <select id="localAsrEngine" value={settings.localAsrEngine}
                            onChange={(event) => update({localAsrEngine: event.target.value})}>
                        <option value="parakeet">Parakeet v3（英文及欧洲语言）</option>
                        <option value="qwen3-asr">Qwen3-ASR（中文及多语）</option>
                        <option value="faster-whisper">Whisper（多语 / CPU 可用）</option>
                    </select>
                </label>
            </div>
            {settings.localAsrEngine === "faster-whisper" && <label className="field">
                <span>Whisper 模型</span>
                <select id="localAsrWhisperModel" value={settings.localAsrWhisperModel}
                        onChange={(event) => update({localAsrWhisperModel: event.target.value})}>
                    <option value="large-v3">large-v3（优先准确率）</option>
                    <option value="turbo">turbo（兼顾速度）</option>
                    <option value="medium">medium</option>
                    <option value="small">small</option>
                    <option value="base">base</option>
                    <option value="tiny">tiny（快速检查连接）</option>
                </select>
            </label>}
            <label className="field">
                <span>本地服务访问令牌</span>
                <input id="localAsrToken" type="password" value={settings.localAsrToken}
                       autoComplete="off" spellCheck={false}
                       onChange={(event) => update({localAsrToken: event.target.value}, false)}/>
                <small>先启动电脑上的本地识别服务，再复制服务窗口显示的令牌。首次使用会下载模型，生成整段字幕需要等待。</small>
            </label>
            <button type="button" id="testLocalAsr" disabled={testing} onClick={testConnection}>
                {testing ? "连接中…" : "测试本地服务连接"}
            </button>
            <p id="localAsrStatus" className="section-note" role="status" hidden={!status}>{status}</p>
        </>}
    </>;
}
