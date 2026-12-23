const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const {JSDOM} = require("jsdom");
const Core = require("../src/shared.js");
const {mount, setValue, click, settle} = require("../scripts/ui-test-helpers.cjs");
const read = file => fs.readFileSync(path.join(__dirname, "..", file), "utf8");
const tick = () => new Promise(resolve => setImmediate(resolve));
const jobId = "a".repeat(32);
const rawCues = [{id: "x", startMs: 1000, endMs: 3000, sourceText: "Hello world."}];

function content(t, send, stored = {}) {
    const dom = new JSDOM('<div id="movie_player" class="html5-video-player"><video></video><div class="ytp-right-controls"></div></div>',
        {url: "https://www.youtube.com/watch?v=abcdefghijk", runScripts: "outside-only", pretendToBeVisual: true});
    const win = dom.window, calls = [], settings = {subtitleSource: "local-asr", localAsrToken: "local-token", localAsrEngine: "parakeet", ...stored};
    win.YTBTCore = Core;
    const listeners = [];
    win.chrome = {runtime: {getURL: file => `chrome-extension://test/${file}`, sendMessage(message, done) {
        calls.push(message);
        if (message.type === "LOCAL_ASR") send(message, done);
        else done({ok: true, items: []});
    }}, storage: {local: {
        get(defaults, done) { done(defaults == null ? {...settings} : {...defaults, ...settings}); },
        set(values, done) { Object.assign(settings, values); done(); },
        remove(keys, done) { for (const key of keys) delete settings[key]; done(); }
    }, onChanged: {addListener(fn) { listeners.push(fn); }}}};
    win.fetch = () => { throw new Error("Native caption transport must not run"); };
    const manifest = JSON.parse(read("manifest.json"));
    for (const file of manifest.content_scripts[0].js.filter(file => file.startsWith("src/content-") || file.startsWith("src/ui/"))) {
        vm.runInContext(read(file).split("// --- Bootstrap ---")[0], dom.getInternalVMContext(), {filename: file});
    }
    win.state.settings = win.normalizeSettings({...Core.DEFAULT_SETTINGS, ...settings, llmSentenceSegmentationEnabled: false});
    win.scheduleTranslations = () => {};
    win.bindStorageChanges();
    t.after(() => { win.stopLocalAsr(); dom.window.close(); });
    return {win, calls, settings, listeners};
}

test("videos without captions wait for a click, then reuse timed ASR in the existing cue pipeline", async t => {
    const f = content(t, (_message, done) => done({ok: true, job: {id: jobId, status: "done", cues: rawCues}}));
    await f.win.handlePlayerResponse({videoId: "abcdefghijk", captionTracks: []});
    assert.equal(f.calls.length, 0);
    f.win.updatePlayerControls();
    assert.equal(f.win.document.querySelector('[data-action="start-local-asr"]').textContent, "生成本地字幕");
    await f.win.startLocalAsr();
    assert.equal(f.calls.filter(m => m.action === "start").length, 1);
    assert.equal(f.win.state.cues[0].sourceText, "Hello world.");
    assert.equal(f.win.state.cues[0].startMs, 1000);
    assert.equal(f.win.state.localAsr.running, false);
    assert.match(f.win.state.localAsr.status, /完成/);
});

test("late recognition after navigation is cancelled and cannot replace the next video", async t => {
    let finish;
    const f = content(t, (message, done) => {
        if (message.action === "start") finish = done;
        else done({ok: true});
    });
    await f.win.handlePlayerResponse({videoId: "abcdefghijk"});
    const pending = f.win.startLocalAsr();
    await tick();
    f.win.history.replaceState({}, "", "?v=lmnopqrstuv");
    await f.win.handlePlayerResponse({videoId: "lmnopqrstuv"});
    finish({ok: true, job: {id: jobId, status: "done", cues: rawCues}});
    await pending;
    assert.equal(f.win.state.videoId, "lmnopqrstuv");
    assert.equal(f.win.state.cues.length, 0);
    assert.ok(f.calls.some(m => m.action === "cancel" && m.jobId === jobId));
});

test("cancel wakes polling immediately and a failed request can be retried", async t => {
    let response = {ok: true, job: {id: jobId, status: "transcribing", message: "Working"}};
    const f = content(t, (_message, done) => done(response));
    await f.win.setupLocalAsrVideo("abcdefghijk");
    const pending = f.win.startLocalAsr();
    await tick();
    f.win.cancelLocalAsr();
    await pending;
    assert.equal(f.win.state.localAsr.running, false);
    assert.equal(f.calls.filter(m => m.action === "status").length, 0);
    response = {ok: false, error: "service offline"};
    await f.win.startLocalAsr();
    assert.match(f.win.state.localAsr.status, /service offline/);
    response = {ok: true, job: {id: jobId, status: "done", cues: rawCues}};
    await f.win.startLocalAsr();
    assert.equal(f.win.state.cues.length, 1);
});

test("ASR prepared caches are isolated from platform captions and other engines", async t => {
    const f = content(t, (_m, done) => done({ok: true, job: {id: jobId, status: "done", cues: rawCues}}));
    await f.win.setupLocalAsrVideo("abcdefghijk");
    const first = f.win.preparedCaptionCacheKey("abcdefghijk", f.win.state.trackFingerprint);
    await f.win.startLocalAsr();
    f.win.state.settings.localAsrEngine = "qwen3-asr";
    await f.win.setupLocalAsrVideo("abcdefghijk");
    assert.equal(f.win.state.cues.length, 0);
    assert.notEqual(f.win.preparedCaptionCacheKey("abcdefghijk", f.win.state.trackFingerprint), first);
    f.win.state.settings.localAsrEngine = "parakeet";
    await f.win.setupLocalAsrVideo("abcdefghijk");
    assert.equal(f.win.state.cues.length, 1, "same engine restores its saved transcription");
    assert.equal(f.calls.filter(m => m.action === "start").length, 1);
    f.win.state.settings.subtitleSource = "youtube";
    assert.notEqual(f.win.preparedCaptionCacheKey("abcdefghijk", "native"), first);
    f.win.state.settings.subtitleSource = "local-asr";
    f.win.state.settings.localAsrEngine = "faster-whisper";
    f.win.state.settings.localAsrWhisperModel = "tiny";
    const tiny = f.win.localAsrTrackFingerprint("abcdefghijk");
    f.win.state.settings.localAsrWhisperModel = "large-v3";
    assert.notEqual(f.win.localAsrTrackFingerprint("abcdefghijk"), tiny);
});

test("disabling and re-enabling subtitles leaves the local start action usable", async t => {
    const f = content(t, (_m, done) => done({ok: true, job: {id: jobId, status: "done", cues: rawCues}}));
    await f.win.handlePlayerResponse({videoId: "abcdefghijk"});
    const listener = f.listeners[0];
    listener({subtitleEnabled: {newValue: false}}, "local");
    assert.equal(f.win.state.localAsr, null);
    listener({subtitleEnabled: {newValue: true}}, "local");
    await tick();
    await f.win.startLocalAsr();
    assert.equal(f.win.state.cues.length, 1);
});

function background(fetchImpl, settings = {}) {
    const context = vm.createContext({URL, AbortController, setTimeout, clearTimeout, TypeError, Core,
        fetch: fetchImpl, storageGet: async defaults => ({...defaults, subtitleSource: "local-asr", localAsrToken: "asr-only", ...settings}),
        chrome: {runtime: {getURL: file => `chrome-extension://test/${file}`}}});
    vm.runInContext(read("src/background-asr.js"), context);
    return context;
}
const sender = {url: "https://www.youtube.com/watch?v=abcdefghijk"};
const jsonResponse = (value, status = 200) => ({ok: status < 400, status, text: async () => JSON.stringify(value)});

test("background sends only local recognition config and validates the completed timeline", async () => {
    const calls = [];
    const b = background(async (url, options) => {
        calls.push({url, options});
        return jsonResponse({id: jobId, status: "done", cues: rawCues});
    }, {translationApiKey: "never-send-this"});
    const result = await b.handleLocalAsr({action: "start", videoId: "abcdefghijk"}, sender);
    assert.equal(result.job.cues[0].startMs, 1000);
    assert.equal(calls[0].url, "http://127.0.0.1:8765/jobs");
    assert.equal(calls[0].options.headers.Authorization, "Bearer asr-only");
    assert.ok(!JSON.stringify(calls).includes("never-send-this"));
    assert.throws(() => b.validateLocalAsrCues([{startMs: 4, endMs: 1, sourceText: "bad"}]), /时间戳/);
    assert.throws(() => b.validateLocalAsrCues([{startMs: 3, endMs: 5, sourceText: "a"}, {startMs: 1, endMs: 2, sourceText: "b"}]), /时间戳/);
});

test("background rejects remote URLs, untrusted pages and missing credentials before fetch", async () => {
    const b = background(() => { throw new Error("fetch must not run"); });
    for (const url of ["https://127.0.0.1:8765", "http://evil.test", "http://localhost@evil.test", "http://127.0.0.1/a", "http://127.0.0.1?x=1"]) {
        assert.throws(() => b.localAsrEndpoint(url), /本机/);
    }
    await assert.rejects(b.handleLocalAsr({action: "health"}, {url: "https://evil.test"}), /当前页面/);
    await assert.rejects(b.handleLocalAsr({action: "start", videoId: "../../"}, sender), /有效/);
    await assert.rejects(background(() => {}, {localAsrToken: ""}).handleLocalAsr({action: "health"}, sender), /令牌/);
});

test("settings persist the source and engine, and test connectivity only after a click", async t => {
    const calls = [], stored = {};
    const chrome = {runtime: {sendMessage(message, done) {
        if (message.type.startsWith("UPDATE_")) return done({ok: true, available: false});
        calls.push(message);
        done({ok: true, service: "auratranslate-local-asr", downloaderReady: true, engines: [{id: "qwen3-asr", installed: true}]});
    }}, storage: {local: {
        get(defaults, done) { done({...defaults, ...stored}); },
        set(values, done) { Object.assign(stored, values); done(); }, remove(_keys, done) { done(); }
    }}};
    const page = await mount(t, "options", {chrome, hash: "#realtime-api"});
    setValue(page.field("subtitleSource"), "local-asr");
    setValue(page.field("localAsrEngine"), "qwen3-asr");
    setValue(page.field("localAsrToken"), "local-token");
    await page.save();
    assert.equal(stored.subtitleSource, "local-asr");
    assert.equal(stored.localAsrEngine, "qwen3-asr");
    assert.equal(calls.length, 0);
    click(page.field("testLocalAsr"));
    await settle(page.window);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].config.token, "local-token");
    assert.match(page.field("localAsrStatus").textContent, /连接成功/);
});
