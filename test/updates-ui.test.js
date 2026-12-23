const test = require("node:test");
const assert = require("node:assert/strict");
const {mount, click, dispatch, settle} = require("../scripts/ui-test-helpers.cjs");

function fixture(initial = {}) {
    const messages = [], opened = [], listeners = new Set(), storage = {};
    const status = {ok: true, currentVersion: "0.3.2", available: true, dismissed: false,
        checkedAt: Date.now(), error: "", release: {version: "0.3.18",
            url: "https://github.com/cai2761m/auratranslate/releases/tag/v0.3.18",
            notes: "修复翻译问题\n<script>alert('unsafe')</script>"}, ...initial};
    let manual, failOpen = false;
    const chrome = {
        runtime: {
            getManifest: () => ({version: "0.3.2"}),
            sendMessage(message, done) {
                messages.push(message);
                if (manual && message.force) return manual(done);
                if (message.type === "UPDATE_DISMISS") status.dismissed = true;
                done({...status});
            },
        },
        tabs: {
            query(_query, done) { done([{id: 1, url: "https://example.test/"}]); },
            sendMessage(_id, _message, _options, done) { done({ok: true, mode: "idle"}); },
            create({url}, done) {
                if (failOpen) chrome.runtime.lastError = {message: "无法打开发布页面"};
                else opened.push(url);
                done();
                delete chrome.runtime.lastError;
            },
        },
        storage: {
            local: {
                get(defaults, done) { done({...defaults, ...storage}); },
                set(values, done) { Object.assign(storage, values); done(); },
                remove(_keys, done) { done(); },
            },
            onChanged: {addListener(fn) { listeners.add(fn); }, removeListener(fn) { listeners.delete(fn); }},
        },
    };
    return {chrome, messages, opened, status, listeners,
        manual: (fn) => { manual = fn; }, failOpen: () => { failOpen = true; }};
}

for (const name of ["popup", "options"]) {
    test(`${name} automatically prompts, traps focus, escapes notes and remembers dismissal`, async (t) => {
        const f = fixture();
        const page = await mount(t, name, {chrome: f.chrome});
        assert.match(page.field("update-dialog-title").textContent, /0\.3\.18/);
        assert.equal(page.document.activeElement.id, "update-later");
        assert.equal(page.$(".update-notes script"), null);
        assert.match(page.$(".update-notes").textContent, /<script>/);
        const background = name === "popup" ? page.$("main") : page.field("settings-form");
        assert.equal(background.hasAttribute("inert"), true);
        dispatch(page.field("update-later"), new page.window.KeyboardEvent("keydown", {key: "Tab", shiftKey: true, bubbles: true, cancelable: true}));
        assert.equal(page.document.activeElement.id, "update-download");
        dispatch(page.field("update-download"), new page.window.KeyboardEvent("keydown", {key: "Escape", bubbles: true, cancelable: true}));
        await settle(page.window);
        assert.equal(page.field("update-dialog"), null);
        assert.equal(background.hasAttribute("inert"), false);
        assert.equal(f.messages.at(-1).type, "UPDATE_DISMISS");
        assert.equal(f.messages.at(-1).version, "0.3.18");
        assert.equal(f.status.dismissed, true);
        assert.equal(f.opened.length, 0);
    });

    test(`${name} opens the release page and keeps the dialog usable when opening fails`, async (t) => {
        const f = fixture();
        const page = await mount(t, name, {chrome: f.chrome});
        click(page.field("update-download"));
        await settle(page.window);
        assert.deepEqual(f.opened, [f.status.release.url]);
        assert.equal(page.field("update-dialog"), null);
        if (name === "popup") click(page.$(".update-chip"));
        else click(page.field("check-updates"));
        await settle(page.window);
        assert.ok(page.field("update-dialog"));
        f.failOpen();
        click(page.field("update-download"));
        await settle(page.window);
        assert.match(page.$("#update-dialog [role='status']").textContent, /无法打开/);
        assert.ok(page.field("update-later"));
    });
}

test("dismissed releases stay quiet; manual checks report latest, failure and recovery", async (t) => {
    const f = fixture({dismissed: true});
    const page = await mount(t, "options", {chrome: f.chrome, hash: "#general-settings"});
    assert.equal(page.field("update-dialog"), null);
    let finish;
    f.manual((done) => { finish = done; });
    click(page.field("check-updates"));
    assert.equal(page.field("check-updates").disabled, true);
    assert.match(page.field("update-status").textContent, /正在检查/);
    finish({...f.status, error: "检查更新超时，请稍后重试。"});
    await settle(page.window);
    assert.match(page.field("update-status").textContent, /超时/);
    assert.equal(page.field("check-updates").disabled, false);
    assert.equal(page.field("update-dialog"), null);
    click(page.field("check-updates"));
    finish({...f.status, available: false, release: null});
    await settle(page.window);
    assert.match(page.field("update-status").textContent, /最新版本/);
    click(page.field("check-updates"));
    finish({...f.status, error: ""});
    await settle(page.window);
    assert.ok(page.field("update-dialog"), "manual checks can show an already dismissed release");
    assert.equal(f.messages.filter((message) => message.force).length, 3);
});

test("an update waits until the existing settings dialog closes", async (t) => {
    const f = fixture({available: false});
    const page = await mount(t, "options", {chrome: f.chrome});
    click(page.field("add-service"));
    f.status.available = true;
    for (const listener of f.listeners) listener({auraUpdateCheck: {}}, "local");
    await settle(page.window);
    assert.equal(page.field("update-dialog"), null);
    dispatch(page.field("service-dialog"), new page.window.KeyboardEvent("keydown", {key: "Escape", bubbles: true, cancelable: true}));
    await settle(page.window);
    assert.ok(page.field("update-dialog"));
    assert.equal(page.document.activeElement.id, "update-later");
    assert.equal(page.field("settings-form").hasAttribute("inert"), true);
    page.window.__ui.flushSync(() => page.window.__ui.unmount());
    assert.equal(f.listeners.size, 0);
});
