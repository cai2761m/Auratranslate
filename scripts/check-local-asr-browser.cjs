// Real Chromium extension -> production background -> loopback HTTP fixture.
// This verifies browser wiring, not model accuracy or YouTube download access.
const {chromium} = require("playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const {randomUUID} = require("node:crypto");
const root = path.resolve(__dirname, "..");
const cache = path.join(root, ".local-asr-data/verification");
fs.mkdirSync(cache, {recursive: true});

async function main() {
    const calls = [], jobs = new Map(), errors = [];
    const realFile = path.join(cache, "real-model.json");
    const cues = fs.existsSync(realFile) ? JSON.parse(fs.readFileSync(realFile, "utf8")).cues
        : [{startMs: 1000, endMs: 3000, sourceText: "Local speech recognition works without YouTube captions."}];
    let hold = false;
    const server = http.createServer(async (request, response) => {
        const reply = (status, data) => { response.writeHead(status, {"Content-Type": "application/json"}); response.end(JSON.stringify(data)); };
        if (request.headers.authorization !== "Bearer browser-local-token") return reply(401, {error: "bad token"});
        calls.push({method: request.method, url: request.url});
        if (request.url === "/health") return reply(200, {service: "auratranslate-local-asr", downloaderReady: true,
            engines: [{id: "faster-whisper", installed: true}]});
        if (request.url === "/jobs" && request.method === "POST") {
            let body = "";
            for await (const data of request) body += data;
            const spec = JSON.parse(body);
            assert.equal(spec.videoId, "abcdefghijk");
            assert.equal(spec.model, "tiny");
            const id = randomUUID().replaceAll("-", "");
            const job = {id, status: "transcribing", progress: 15, message: "正在本地识别音频…"};
            jobs.set(id, job);
            return reply(202, job);
        }
        const job = jobs.get(request.url.split("/").at(-1));
        if (!job) return reply(404, {error: "missing job"});
        if (request.method === "DELETE") job.status = "cancelled";
        else if (!hold) Object.assign(job, {status: "done", progress: 100, cues});
        reply(200, job);
    });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    const temporary = fs.mkdtempSync(path.join(cache, "browser-"));
    const extension = path.join(temporary, "extension");
    fs.mkdirSync(extension);
    for (const directory of ["src", "ui/shared", "options", "popup", "icons"]) {
        fs.cpSync(path.join(root, directory), path.join(extension, directory), {recursive: true});
    }
    const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
    delete manifest.browser_specific_settings;
    delete manifest.background.scripts;
    fs.writeFileSync(path.join(extension, "manifest.json"), JSON.stringify(manifest));
    let context;
    try {
        context = await chromium.launchPersistentContext(path.join(temporary, "profile"), {
            channel: process.env.ASR_BROWSER || "chrome", headless: true,
            ignoreDefaultArgs: ["--disable-extensions"],
            args: ["--enable-unsafe-extension-debugging"],
            viewport: {width: 1280, height: 1000}
        });
        const cdp = await context.browser().newBrowserCDPSession();
        const {id} = await cdp.send("Extensions.loadUnpacked", {path: extension});
        const worker = context.serviceWorkers().find(item => new URL(item.url()).hostname === id) ||
            await context.waitForEvent("serviceworker", {predicate: item => new URL(item.url()).hostname === id, timeout: 15000});
        await worker.evaluate(async base => chrome.storage.local.set({subtitleSource: "local-asr", localAsrUrl: base,
            localAsrToken: "browser-local-token", localAsrEngine: "faster-whisper", localAsrWhisperModel: "tiny",
            llmSentenceSegmentationEnabled: false, subtitleDisplayMode: "original", subtitleEnabled: true}), base);
        const options = await context.newPage();
        options.on("pageerror", error => errors.push(error.message));
        await options.goto(`chrome-extension://${id}/options/options.html#realtime-api`);
        await options.locator("#testLocalAsr").click();
        await options.locator("#localAsrStatus").filter({hasText: "连接成功"}).waitFor();
        await options.screenshot({path: path.join(cache, "settings.png"), fullPage: true});
        await options.setViewportSize({width: 360, height: 800});
        assert.ok(await options.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "settings fit a narrow screen");
        await options.screenshot({path: path.join(cache, "settings-mobile.png"), fullPage: true});
        const page = await context.newPage();
        page.on("pageerror", error => errors.push(error.message));
        let nativeCaptionRequests = 0;
        await page.route("https://www.youtube.com/**", route => {
            if (route.request().url().includes("timedtext") || route.request().url().includes("get_panel")) nativeCaptionRequests++;
            return route.fulfill({contentType: "text/html", body: `<!doctype html><html><head><meta charset="utf-8"><style>
                body{margin:0;font-family:Arial;background:#eee}#movie_player{position:relative;margin:60px auto;width:1000px;height:600px;background:#25262b}
                video{width:100%;height:100%}.ytp-right-controls{position:absolute;bottom:0;right:16px;height:48px;display:flex}.ytp-button{width:48px;height:48px;border:0;background:none}
                </style></head><body><div id="movie_player" class="html5-video-player"><video></video><div class="ytp-right-controls"></div></div></body></html>`});
        });
        await page.goto("https://www.youtube.com/watch?v=abcdefghijk");
        await page.locator(".ytbt-player-button").waitFor();
        assert.equal(calls.filter(call => call.method === "POST").length, 0, "no inference without a click");
        await page.locator(".ytbt-player-button").click();
        await page.locator('[data-action="start-local-asr"]').click();
        await page.locator('[data-action="cancel-local-asr"]').waitFor();
        await page.locator(".ytbt-player-menu [role='status']").filter({hasText: "本地识别完成"}).waitFor();
        await page.screenshot({path: path.join(cache, "player.png")});
        await page.locator('[data-action="transcript"]').first().click();
        await page.locator(".ytbt-cue-source").first().filter({hasText: cues[0].sourceText}).waitFor();
        assert.equal(await page.locator(".ytbt-cue-row").count() > 0, true);
        await page.locator(".ytbt-cue-row").first().click();
        assert.ok(Math.abs(await page.locator("video").evaluate(video => video.currentTime) - cues[0].startMs / 1000) < 0.01);
        await page.locator("video").evaluate(video => { video.playbackRate = 2; });
        await page.screenshot({path: path.join(cache, "transcript.png")});
        await page.reload();
        await page.locator(".ytbt-player-button").click();
        await page.locator(".ytbt-player-menu [role='status']").filter({hasText: "已恢复"}).waitFor();
        assert.equal(calls.filter(call => call.method === "POST").length, 1, "refresh reuses prepared cues");
        hold = true;
        await worker.evaluate(() => chrome.storage.local.set({cacheVersion: "cancel-test"}));
        await page.locator('[data-action="start-local-asr"]').click();
        await page.locator('[data-action="cancel-local-asr"]').waitFor();
        await page.locator('[data-action="cancel-local-asr"]').click();
        await page.locator(".ytbt-player-menu [role='status']").filter({hasText: "已取消"}).waitFor();
        await new Promise(resolve => setTimeout(resolve, 100));
        assert.ok(calls.some(call => call.method === "DELETE"));
        assert.equal(nativeCaptionRequests, 0);
        assert.deepEqual(errors, []);
        console.log(JSON.stringify({ok: true, browser: "real Chromium extension", recognition: "HTTP fixture",
            cueSource: fs.existsSync(realFile) ? "real-model smoke output" : "fixture", nativeCaptionRequests,
            checks: ["settings connection", "explicit start", "progress", "timed cues", "seek", "refresh cache", "cancel"], screenshots: cache}, null, 2));
    } finally {
        if (context) await context.close();
        await new Promise(resolve => server.close(resolve));
        // Only the exact mkdtemp workspace is eligible for recursive cleanup.
        if (path.resolve(temporary).startsWith(path.resolve(cache) + path.sep) && path.basename(temporary).startsWith("browser-")) {
            fs.rmSync(temporary, {recursive: true, force: true, maxRetries: 3});
        }
    }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
