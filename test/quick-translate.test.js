const test = require("node:test");
const assert = require("node:assert/strict");
const Core = require("../src/shared.js");
const {mount, click, setValue, dispatch, settle} = require("../scripts/ui-test-helpers.cjs");
const {vocabularyFixture} = require("../scripts/vocabulary-test-helpers.cjs");

const sender = {url: "https://extension.test/popup/popup.html"};
const message = {type: "QUICK_TRANSLATE", sourceText: "bank", service: "ai", serviceId: "provider",
    modelId: "model", sourceLanguage: "en", targetLanguage: "zh-CN"};
const fixture = (options = {}) => vocabularyFixture({sender, ...options});
const waitFor = async predicate => {
    for (let i = 0; i < 100 && !predicate(); i++) await new Promise(resolve => setTimeout(resolve, 10));
    assert.ok(predicate());
};

for (const mode of ["worker", "event-page"]) test(`${mode}: quick translation isolates temporary choices, context and cache`, async () => {
    const f = fixture({mode, storage: {immersiveTranslationService: "google-free", immersiveSourceLanguage: "fr",
        immersiveTargetLanguage: "ja"}});
    const result = await f.send({...message, sourceUrl: "https://example.org", contextText: "river bank",
        sourceTitle: "River", baseUrl: "https://other.test", apiKey: "other"});
    assert.equal(result.translatedText, "银行");
    assert.equal(result.sourceUrl, "");
    assert.equal(result.sourceTitle, "");
    assert.equal(result.contextText, "");
    assert.equal(result.sourceLanguage, "en");
    assert.equal(result.targetLanguage, "zh-CN");
    assert.equal(result.wordDetails.phonetic, "/bæŋk/");
    assert.match(f.requests[0].url, /^https:\/\/provider.test\//);
    assert.equal((await f.send(message)).cached, true);
    assert.equal(f.requests.length, 1);
    assert.equal((await f.send({...message, targetLanguage: "pt"})).targetLanguage, "pt");
    assert.match(f.requests[1].options.body, /Portuguese/);
    assert.equal(f.data.immersiveSourceLanguage, "fr");
    assert.equal(f.data.immersiveTargetLanguage, "ja");
    assert.equal(f.data.immersiveTranslationService, "google-free");
});

test("unknown IDs, invalid languages, oversized text and content script senders never start quick requests", async () => {
    const f = fixture();
    for (const patch of [{serviceId: "missing"}, {modelId: "unknown"}, {service: "other"}, {sourceText: ""},
        {sourceLanguage: "xx"}, {targetLanguage: "auto"}, {targetLanguage: "en"},
        {sourceText: "x".repeat(Core.SELECTION_MAX_CHARS + 1)}]) {
        assert.equal((await f.send({...message, ...patch})).ok, false);
    }
    assert.equal(f.requests.length, 0);
    const web = vocabularyFixture();
    assert.equal(await web.send(message), undefined);
    assert.equal(web.requests.length, 0);
});

test("temporary Google selection works with no AI provider", async () => {
    const f = fixture({storage: {translationServices: []}, fetch: async () => ({
        ok: true, text: async () => JSON.stringify([[["你好", "hello there"]]])
    })});
    const result = await f.send({...message, service: "google-free", sourceText: "hello there"});
    assert.equal(result.translatedText, "你好");
    assert.match(f.requests[0].url, /^https:\/\/translate.googleapis.com\//);
    assert.equal(f.requests.length, 1);
    assert.equal(f.data.immersiveTranslationService, undefined);
});

async function popup(t) {
    const f = fixture({storage: {auraUpdateCheck: {attemptedAt: Date.now()}}});
    const page = await mount(t, "popup", {chrome: f.chrome});
    await waitFor(() => !page.field("quick-tab").disabled);
    assert.ok(page.field("translate-page").disabled, "no ordinary webpage is open");
    click(page.field("quick-tab"));
    return {...f, ...page};
}

test("text mode supports explicit keyboard submission, copy, save and drafts within the popup", async t => {
    const f = await popup(t);
    let copied;
    Object.defineProperty(f.window.navigator, "clipboard", {value: {async writeText(text) {copied = text;}}});
    const input = f.field("quick-input");
    assert.equal(f.document.activeElement, input);
    assert.ok(f.field("quick-swap").disabled);
    setValue(f.field("quick-source-language"), "en");
    click(f.field("quick-swap"));
    assert.equal(f.field("quick-target-language").value, "en");
    assert.equal(f.field("target-language").value, "zh-CN");
    click(f.field("quick-swap"));
    setValue(input, "bank");
    assert.equal(f.requests.length, 0);
    dispatch(input, new f.window.KeyboardEvent("keydown", {key: "Enter", ctrlKey: true, bubbles: true}));
    await waitFor(() => f.$(".quick-output"));
    assert.match(f.$(".quick-output").textContent, /银行/);
    assert.equal(f.requests.length, 1);
    click(f.field("quick-copy"));
    await settle(f.window);
    assert.equal(copied, "银行");
    click(f.field("quick-save"));
    await waitFor(() => f.field("quick-save").textContent === "已收藏");
    assert.equal(f.data.auraVocabulary.entries[0].sourceUrl, "");
    assert.equal(f.data.auraVocabulary.entries[0].wordDetails.phonetic, "/bæŋk/");
    click(f.field("page-tab"));
    click(f.field("quick-tab"));
    assert.equal(input.value, "bank");
    setValue(input, "z".repeat(3001));
    assert.ok(f.field("quick-translate").disabled);
    assert.equal(f.$(".quick-result"), null);
    click(f.field("quick-clear"));
    assert.equal(input.value, "");
    assert.ok(f.field("quick-translate").disabled);
});

test("editing during a request discards the stale response and save failures allow retry", async t => {
    const f = await popup(t);
    const send = f.chrome.runtime.sendMessage;
    let reply;
    f.chrome.runtime.sendMessage = (msg, done) => { reply = done; };
    setValue(f.field("quick-input"), "old");
    click(f.field("quick-translate"));
    setValue(f.field("quick-input"), "new");
    reply({ok: true, translatedText: "旧"});
    await settle(f.window);
    assert.equal(f.$(".quick-result"), null);
    f.chrome.runtime.sendMessage = send;
    click(f.field("quick-translate"));
    await waitFor(() => f.$(".quick-result"));
    f.hooks.failWrite = true;
    click(f.field("quick-save"));
    await waitFor(() => f.$("#quick-panel .status").textContent.includes("quota"));
    assert.equal(f.field("quick-save").disabled, false);
    assert.match(f.$(".quick-output").textContent, /new/);
    f.hooks.failWrite = false;
    click(f.field("quick-save"));
    await waitFor(() => f.data.auraVocabulary?.entries.length === 1);
});
