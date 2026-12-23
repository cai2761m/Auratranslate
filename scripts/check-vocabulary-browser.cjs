// Real unpacked extension + local deterministic provider, in an isolated profile.
const {chromium} = require("playwright");
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const root = path.resolve(__dirname, "..");
const cache = path.join(root, "node_modules/.cache/vocabulary-browser");

async function main() {
    fs.mkdirSync(cache, {recursive: true});
    const requests = [];
    const errors = [];
    const server = http.createServer((req, res) => {
        if (req.url === "/v1/chat/completions") {
            let body = "";
            req.on("data", chunk => body += chunk);
            req.on("end", () => {
                const payload = JSON.parse(body);
                const input = JSON.parse(payload.messages.at(-1).content);
                requests.push(input);
                const content = JSON.stringify({items: input.items.map(item => ({id: item.id,
                    translatedText: /river bank/i.test(item.context) ? "河岸" : "银行",
                    ...(item.includeWordDetails ? {wordDetails: {phonetic: "/bæŋk/", language: "en",
                        meanings: [{partOfSpeech: "n.", meaning: /river bank/i.test(item.context) ? "河流的岸边" : "提供金融服务的机构"}],
                        examples: [{text: /river bank/i.test(item.context) ? "We sat on the river bank." : "She works at a bank.",
                            translation: /river bank/i.test(item.context) ? "我们坐在河岸上。" : "她在银行工作。"}]}} : {})}))});
                res.writeHead(200, {"Content-Type": "application/json"});
                res.end(JSON.stringify({choices: [{message: {content}, finish_reason: "stop"}]}));
            });
        } else if (req.url === "/favicon.ico") {res.writeHead(204); res.end();}
        else {
            res.writeHead(200, {"Content-Type": "text/html; charset=utf-8"});
            res.end(`<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Reading with AuraTranslate</title><style>body{font:20px/1.8 system-ui;max-width:760px;margin:40px auto;padding:0 20px}p{margin:40px 0}iframe{max-width:100%;border:1px solid #ccc}button{font:inherit}</style></head><body><main><h1>Words in context</h1><p id="finance">The <span id="financial-word">bank</span> offers savings accounts.</p><p id="river">We sat on the river <span id="river-word">bank</span>.</p>${req.url === "/frame" ? "" : '<iframe title="Reading frame" src="/frame"></iframe>'}</main></body></html>`);
        }
    });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    const profile = fs.mkdtempSync(path.join(cache, "profile-"));
    let context;
    try {
        context = await chromium.launchPersistentContext(profile, {
            channel: process.env.UI_BROWSER || "chrome", headless: true,
            ignoreDefaultArgs: ["--disable-extensions"], args: ["--enable-unsafe-extension-debugging"],
            viewport: {width: 1280, height: 900}, acceptDownloads: true,
        });
        const cdp = await context.browser().newBrowserCDPSession();
        const {id} = await cdp.send("Extensions.loadUnpacked", {path: root});
        const worker = context.serviceWorkers().find(worker => worker.url().startsWith(`chrome-extension://${id}/`)) ||
            await context.waitForEvent("serviceworker", {predicate: worker => worker.url().startsWith(`chrome-extension://${id}/`)});
        await worker.evaluate(settings => chrome.storage.local.set(settings), {
            translationServices: [{id: "test-provider", name: "Local browser fixture", apiProtocol: "openai-compatible",
                baseUrl: `${base}/v1`, apiKey: "fixture-only", models: [{id: "fixture-model"}]}],
            translationServiceId: "test-provider", translationModelId: "fixture-model",
            immersiveTranslationService: "ai", immersiveSourceLanguage: "auto", immersiveTargetLanguage: "zh-CN",
            selectionTranslationEnabled: true, uiTheme: "light", auraUpdateCheck: {attemptedAt: Date.now()},
        });
        const watch = page => {
            page.on("pageerror", error => errors.push(error.message));
            page.on("console", event => {if (event.type() === "error") errors.push(event.text());});
        };
        const reading = await context.newPage();
        watch(reading);
        await reading.goto(base);
        async function selectWord(page, selector, translation) {
            await page.keyboard.press("Escape");
            await page.locator(selector).dblclick();
            const trigger = page.getByRole("button", {name: "翻译所选文字", exact: true});
            await trigger.waitFor();
            await trigger.click();
            await page.locator(".translation").filter({hasText: translation}).waitFor();
        }
        await reading.locator("#financial-word").dblclick();
        await reading.getByRole("button", {name: "翻译所选文字", exact: true}).waitFor();
        assert.equal(requests.length, 0);
        const compact = await reading.locator(".selection-toolbar").boundingBox();
        assert.equal(compact.width, 28);
        assert.equal(compact.height, 28);
        assert.equal((await reading.locator(".selection-trigger svg").boundingBox()).width, 16);
        await reading.screenshot({path: path.join(cache, "toolbar-compact.png")});
        const toolbarSettings = await context.newPage();
        watch(toolbarSettings);
        await toolbarSettings.goto(`chrome-extension://${id}/options/options.html#selection-settings`);
        for (const action of ["copy", "vocabulary", "dismiss"]) await toolbarSettings.locator(`#selection-action-${action}`).check();
        await toolbarSettings.getByRole("button", {name: "上移复制", exact: true}).click();
        await toolbarSettings.locator("#selection-toolbar-size").selectOption("regular");
        await toolbarSettings.locator("#selection-toolbar-position").selectOption("above");
        await toolbarSettings.locator("#selection-toolbar-labels").check();
        await reading.locator('.selection-toolbar[data-labels="true"][data-size="regular"]').waitFor();
        assert.deepEqual(await reading.locator(".selection-tool").evaluateAll(buttons => buttons.map(button => button.dataset.action)),
            ["copy", "translate", "vocabulary", "dismiss"]);
        const toolbarBounds = await reading.locator(".selection-toolbar").boundingBox();
        assert.equal(toolbarBounds.height, 32);
        assert.ok(toolbarBounds.y < (await reading.locator("#financial-word").boundingBox()).y);
        await context.grantPermissions(["clipboard-read", "clipboard-write"], {origin: base});
        await reading.bringToFront();
        const originalSelection = await reading.evaluate(() => getSelection().toString());
        await reading.getByRole("button", {name: "复制所选文字", exact: true}).click();
        await reading.locator('[data-action="copy"][data-copied="true"]').waitFor();
        assert.equal(await reading.evaluate(() => navigator.clipboard.readText()), originalSelection);
        assert.equal(await reading.evaluate(() => getSelection().toString()), originalSelection);
        await reading.screenshot({path: path.join(cache, "toolbar-custom.png")});
        assert.equal(requests.length, 0, "customization and copy must not call a provider");
        await toolbarSettings.screenshot({path: path.join(cache, "toolbar-settings.png"), fullPage: true});
        await toolbarSettings.locator("#selection-toolbar-size").selectOption("comfortable");
        for (const width of [390, 320]) {
            await reading.setViewportSize({width, height: 780});
            await reading.keyboard.press("Escape");
            await reading.locator("#financial-word").dblclick();
            await reading.locator('.selection-toolbar[data-size="comfortable"]').waitFor();
            const bounds = await reading.locator(".selection-toolbar").boundingBox();
            assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= width, `toolbar overflows ${width}px`);
            await toolbarSettings.setViewportSize({width, height: 780});
            assert.ok(await toolbarSettings.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `toolbar settings overflow ${width}px`);
            await toolbarSettings.screenshot({path: path.join(cache, `toolbar-settings-${width}.png`), fullPage: true});
        }
        await reading.emulateMedia({colorScheme: "dark"});
        await reading.screenshot({path: path.join(cache, "toolbar-dark.png")});
        await reading.emulateMedia({colorScheme: "light"});
        await toolbarSettings.locator("#selection-toolbar-reset").click();
        await reading.locator('.selection-toolbar[data-size="compact"][data-labels="false"]').waitFor();
        assert.equal(await reading.locator(".selection-tool").count(), 1);
        await toolbarSettings.close();
        await reading.setViewportSize({width: 1280, height: 900});
        await reading.getByRole("button", {name: "翻译所选文字", exact: true}).click();
        await reading.locator(".translation").filter({hasText: "银行"}).waitFor();
        assert.equal(requests.length, 1);
        assert.match(requests[0].items[0].context, /savings accounts/);
        assert.equal(await reading.locator(".phonetic").textContent(), "/bæŋk/");
        assert.equal(await reading.locator(".part-of-speech").textContent(), "n.");
        assert.match(await reading.locator(".word-examples").textContent(), /她在银行工作/);
        await reading.getByRole("button", {name: "播放单词发音", exact: true}).waitFor();
        async function dragControl(selector, dx, dy) {
            const box = await reading.locator(selector).boundingBox();
            await reading.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
            await reading.mouse.down();
            await reading.mouse.move(box.x + box.width / 2 + dx, box.y + box.height / 2 + dy, {steps: 8});
            await reading.mouse.up();
        }
        let card = await reading.locator(".selection-card").boundingBox();
        await dragControl(".selection-card header", 90, 40);
        let moved = await reading.locator(".selection-card").boundingBox();
        assert.ok(Math.abs(moved.x - card.x - 90) < 2 && Math.abs(moved.y - card.y - 40) < 2, "header drag moves the card");
        await dragControl(".resize-handle", 100, 70);
        let resized = await reading.locator(".selection-card").boundingBox();
        assert.ok(Math.abs(resized.width - moved.width - 100) < 2 && Math.abs(resized.height - moved.height - 70) < 2, "handle resizes both axes");
        await reading.locator(".selection-card header").focus();
        await reading.keyboard.press("ArrowLeft");
        assert.ok(Math.abs((await reading.locator(".selection-card").boundingBox()).x - resized.x + 10) < 2, "keyboard moves the card");
        await reading.locator(".resize-handle").focus();
        await reading.keyboard.press("ArrowDown");
        assert.ok(Math.abs((await reading.locator(".selection-card").boundingBox()).height - resized.height - 10) < 2, "keyboard resizes the card");
        assert.equal(requests.length, 1, "moving and resizing never call the provider");
        await reading.screenshot({path: path.join(cache, "selection-desktop.png")});
        await reading.getByRole("button", {name: "收藏到生词本", exact: true}).click();
        await reading.getByRole("button", {name: "已收藏", exact: true}).waitFor();
        const [book] = await Promise.all([
            context.waitForEvent("page"), reading.getByRole("button", {name: "打开生词本", exact: true}).click(),
        ]);
        watch(book);
        await book.locator(".vocabulary-entry").waitFor();
        assert.equal(await book.locator(".vocabulary-entry h3").textContent(), "bank");
        await selectWord(reading, "#river-word", "河岸");
        await reading.getByRole("button", {name: "收藏到生词本", exact: true}).click();
        await reading.getByRole("button", {name: "已收藏", exact: true}).waitFor();
        await book.waitForFunction(() => document.querySelectorAll(".vocabulary-entry").length === 2);
        assert.equal(requests.length, 2);
        await selectWord(reading, "#financial-word", "银行");
        assert.equal(requests.length, 2, "repeat lookup restores the cached result");
        await reading.getByRole("button", {name: "收藏到生词本", exact: true}).click();
        await reading.getByRole("button", {name: "已收藏", exact: true}).waitFor();
        assert.equal((await worker.evaluate(() => chrome.storage.local.get("auraVocabulary"))).auraVocabulary.entries.length, 2);
        await book.locator("#vocabulary-search").fill("河岸");
        await book.getByRole("button", {name: "标记已掌握", exact: true}).click();
        await book.locator(".vocabulary-badge.learned").waitFor();
        await book.locator("#vocabulary-filter").selectOption("learning");
        await book.locator(".vocabulary-empty").waitFor();
        await book.locator("#vocabulary-filter").selectOption("learned");
        await book.locator(".vocabulary-context summary").click();
        await book.locator("textarea").fill("河流附近的岸边");
        await book.getByRole("button", {name: "保存笔记", exact: true}).click();
        await book.locator(".vocabulary-status").filter({hasText: "笔记已保存"}).waitFor();
        const [download] = await Promise.all([
            book.waitForEvent("download"), book.locator("#vocabulary-export-json").click(),
        ]);
        const backupPath = path.join(cache, "vocabulary-backup.json");
        await download.saveAs(backupPath);
        const backup = JSON.parse(fs.readFileSync(backupPath, "utf8"));
        assert.equal(backup.entries.length, 2);
        assert.equal(backup.entries[0].wordDetails.phonetic, "/bæŋk/");
        assert.equal(backup.entries.find(entry => entry.translatedText === "河岸").notes, "河流附近的岸边");
        await book.getByRole("button", {name: "删除", exact: true}).click();
        await book.getByRole("button", {name: "撤销删除", exact: true}).waitFor();
        await book.getByRole("button", {name: "撤销删除", exact: true}).click();
        await book.locator(".vocabulary-status").filter({hasText: "已恢复"}).waitFor();
        await book.locator("#vocabulary-import-file").setInputFiles(backupPath);
        await book.locator(".vocabulary-status").filter({hasText: "跳过 2 条重复"}).waitFor();
        await book.locator("#vocabulary-search").fill("");
        await book.locator("#vocabulary-filter").selectOption("all");
        await book.screenshot({path: path.join(cache, "notebook-desktop.png"), fullPage: true});
        await book.emulateMedia({colorScheme: "dark"});
        await book.locator("#tab-general-settings").click();
        await book.locator('input[name="uiTheme"][value="dark"]').check();
        await book.locator("#tab-vocabulary").click();
        await book.screenshot({path: path.join(cache, "notebook-dark.png"), fullPage: true});
        for (const width of [390, 320]) {
            await reading.setViewportSize({width, height: 780});
            await selectWord(reading, "#financial-word", "银行");
            const bounds = await reading.locator(".selection-card").boundingBox();
            assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= width + 1, `selection overflow at ${width}px`);
            assert.ok(bounds.y >= 0 && bounds.y + bounds.height <= 781, `selection vertical overflow at ${width}px`);
            if (width === 320) {
                // Real touch input exercises pointer capture and touch-action,
                // including pointer movement outside the original handle.
                const touch = await context.newCDPSession(reading);
                await touch.send("Emulation.setTouchEmulationEnabled", {enabled: true});
                const header = await reading.locator(".selection-card header").boundingBox();
                const x = header.x + 50, y = header.y + header.height / 2;
                await touch.send("Input.dispatchTouchEvent", {type: "touchStart", touchPoints: [{x, y}]});
                await touch.send("Input.dispatchTouchEvent", {type: "touchMove", touchPoints: [{x, y: y + 25}]});
                await touch.send("Input.dispatchTouchEvent", {type: "touchEnd", touchPoints: []});
                const dragged = await reading.locator(".selection-card").boundingBox();
                assert.ok(Math.abs(dragged.y - bounds.y - 25) < 2, "touch header drag moves the card");
                const handle = await reading.locator(".resize-handle").boundingBox();
                const hx = handle.x + handle.width / 2, hy = handle.y + handle.height / 2;
                await touch.send("Input.dispatchTouchEvent", {type: "touchStart", touchPoints: [{x: hx, y: hy}]});
                await touch.send("Input.dispatchTouchEvent", {type: "touchMove", touchPoints: [{x: hx - 30, y: hy - 30}]});
                await touch.send("Input.dispatchTouchEvent", {type: "touchEnd", touchPoints: []});
                const touchSize = await reading.locator(".selection-card").boundingBox();
                assert.ok(touchSize.width < dragged.width && touchSize.height < dragged.height, "touch handle drag resizes the card");
                await touch.send("Emulation.setTouchEmulationEnabled", {enabled: false});
                await touch.detach();
                await reading.locator(".selection-card header").focus();
                for (let i = 0; i < 30; i++) await reading.keyboard.press("Shift+ArrowRight");
                const clamped = await reading.locator(".selection-card").boundingBox();
                assert.ok(clamped.x >= 8 && clamped.x + clamped.width <= width - 7, "dragged card stays within narrow viewport");
            }
            await reading.screenshot({path: path.join(cache, `selection-${width}.png`)});
            await book.setViewportSize({width, height: 780});
            assert.ok(await book.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `notebook overflow at ${width}px`);
            const selectedTab = await book.locator("#tab-vocabulary").boundingBox();
            assert.ok(selectedTab.x >= 0 && selectedTab.x + selectedTab.width <= width + 1, `selected notebook tab is hidden at ${width}px`);
            await book.screenshot({path: path.join(cache, `notebook-${width}.png`), fullPage: true});
        }
        await reading.setViewportSize({width: 1280, height: 900});
        await reading.keyboard.press("Escape");
        const frame = reading.frameLocator("iframe");
        await frame.locator("#financial-word").dblclick();
        await frame.getByRole("button", {name: "翻译所选文字", exact: true}).click();
        await frame.locator(".translation").filter({hasText: "银行"}).waitFor();
        await book.locator("#tab-selection-settings").click();
        await book.locator("#selectionTranslationEnabled").uncheck();
        await reading.locator("[data-ytbt-selection-root]").waitFor({state: "detached"});
        await frame.locator("[data-ytbt-selection-root]").waitFor({state: "detached"});
        await book.locator("#tab-general-settings").click();
        await book.locator("#clear-cache").click();
        await book.locator("#status").filter({hasText: "已清空"}).waitFor();
        assert.equal((await worker.evaluate(() => chrome.storage.local.get("auraVocabulary"))).auraVocabulary.entries.length, 2);
        const popup = await context.newPage();
        watch(popup);
        await popup.setViewportSize({width: 320, height: 780});
        await popup.goto(`chrome-extension://${id}/popup/popup.html`);
        await popup.locator("#open-vocabulary").waitFor();
        assert.ok(await popup.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), "popup overflows a phone viewport");
        await popup.screenshot({path: path.join(cache, "popup-320.png"), fullPage: true});
        const beforeQuick = requests.length;
        await popup.locator("#quick-tab").click();
        await popup.locator("#quick-source-language").selectOption("en");
        await popup.locator("#quick-input").fill("bank");
        assert.equal(requests.length, beforeQuick, "typing alone must not call a provider");
        await popup.keyboard.press("Control+Enter");
        await popup.locator(".quick-output").filter({hasText: "银行"}).waitFor();
        assert.equal(requests.length, beforeQuick + 1);
        assert.ok(!requests.at(-1).items[0].context?.trim(), "quick text excludes page context");
        for (const width of [320, 380]) {
            await popup.setViewportSize({width, height: 600});
            assert.ok(await popup.evaluate(() => document.documentElement.scrollWidth <= innerWidth &&
                document.documentElement.scrollHeight <= innerHeight), "text result fits the action popup");
            await popup.screenshot({path: path.join(cache, `quick-${width}.png`)});
        }
        await popup.locator("#quick-copy").click();
        await popup.locator(".quick-meta").filter({hasText: "已复制"}).waitFor();
        await popup.locator("#quick-save").click();
        await popup.locator("#quick-save").filter({hasText: "已收藏"}).waitFor();
        const saved = await worker.evaluate(() => chrome.storage.local.get(["auraVocabulary", "immersiveSourceLanguage"]));
        assert.equal(saved.immersiveSourceLanguage, "auto");
        const quickEntry = saved.auraVocabulary.entries.find(entry => entry.sourceLanguage === "en");
        assert.equal(quickEntry.sourceUrl, "");
        assert.equal(quickEntry.wordDetails.phonetic, "/bæŋk/");
        const [shortcutBook] = await Promise.all([
            context.waitForEvent("page"), popup.locator("#open-vocabulary").click(),
        ]);
        watch(shortcutBook);
        await shortcutBook.locator(".vocabulary-entry").first().waitFor();
        assert.ok(shortcutBook.url().endsWith("#vocabulary"));
        await shortcutBook.setViewportSize({width: 320, height: 620});
        await shortcutBook.locator("#vocabulary-search").fill("银行");
        await shortcutBook.locator("#start-review").click();
        await shortcutBook.locator("#review-reveal").waitFor();
        assert.equal(await shortcutBook.locator(".review-answer").count(), 0);
        await shortcutBook.keyboard.press("Space");
        await shortcutBook.locator(".review-answer").filter({hasText: "银行"}).waitFor();
        await shortcutBook.screenshot({path: path.join(cache, "review-320.png"), animations: "disabled"});
        const modal = await shortcutBook.locator("#review-dialog .modal-panel").boundingBox();
        assert.ok(modal.x >= 0 && modal.x + modal.width <= 320 && modal.y >= 0 && modal.y + modal.height <= 620);
        await shortcutBook.keyboard.press("ArrowLeft");
        await shortcutBook.locator("#review-reveal").waitFor();
        await shortcutBook.keyboard.press("Space");
        await shortcutBook.locator("#review-mastered").click();
        await shortcutBook.locator("#review-retry").click();
        await shortcutBook.locator("#review-reveal").click();
        await shortcutBook.keyboard.press("ArrowRight");
        await shortcutBook.locator(".review-front").filter({hasText: "本轮复习完成"}).waitFor();
        await shortcutBook.keyboard.press("Escape");
        await shortcutBook.locator("#review-dialog").waitFor({state: "detached"});
        assert.equal(await shortcutBook.locator(".vocabulary-badge.learned").count(), 2);
        assert.equal(requests.length, beforeQuick + 1, "review never contacts the provider");
        assert.deepEqual(errors, []);
        console.log("Real Chrome extension checks passed for text translation, clipboard, flashcards, selection tools, notebook, backup, cache, frames and dark/mobile layouts. Provider replies were local fixtures. Audible device speech was not checked.");
        console.log(`Screenshots and backup: ${cache}`);
    } finally {
        await context?.close();
        await new Promise(resolve => server.close(resolve));
    }
}
main().catch(error => {console.error(error); process.exitCode = 1;});
