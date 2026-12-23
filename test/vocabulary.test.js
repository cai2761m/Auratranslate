const test = require("node:test");
const assert = require("node:assert/strict");
const Core = require("../src/shared.js");
const {vocabularyFixture, word} = require("../scripts/vocabulary-test-helpers.cjs");
const call = (fixture, action, extra = {}) => fixture.send({type: "VOCABULARY", action, ...extra});

for (const mode of ["worker", "event-page"]) test(`${mode}: simultaneous saves deduplicate matching meanings and survive restart`, async () => {
    const f = vocabularyFixture({mode});
    const results = await Promise.all([
        call(f, "add", {entry: word()}), call(f, "add", {entry: word(" BANK ", "银行")}),
        call(f, "add", {entry: word("bank", "河岸", {contextText: "We sat on the river bank."})}),
        ...Array.from({length: 8}, (_, index) => call(f, "add", {entry: word(`term-${index}`, `释义-${index}`)})),
    ]);
    assert.ok(results.every(result => result.ok));
    assert.equal(results.filter(result => result.duplicate).length, 1);
    f.restart();
    const saved = await call(f, "list");
    assert.equal(saved.entries.length, 10);
    assert.equal(new Set(saved.entries.map(entry => entry.id)).size, 10);
    assert.equal(saved.entries[0].contextText, word().contextText);
    assert.equal(saved.entries[0].sourceUrl, word().sourceUrl);
    assert.equal(f.requests.length, 0, "vocabulary operations do not call translation providers");
});

test("notes and learned status persist; removal and merged backup restore keep original metadata", async () => {
    const f = vocabularyFixture();
    const {entry} = await call(f, "add", {entry: word()});
    await call(f, "update", {id: entry.id, patch: {learned: true, notes: "金融语境", sourceText: "unwanted edit"}});
    const backup = await call(f, "list");
    assert.equal(backup.entries[0].sourceText, "bank");
    assert.equal(backup.entries[0].learned, true);
    await call(f, "remove", {id: entry.id});
    assert.equal((await call(f, "list")).entries.length, 0);
    assert.equal((await call(f, "import", {book: backup})).imported, 1);
    const restored = (await call(f, "list")).entries[0];
    assert.equal(restored.id, entry.id);
    assert.equal(restored.createdAt, entry.createdAt);
    assert.equal(restored.notes, "金融语境");
    assert.equal(restored.learned, true);
    assert.equal((await call(f, "import", {book: backup})).skipped, 1);
});

test("invalid imports and storage failures are atomic and do not poison the write queue", async () => {
    const f = vocabularyFixture();
    await call(f, "add", {entry: word()});
    assert.equal((await call(f, "import", {book: {version: 1, entries: [word("new", "新"), {sourceText: "bad"}]}})).ok, false);
    assert.equal((await call(f, "import", {book: {version: 2, entries: []}})).ok, false);
    assert.equal((await call(f, "list")).entries.length, 1);
    f.hooks.failWrite = true;
    assert.match((await call(f, "add", {entry: word("lost", "未保存")})).error, /quota/);
    f.hooks.failWrite = false;
    assert.equal((await call(f, "add", {entry: word("after", "之后")})).ok, true);
    assert.deepEqual((await call(f, "list")).entries.map(entry => entry.sourceText), ["bank", "after"]);
});

test("imports do not overwrite saved senses or learning progress, and ID collisions get new IDs", async () => {
    const f = vocabularyFixture();
    const saved = (await call(f, "add", {entry: word()})).entry;
    await call(f, "update", {id: saved.id, patch: {learned: true}});
    const result = await call(f, "import", {book: {version: 1, entries: [saved, {...word("bank", "河岸"), id: saved.id}]}});
    assert.equal(result.imported, 1);
    const entries = (await call(f, "list")).entries;
    assert.equal(entries[0].learned, true);
    assert.notEqual(entries[0].id, entries[1].id);
});

test("unsafe source links are removed and corrupt local data is never overwritten", async () => {
    const f = vocabularyFixture();
    const entry = (await call(f, "add", {entry: word("literal <img>", "<script>alert(1)</script>", {sourceUrl: "javascript:alert(1)"})})).entry;
    assert.equal(entry.sourceUrl, "");
    assert.equal(entry.sourceText, "literal <img>");
    assert.equal(Core.vocabularySourceUrl("https://user:password@example.org/path"), "https://example.org/path");
    f.data[Core.VOCABULARY_STORAGE_KEY] = {version: 3, entries: []};
    assert.equal((await call(f, "add", {entry: word()})).ok, false);
    assert.equal(f.data[Core.VOCABULARY_STORAGE_KEY].version, 3);
});

test("clearing and evicting translation caches preserves the vocabulary book", async () => {
    const f = vocabularyFixture({storage: {translationCacheMaxItems: 1}});
    await call(f, "add", {entry: word()});
    await f.send({type: "SELECTION_TRANSLATE", sourceText: "first", contextText: "One", sourceUrl: "https://example.org/1"});
    await f.send({type: "SELECTION_TRANSLATE", sourceText: "second", contextText: "Two", sourceUrl: "https://example.org/2"});
    for (const key of Object.keys(f.data).filter(key => key.startsWith("ytbt:"))) delete f.data[key];
    assert.equal((await call(f, "list")).entries.length, 1);
});

for (const protocol of ["openai-compatible", "openai-responses", "anthropic", "gemini"]) test(`${protocol}: selected text uses local context, one request, and an independent cache`, async () => {
    const f = vocabularyFixture({protocol});
    const message = {type: "SELECTION_TRANSLATE", sourceText: "bank", sourceUrl: "https://example.org/guide", contextText: "We sat on the river bank.", sourceTitle: "Rivers"};
    const river = await f.send(message);
    assert.equal(river.translatedText, "河岸");
    assert.equal(river.targetLanguage, "zh-CN");
    assert.equal(river.contextText, message.contextText);
    assert.equal(f.requests.length, 1);
    assert.equal(f.requests[0].input.items[0].context, `Rivers\n${message.contextText}`);
    assert.equal(f.requests[0].input.items[0].includeWordDetails, true);
    assert.equal(river.wordDetails.phonetic, "/bæŋk/");
    assert.equal(river.wordDetails.meanings[0].meaning, "河流的岸边");
    assert.equal((await f.send(message)).cached, true);
    f.restart();
    assert.deepEqual(JSON.parse(JSON.stringify((await f.send(message)).wordDetails)), JSON.parse(JSON.stringify(river.wordDetails)));
    assert.equal(f.requests.length, 1);
    assert.equal((await f.send({...message, contextText: "The bank offers accounts."})).translatedText, "银行");
    assert.equal(f.requests.length, 2);
    assert.ok(Object.keys(f.data).some(key => key.startsWith("ytbt:selection:")));
});

test("selection preserves literal code and never requests empty/oversized selections", async () => {
    const f = vocabularyFixture();
    assert.equal((await f.send({type: "SELECTION_TRANSLATE", sourceText: ""})).ok, false);
    assert.equal((await f.send({type: "SELECTION_TRANSLATE", sourceText: "x".repeat(Core.SELECTION_MAX_CHARS + 1)})).ok, false);
    const response = await f.send({type: "SELECTION_TRANSLATE", sourceText: "List<T> &amp; value", sourceUrl: "https://example.org/code"});
    assert.equal(f.requests[0].input.items[0].text, "List<T> &amp; value");
    assert.equal(response.translatedText, "译文 List<T> &amp; value");
    assert.equal(f.requests.length, 1);
});

test("Google selection works without AI credentials and reuses its own cached result", async () => {
    const f = vocabularyFixture({storage: {translationServices: [], immersiveTranslationService: "google-free"},
        fetch: async url => ({ok: true, text: async () => JSON.stringify(String(url).includes("dictionaryapi.dev")
            ? [{phonetics: [{text: "/bæŋk/"}], meanings: [{partOfSpeech: "noun", definitions: [{definition: "A financial institution.", example: "She works at a bank."}]}]}]
            : [[["银行", "bank"]]])})});
    const message = {type: "SELECTION_TRANSLATE", sourceText: "bank", sourceUrl: "https://example.org/read"};
    const result = await f.send(message);
    assert.equal(result.translatedText, "银行");
    assert.equal(result.wordDetails.phonetic, "/bæŋk/");
    assert.equal(result.wordDetails.source, "dictionary");
    assert.equal(result.wordDetails.examples[0].text, "She works at a bank.");
    assert.match(f.requests[0].url, /^https:\/\/translate.googleapis.com\//);
    assert.match(f.requests[1].url, /^https:\/\/api.dictionaryapi.dev\/api\/v2\/entries\/en\/bank$/);
    assert.equal((await f.send(message)).cached, true);
    assert.equal(f.requests.length, 2);
});

test("dictionary outages preserve keyless translations; phrases and explicit other languages skip dictionary lookup", async () => {
    const f = vocabularyFixture({storage: {translationServices: [], immersiveTranslationService: "google-free"},
        fetch: async url => {
            if (String(url).includes("dictionaryapi.dev")) throw new Error("offline");
            return {ok: true, text: async () => JSON.stringify([[["译文", "source"]]])};
        }});
    const result = await f.send({type: "SELECTION_TRANSLATE", sourceText: "bank"});
    assert.equal(result.ok, true);
    assert.equal(result.wordDetails, null);
    assert.equal(f.requests.length, 2);
    const phrase = await f.send({type: "SELECTION_TRANSLATE", sourceText: "river bank"});
    assert.equal(phrase.isWord, undefined);
    assert.equal(f.requests.length, 3);
    f.data.immersiveSourceLanguage = "fr";
    assert.equal((await f.send({type: "SELECTION_TRANSLATE", sourceText: "bonjour"})).ok, true);
    assert.equal(f.requests.length, 4);
});

test("word detection and detail normalization reject sentences and bound untrusted provider fields", () => {
    for (const text of ["bank", "well-known", "don't", "café", "Straße", "学习"]) assert.equal(Core.isSingleWord(text), true, text);
    for (const text of ["", "two words", "hello!", "123", "List<T>", "a".repeat(65)]) assert.equal(Core.isSingleWord(text), false, text);
    assert.equal(Core.normalizeWordDetails({meanings: [null], examples: [null], phonetic: 42}), null);
    const detail = Core.normalizeWordDetails({phonetic: "a".repeat(300), language: "<script>", meanings: Array(20).fill({partOfSpeech: "noun", meaning: "a".repeat(1000)}),
        examples: [{text: "<img src=x>", translation: "文本"}], source: "unknown"});
    assert.equal(detail.phonetic.length, 120);
    assert.equal(detail.meanings.length, 6);
    assert.equal(detail.meanings[0].meaning.length, 500);
    assert.equal(detail.examples[0].text, "<img src=x>");
    assert.equal(detail.language, "");
    assert.equal(detail.source, "ai");
});

test("saved word details survive backup and restore while phrases ignore dictionary fields", async () => {
    const f = vocabularyFixture();
    const result = await f.send({type: "SELECTION_TRANSLATE", sourceText: "bank"});
    const saved = await call(f, "add", {entry: result});
    const backup = await call(f, "list");
    await call(f, "remove", {id: saved.entry.id});
    await call(f, "import", {book: JSON.parse(JSON.stringify(backup))});
    assert.deepEqual(JSON.parse(JSON.stringify((await call(f, "list")).entries[0].wordDetails)), JSON.parse(JSON.stringify(result.wordDetails)));
    assert.equal(Core.normalizeVocabularyEntry({...word("river bank"), wordDetails: result.wordDetails}).wordDetails, undefined);
});

test("saving an older word again fills missing details without overwriting notes or learning progress", async () => {
    const f = vocabularyFixture();
    const saved = (await call(f, "add", {entry: word()})).entry;
    await call(f, "update", {id: saved.id, patch: {notes: "保留笔记", learned: true}});
    const detail = {phonetic: "/bæŋk/", language: "en", meanings: [{partOfSpeech: "n.", meaning: "银行"}]};
    const result = await call(f, "add", {entry: {...word(), wordDetails: detail}});
    assert.equal(result.duplicate, true);
    assert.equal(result.entry.wordDetails.phonetic, "/bæŋk/");
    assert.equal(result.entry.notes, "保留笔记");
    assert.equal(result.entry.learned, true);
    assert.equal(result.entry.id, saved.id);
    assert.equal((await call(f, "list")).entries.length, 1);
});

test("an import exceeding notebook capacity leaves the original entries intact", async () => {
    const f = vocabularyFixture();
    await call(f, "add", {entry: word()});
    const entries = Array.from({length: Core.VOCABULARY_MAX_ENTRIES}, (_, index) => word(`term ${index}`, `释义 ${index}`));
    const result = await call(f, "import", {book: {version: 1, entries}});
    assert.equal(result.ok, false);
    assert.match(result.error, /最多保存/);
    assert.equal((await call(f, "list")).entries.length, 1);
});
