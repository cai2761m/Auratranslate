const {chromium} = require("playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {createPreviewServer} = require("./preview-ui.cjs");

async function main() {
    const server = createPreviewServer();
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    let browser;
    try {
        browser = await chromium.launch({channel: process.env.UI_BROWSER || "chrome", headless: true});
        const screenshots = path.resolve("node_modules/.cache/ui-screenshots");
        fs.mkdirSync(screenshots, {recursive: true});
        const url = `http://127.0.0.1:${server.address().port}`;
        for (const surface of ["popup", "options"]) {
            for (const width of surface === "popup" ? [320, 380] : [375, 1280]) {
                const context = await browser.newContext({viewport: {width, height: surface === "popup" ? 540 : 800}});
                try {
                    await context.addInitScript(() => {
                        if (!localStorage.getItem("auratranslate-ui-preview")) {
                            localStorage.setItem("auratranslate-ui-preview", JSON.stringify({
                                auraUpdateCheck: {release: {
                                    version: "0.3.18",
                                    url: "https://github.com/cai2761m/auratranslate/releases/tag/v0.3.18",
                                    notes: "修复字幕与网页翻译问题。\n" + "long-release-note".repeat(80),
                                }},
                            }));
                        }
                    });
                    const page = await context.newPage();
                    const errors = [];
                    page.on("pageerror", (error) => errors.push(error.message));
                    await page.goto(`${url}/${surface}/${surface}.html#general-settings`);
                    await page.locator("#update-dialog").waitFor();
                    assert.equal(await page.evaluate(() => document.activeElement.id), "update-later");
                    const overflow = await page.locator("#update-dialog .modal-panel").evaluate((panel) => {
                        const rect = panel.getBoundingClientRect();
                        return {horizontal: panel.scrollWidth > panel.clientWidth + 1,
                            outside: rect.left < 0 || rect.right > innerWidth || rect.top < 0 || rect.bottom > innerHeight};
                    });
                    assert.equal(overflow.horizontal, false, `${surface} at ${width}px must wrap long notes`);
                    assert.equal(overflow.outside, false, `${surface} at ${width}px must fit the viewport`);
                    await page.keyboard.press("Shift+Tab");
                    assert.equal(await page.evaluate(() => document.activeElement.id), "update-download");
                    await page.keyboard.press("Tab");
                    assert.equal(await page.evaluate(() => document.activeElement.id), "update-later");
                    for (const colorScheme of ["light", "dark"]) {
                        await page.emulateMedia({colorScheme});
                        await page.screenshot({path: path.join(screenshots, `updates-${surface}-${width}-${colorScheme}.png`), animations: "disabled"});
                    }
                    await page.keyboard.press("Escape");
                    await page.locator("#update-dialog").waitFor({state: "detached"});
                    await page.reload();
                    await page.locator(surface === "popup" ? ".update-chip" : "#check-updates").waitFor();
                    assert.equal(await page.locator("#update-dialog").count(), 0);
                    await page.locator(surface === "popup" ? ".update-chip" : "#check-updates").click();
                    await page.locator("#update-dialog").waitFor();
                    await page.locator("#update-download").click();
                    await page.locator("#update-dialog").waitFor({state: "detached"});
                    assert.deepEqual(errors, []);
                } finally {
                    await context.close();
                }
            }
        }
        console.log("Update dialogs passed desktop/mobile layout, themes, focus, dismissal, manual checks and release navigation.");
    } finally {
        await browser?.close();
        await new Promise((resolve) => server.close(resolve));
    }
}

main().catch((error) => {console.error(error); process.exitCode = 1;});
