// Full-audio transcription uses the original video timeline. Seeking and
// playback-rate changes need no wall-clock correction or microphone capture.
function localAsrTrackFingerprint(videoId) {
    return "local-asr:" + Core.fingerprintText(JSON.stringify([
        "local-asr-v1", videoId, state.settings.sourceLanguage, state.settings.localAsrEngine,
        state.settings.localAsrUrl, state.settings.cacheVersion,
        state.settings.localAsrEngine === "faster-whisper" ? state.settings.localAsrWhisperModel : ""
    ]));
}

async function setupLocalAsrVideo(videoId) {
    if (!videoId) return;
    const fingerprint = localAsrTrackFingerprint(videoId);
    if (videoId === state.videoId && fingerprint === state.trackFingerprint && state.localAsr) return;
    resetVideoState(videoId, null, fingerprint);
    const token = state.loadingToken;
    state.localAsr = {running: false, jobId: "", token, timer: null, status: "", cancelled: false};
    setLocalAsrStatus("点击播放器 AuraTranslate 菜单中的“生成本地字幕”开始识别。");
    try {
        if (await restorePreparedCaptionCues(videoId, fingerprint, token) && isCurrentCaptionLoad(videoId, fingerprint, token)) {
            setLocalAsrStatus(`已恢复 ${state.cues.length} 条本地语音字幕。`);
        }
    } catch (error) {
        if (isCurrentCaptionLoad(videoId, fingerprint, token)) setLocalAsrStatus(`字幕缓存读取失败，可重新识别：${error.message}`);
    }
}

function setLocalAsrStatus(text) {
    if (state.localAsr) state.localAsr.status = text;
    setStatus(text);
    if (typeof renderPlayerTools === "function") renderPlayerTools();
}

function localAsrMessage(action, values, config) {
    return Core.sendRuntimeMessage(chrome.runtime, {type: "LOCAL_ASR", action, ...values, ...(config ? {config} : {})}, 20000);
}

function stopLocalAsr() {
    const session = state.localAsr;
    if (!session) return;
    session.cancelled = true;
    session.running = false;
    clearTimeout(session.timer);
    if (session.wake) session.wake();
    if (session.jobId) localAsrMessage("cancel", {jobId: session.jobId}, session.connection).catch(() => {});
    state.localAsr = null;
}

function cancelLocalAsr() {
    stopLocalAsr();
    state.loadingToken += 1;
    state.captionLoadPromise = null;
    state.localAsr = {running: false, jobId: "", token: state.loadingToken, status: "", cancelled: false};
    setLocalAsrStatus("已取消本地识别，可点击重新开始。");
}

async function startLocalAsr() {
    if (IS_DRIVE_PLAYER || state.settings.subtitleSource !== "local-asr") return;
    if (!state.settings.subtitleEnabled) throw new Error("请先打开视频字幕。");
    const videoId = getUrlVideoId() || state.videoId;
    await setupLocalAsrVideo(videoId);
    if (!state.localAsr || state.localAsr.running) return;
    const session = state.localAsr;
    session.connection = {url: state.settings.localAsrUrl, token: state.settings.localAsrToken};
    const fingerprint = state.trackFingerprint, token = state.loadingToken;
    const current = () => !session.cancelled && state.localAsr === session && state.settings.subtitleEnabled &&
        state.settings.subtitleSource === "local-asr" && isCurrentCaptionLoad(videoId, fingerprint, token);
    session.running = true;
    setLocalAsrStatus("正在连接本地识别服务…");
    const operation = (async () => {
        try {
            let result = await localAsrMessage("start", {videoId});
            if (!result || !result.ok) throw new Error(result && result.error || "本地识别任务启动失败。");
            session.jobId = result.job.id;
            if (!current()) {
                await localAsrMessage("cancel", {jobId: session.jobId}, session.connection).catch(() => {});
                return;
            }
            const deadline = Date.now() + 2 * 60 * 60 * 1000;
            while (current()) {
                const job = result.job;
                if (job.status === "error") throw new Error(job.error || "本地识别失败。");
                if (job.status === "cancelled") throw new Error("本地识别已取消。");
                if (job.status === "done") {
                    await prepareCaptionCues(job.cues, videoId, fingerprint, token, "本地语音识别");
                    if (current()) setLocalAsrStatus(`本地识别完成：${job.cues.length} 条字幕${job.cached ? "（服务缓存）" : ""}。`);
                    return;
                }
                const progress = Number.isFinite(job.progress) ? ` ${Math.round(job.progress)}%` : "";
                setLocalAsrStatus((job.message || "正在本地识别音频…") + progress);
                if (Date.now() > deadline) throw new Error("识别等待超过两小时，请取消后检查本地服务。");
                await new Promise((resolve) => {
                    session.wake = resolve;
                    session.timer = setTimeout(resolve, 1500);
                });
                session.wake = null;
                if (!current()) return;
                result = await localAsrMessage("status", {jobId: session.jobId}, session.connection);
                if (!result || !result.ok) throw new Error(result && result.error || "无法读取本地识别进度。");
            }
        } catch (error) {
            if (current()) {
                if (session.jobId) localAsrMessage("cancel", {jobId: session.jobId}, session.connection).catch(() => {});
                setLocalAsrStatus(`本地识别失败：${error.message || error}。可点击重试。`);
            }
        } finally {
            session.running = false;
            session.jobId = "";
            if (state.captionLoadPromise === operation) state.captionLoadPromise = null;
            if (typeof renderPlayerTools === "function") renderPlayerTools();
        }
    })();
    state.captionLoadPromise = operation;
    return operation;
}

if (typeof window.addEventListener === "function") window.addEventListener("pagehide", stopLocalAsr);
