const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const {loadBackground} = require("../scripts/extension-scripts.cjs");

const release = (tag_name = "v0.3.18", extra = {}) => ({tag_name, body: "修复翻译问题", ...extra});
const response = (data = release(), status = 200) => ({ok: status === 200, status, json: async () => data});

function fixture({storage = {}, fetch = async () => response(), mode = "worker", version = "0.3.2"} = {}) {
    const listeners = {}, timers = new Map(), alarms = [], badges = [], requests = [];
    let receiver;
    const context = vm.createContext({
        AbortController, URL, encodeURIComponent, decodeURIComponent,
        setTimeout(callback, ms) { const id = {}; timers.set(id, {callback, ms}); return id; },
        clearTimeout(id) { timers.delete(id); },
        fetch(url, options) { requests.push({url, options}); return fetch(url, options); },
        chrome: {
            runtime: {
                getManifest: () => ({version}),
                getURL: (path) => `chrome-extension://aura/${path}`,
                onMessage: {addListener(fn) { receiver = fn; }},
                onStartup: {addListener(fn) { listeners.startup = fn; }},
                onInstalled: {addListener(fn) { listeners.installed = fn; }},
            },
            alarms: {
                onAlarm: {addListener(fn) { listeners.alarm = fn; }},
                get(_name, done) { done(undefined); },
                create(name, options) { alarms.push({name, ...options}); },
            },
            action: {
                async setBadgeText({text}) { badges.push(text); },
                async setBadgeBackgroundColor() {},
            },
            storage: {local: {
                get(defaults, done) { done({...defaults, ...structuredClone(storage)}); },
                set(values, done) { Object.assign(storage, structuredClone(values)); done(); },
            }},
        },
    });
    loadBackground(context, mode);
    return {context, storage, listeners, timers, alarms, badges, requests, receiver,
        send: (message) => new Promise((resolve) => {
            assert.equal(receiver(message, {url: "chrome-extension://aura/options/options.html"}, resolve), true);
        }),
    };
}

test("numeric release comparison handles multi-digit and four-part extension versions", () => {
    const {context: c} = fixture();
    assert.equal(c.isNewerUpdateVersion("v0.3.18", "0.3.2"), true);
    assert.equal(c.isNewerUpdateVersion("0.3.2", "0.3.18"), false);
    assert.equal(c.isNewerUpdateVersion("v0.3.2", "0.3.2.0"), false);
    assert.equal(c.isNewerUpdateVersion("V0.3.2.1", "0.3.2"), true);
    assert.equal(c.isNewerUpdateVersion("v1.0.0-beta", "0.3.2"), false);
    assert.equal(c.isNewerUpdateVersion("bad", "0.3.2"), false);
});

for (const mode of ["worker", "event-page"]) {
    test(`${mode} discovers a release, caches checks across restarts, dismisses only that version`, async () => {
        const f = fixture({mode, fetch: async () => response(release("v0.3.18", {html_url: "https://untrusted.invalid"}))});
        const result = await f.send({type: "UPDATE_CHECK"});
        assert.equal(result.available, true);
        assert.equal(result.currentVersion, "0.3.2");
        assert.equal(result.release.url, "https://github.com/cai2761m/auratranslate/releases/tag/v0.3.18");
        assert.equal(result.release.notes, "修复翻译问题");
        assert.equal(f.requests[0].options.credentials, "omit");
        assert.equal(f.badges.at(-1), "NEW");
        assert.equal(f.timers.size, 0);
        const restarted = fixture({mode, storage: f.storage});
        await restarted.send({type: "UPDATE_CHECK"});
        assert.equal(restarted.requests.length, 0);
        await f.send({type: "UPDATE_DISMISS", version: "0.3.17"});
        assert.equal((await f.send({type: "UPDATE_STATUS"})).dismissed, false);
        assert.equal((await f.send({type: "UPDATE_DISMISS", version: "0.3.18"})).dismissed, true);
        const next = fixture({mode, storage: f.storage, fetch: async () => response(release("v0.3.19"))});
        assert.equal((await next.send({type: "UPDATE_CHECK", force: true})).dismissed, false);
        assert.equal(next.requests.length, 1);
        assert.equal(next.storage.auraUpdateDismissedVersion, "0.3.18");
    });
}

test("installed/current and older releases clear the update badge", async () => {
    for (const version of ["0.3.18", "0.3.19"]) {
        const f = fixture({version});
        assert.equal((await f.send({type: "UPDATE_CHECK"})).available, false);
        assert.equal(f.badges.at(-1), "");
    }
});

test("drafts, prereleases and repositories with no release do not trigger prompts", async () => {
    for (const value of [response(release("v1.0.0-beta", {prerelease: true})), response(release("v1.0.0", {draft: true})), response({}, 404)]) {
        const f = fixture({fetch: async () => value});
        const result = await f.send({type: "UPDATE_CHECK"});
        assert.equal(result.available, false);
        assert.equal(result.error, "");
        assert.ok(result.checkedAt);
    }
});

test("failed checks preserve known releases and throttle retries; manual checks bypass throttling", async () => {
    let current = response();
    const f = fixture({fetch: async () => current});
    await f.send({type: "UPDATE_CHECK"});
    current = response({}, 500);
    const failed = await f.send({type: "UPDATE_CHECK", force: true});
    assert.equal(failed.available, true);
    assert.match(failed.error, /HTTP 500/);
    await f.send({type: "UPDATE_CHECK"});
    assert.equal(f.requests.length, 2);
    current = response(release("v0.3.19"));
    assert.equal((await f.send({type: "UPDATE_CHECK", force: true})).error, "");
    assert.equal(f.requests.length, 3);
    current = response({});
    assert.match((await f.send({type: "UPDATE_CHECK", force: true})).error, /无效/);
    assert.equal(f.storage.auraUpdateCheck.release.version, "0.3.19");
});

test("concurrent checks share a request; timeout covers a stalled response body", async () => {
    let bodyStarted = false;
    const f = fixture({fetch: async (_url, {signal}) => ({ok: true, status: 200,
        json() {
            bodyStarted = true;
            return new Promise((resolve, reject) => signal.addEventListener("abort", () => reject(new Error("aborted"))));
        },
    })});
    const first = f.send({type: "UPDATE_CHECK"}), second = f.send({type: "UPDATE_CHECK", force: true});
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(bodyStarted, true);
    assert.equal(f.requests.length, 1);
    const timer = [...f.timers.values()][0];
    assert.equal(timer.ms, 15000);
    timer.callback();
    const results = await Promise.all([first, second]);
    assert.match(results[0].error, /超时/);
    assert.match(results[1].error, /超时/);
    assert.equal(f.timers.size, 0);
});

test("REST rate limits fall back to the public stable release redirect without downloading HTML", async () => {
    for (const status of [403, 429]) {
        const f = fixture({fetch: async (_url, options) => options.method === "HEAD"
            ? {...response(), url: "https://github.com/cai2761m/auratranslate/releases/tag/v0.3.18"}
            : response({}, status)});
        const result = await f.send({type: "UPDATE_CHECK"});
        assert.equal(result.error, "");
        assert.equal(result.available, true);
        assert.equal(result.release.version, "0.3.18");
        assert.equal(result.release.notes, "");
        assert.equal(f.requests.length, 2);
        assert.equal(f.requests[1].options.method, "HEAD");
        assert.equal(f.requests[1].options.credentials, "omit");
        assert.equal(f.requests[0].options.signal, f.requests[1].options.signal);
    }
});

test("release redirect fallback rejects foreign pages, preview tags and failed responses", async () => {
    for (const fallback of [
        {...response(), url: "https://untrusted.invalid/cai2761m/auratranslate/releases/tag/v1.0.0"},
        {...response(), url: "https://github.com/other/project/releases/tag/v1.0.0"},
        {...response(), url: "https://github.com/cai2761m/auratranslate/releases/tag/v1.0.0-beta"},
        response({}, 429),
    ]) {
        const f = fixture({fetch: async (_url, options) => options.method === "HEAD" ? fallback : response({}, 403)});
        const result = await f.send({type: "UPDATE_CHECK"});
        assert.equal(result.available, false);
        assert.ok(result.error);
        assert.equal(f.timers.size, 0);
    }
});

test("alarms are restored and checks run on install/startup, but reject webpage requests", async () => {
    const f = fixture();
    assert.equal(f.requests.length, 0);
    assert.equal(f.alarms.length, 1);
    assert.equal(f.alarms[0].periodInMinutes, 60);
    assert.equal(f.receiver({type: "UPDATE_CHECK", force: true}, {url: "https://example.test"}, () => assert.fail()), false);
    f.listeners.alarm({name: "other"});
    assert.equal(f.requests.length, 0);
    f.listeners.alarm({name: "aura-check-updates"});
    f.listeners.startup();
    f.listeners.installed();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(f.requests.length, 1);
});
