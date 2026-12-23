// Recognition has its own local service; translation credentials stay with
// their existing provider. Only extension pages and YouTube may call it.
function isAsrExtensionSender(sender) {
    return Boolean(sender.url && sender.url.startsWith(chrome.runtime.getURL("")));
}

function localAsrEndpoint(value) {
    const url = new URL(String(value || "http://127.0.0.1:8765"));
    if (url.protocol !== "http:" || !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
        url.username || url.password || url.search || url.hash || !["", "/"].includes(url.pathname)) {
        throw new Error("本地服务地址必须是本机 HTTP 地址，例如 http://127.0.0.1:8765。");
    }
    return url.origin;
}

function validateLocalAsrCues(cues) {
    if (!Array.isArray(cues) || !cues.length || cues.length > 100000) throw new Error("识别服务没有返回有效字幕。");
    let previousStart = -1;
    return cues.map((cue, index) => {
        const {startMs, endMs} = cue || {};
        const text = Core.normalizeSubtitleText(cue && cue.sourceText);
        if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || startMs < 0 ||
            endMs <= startMs || startMs < previousStart || endMs > 86400000 || !text || text.length > 10000) {
            throw new Error("识别字幕的文字或时间戳无效。");
        }
        previousStart = startMs;
        return {id: `asr:${index}`, startMs, endMs, sourceText: text};
    });
}

async function handleLocalAsr(message, sender) {
    const extensionSender = isAsrExtensionSender(sender);
    let youtubeSender = false;
    try {
        const url = new URL(sender.url || "");
        youtubeSender = url.protocol === "https:" && ["www.youtube.com", "m.youtube.com"].includes(url.hostname);
    } catch (_) { /* An absent sender URL is not trusted. */ }
    if (!extensionSender && !youtubeSender) throw new Error("当前页面不能调用本地识别服务。");
    const settings = await storageGet(Core.DEFAULT_SETTINGS);
    const config = message.config && ((extensionSender && message.action === "health") || ["status", "cancel"].includes(message.action))
        ? message.config : {url: settings.localAsrUrl, token: settings.localAsrToken};
    const base = localAsrEndpoint(config.url);
    const token = String(config.token || "").trim();
    if (!token || /[\r\n]/.test(token)) throw new Error("请先在实时字幕设置中填写本地服务的访问令牌。");
    let route, method = "GET", body;
    if (message.action === "health") route = "/health";
    else if (message.action === "start") {
        if (settings.subtitleSource !== "local-asr" || !settings.subtitleEnabled) throw new Error("请先启用本地语音字幕。");
        if (!/^[A-Za-z0-9_-]{11}$/.test(message.videoId || "")) throw new Error("当前不是有效的 YouTube 视频。");
        route = "/jobs";
        method = "POST";
        body = JSON.stringify({videoId: message.videoId, engine: settings.localAsrEngine,
            language: settings.sourceLanguage, cacheVersion: settings.cacheVersion,
            ...(settings.localAsrEngine === "faster-whisper" ? {model: settings.localAsrWhisperModel} : {})});
    } else if (["status", "cancel"].includes(message.action) && /^[a-f0-9]{32}$/.test(message.jobId || "")) {
        route = `/jobs/${message.jobId}`;
        if (message.action === "cancel") method = "DELETE";
    } else throw new Error("未知的本地识别操作。");
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    try {
        const response = await fetch(base + route, {method, body, signal: controller.signal,
            headers: {Authorization: `Bearer ${token}`, "Content-Type": "application/json"},
            credentials: "omit", redirect: "error", cache: "no-store"});
        const text = await response.text();
        if (text.length > 12000000) throw new Error("识别服务响应过大。");
        if (response.status === 401) throw new Error("本地服务访问令牌不正确，请重新复制服务窗口中的令牌。");
        let result;
        try { result = JSON.parse(text); } catch (_) { throw new Error("本地服务没有返回 JSON，请检查端口和服务版本。"); }
        if (!response.ok) throw new Error(result.error || `本地服务请求失败（HTTP ${response.status}）。`);
        if (message.action === "health") return {ok: true, service: result.service, engines: result.engines,
            downloaderReady: Boolean(result.downloaderReady), device: result.device};
        const job = {id: result.id, status: result.status, progress: result.progress,
            message: String(result.message || "").slice(0, 500), error: String(result.error || "").slice(0, 1000),
            model: String(result.model || "").slice(0, 200), cached: Boolean(result.cached)};
        if (!/^[a-f0-9]{32}$/.test(job.id || "") ||
            !["queued", "downloading", "loading", "transcribing", "done", "error", "cancelled"].includes(job.status)) {
            throw new Error("本地识别服务版本不兼容：任务格式无效。");
        }
        if (job.status === "done") job.cues = validateLocalAsrCues(result.cues);
        return {ok: true, job};
    } catch (error) {
        if (error.name === "AbortError") throw new Error("本地服务连接超时，请检查识别服务是否仍在运行。");
        if (error instanceof TypeError) throw new Error("无法连接本地识别服务，请先启动 local-asr 服务并测试连接。");
        throw error;
    } finally { clearTimeout(timeout); }
}
