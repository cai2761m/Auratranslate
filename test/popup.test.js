const {
  mount,
  click,
  setValue,
  dispatch,
} = require("../scripts/ui-test-helpers.cjs");
const test = require("node:test");
const assert = require("node:assert/strict");
const Core = require("../src/shared.js");
const tick = () => new Promise((resolve) => setTimeout(resolve, 20));
async function popup(t, values = {}, options = {}) {
  const settings = { ...Core.DEFAULT_SETTINGS, ...values };
  const messages = [];
  const runtime = {
    getManifest: () => ({ version: "0.3.12" }),
    openOptionsPage: () => {
      options.opened = true;
    },
  };
  const chrome = {
    runtime,
    storage: {
      local: {
        get: (_, callback) => callback(settings),
        set: (patch, callback) => {
          if (options.saveError)
            runtime.lastError = { message: "Storage unavailable" };
          else Object.assign(settings, patch);
          callback();
          delete runtime.lastError;
        },
      },
    },
    tabs: {
      query: (_, callback) =>
        callback([
          { id: 4, url: options.url || "https://docs.example.org/guide" },
        ]),
      sendMessage: (id, message, frame, callback) => {
        messages.push({ id, ...message, ...frame });
        if (options.disconnected)
          runtime.lastError = { message: "Receiving end does not exist" };
        callback(
          options.disconnected
            ? undefined
            : { ok: true, mode: options.running ? "translating" : "idle", ...options.page },
        );
        delete runtime.lastError;
      },
    },
  };
  const ui = await mount(t, "popup", { chrome });
  return { ...ui, settings, messages };
}

test("popup restores language, concrete AI model and saved modes, and expands more controls", async (t) => {
  const { $, settings } = await popup(t, {
    translationModel: "my-model",
    immersiveDisplayMode: "translation",
  });
  assert.equal($("#source-language").value, "auto");
  assert.equal($("#target-language").value, "zh-CN");
  assert.equal($("#translation-service optgroup").label, "自定义供应商");
  assert.equal($("#translation-model").value, "my-model");
  const mark = $(".popup-header .brand-mark img");
  assert.equal(mark?.getAttribute("src"), "../icons/icon.svg", "the header carries the toolbar mark");
  assert.equal(mark?.getAttribute("alt"), "", "the decorative mark is hidden from assistive tech");
  assert.equal($(".popup-header .brand-lockup").getAttribute("aria-hidden"), "true");
  assert.equal($("h1.sr-only").textContent, "AuraTranslate", "the outline keeps the product name");
  assert.equal($(".current-page"), null, "the page chip is gone from the translation screen");
  assert.equal($("#status").textContent, "", "the idle hint no longer takes a line");
  assert.equal($("#more-panel").hidden, true);
  click($("#more-toggle"));
  assert.equal($("#more-panel").hidden, false);
  assert.equal($("#more-toggle").getAttribute("aria-expanded"), "true");
  assert.equal($("#mode-icon").textContent, "A");
  click($("#display-mode-toggle"));
  await tick();
  assert.equal(settings.immersiveDisplayMode, "bilingual");
  assert.equal(
    $('[data-display-mode="bilingual"]').getAttribute("aria-pressed"),
    "true",
  );
});

test("popup saves webpage preferences independently from subtitles and targets only the top frame", async (t) => {
  const { $, window, settings, messages } = await popup(t);
  for (const [selector, value] of [
    ["#source-language", "ja"],
    ["#target-language", "en"],
    ["#translation-service", "google-free"],
  ]) {
    setValue($(selector), value);
    dispatch($(selector), new window.Event("change"));
    await tick();
  }
  assert.equal(settings.immersiveSourceLanguage, "ja");
  assert.equal(settings.immersiveTargetLanguage, "en");
  assert.equal(settings.immersiveTranslationService, "google-free");
  assert.equal(settings.sourceLanguage, "en");
  assert.equal(settings.targetLanguage, "zh-CN");
  click($("#translate-page"));
  await tick();
  assert.equal(messages.at(-1).type, "IMMERSIVE_POPUP_TRANSLATE");
  assert.equal(messages.at(-1).id, 4);
  assert.equal(messages.at(-1).frameId, 0);
});

test("site rules preserve other websites and inherit removes only the current hostname", async (t) => {
  const { $, settings } = await popup(t, {
    immersiveSiteRules: { "other.org": "never" },
  });
  click($('[data-site-rule="always"]'));
  await tick();
  assert.equal(settings.immersiveSiteRules["docs.example.org"], "always");
  assert.equal(settings.immersiveSiteRules["other.org"], "never");
  click($('[data-site-rule="inherit"]'));
  await tick();
  assert.equal(settings.immersiveSiteRules["docs.example.org"], undefined);
  assert.equal(settings.immersiveSiteRules["other.org"], "never");
});

test("restricted and disconnected pages explain disabled translation while keeping settings usable", async (t) => {
  for (const options of [
    { url: "chrome://extensions" },
    { disconnected: true },
  ]) {
    const { $ } = await popup(t, {}, options);
    assert.equal($("#translate-page").disabled, true);
    assert.equal($("#source-language").disabled, false);
    assert.match($("#status").textContent, /普通网页|刷新/);
  }
});

test("failed saves roll back selected values and surface a recoverable error", async (t) => {
  const { $, window, settings } = await popup(t, {}, { saveError: true });
  setValue($("#translation-service"), "google-free");
  dispatch($("#translation-service"), new window.Event("change"));
  await tick();
  assert.equal(settings.immersiveTranslationService, "ai");
  assert.equal($("#translation-service").value, "ai");
  assert.match($("#status").textContent, /保存失败/);
  assert.equal($("#translation-service").disabled, false);
});

test("the appearance button cycles system, light and dark and persists each choice", async (t) => {
  const { $, window, settings } = await popup(t);
  const painted = [];
  window.AuraTheme = { apply: (theme) => painted.push(theme) };
  const toggle = $("#theme-toggle");
  assert.equal(toggle.dataset.themePreference, "system");
  assert.match(toggle.getAttribute("aria-label"), /跟随系统/);
  for (const expected of ["light", "dark", "system"]) {
    click(toggle);
    await tick();
    assert.equal(settings.uiTheme, expected);
    assert.equal(toggle.dataset.themePreference, expected);
  }
  assert.deepEqual(painted, ["light", "dark", "system"]);
  assert.match(toggle.getAttribute("aria-label"), /跟随系统/);
});

test("a failed appearance save repaints the previous theme", async (t) => {
  const { $, window, settings } = await popup(t, { uiTheme: "dark" }, { saveError: true });
  const painted = [];
  window.AuraTheme = { apply: (theme) => painted.push(theme) };
  click($("#theme-toggle"));
  await tick();
  assert.equal(settings.uiTheme, "dark");
  assert.deepEqual(painted, ["system", "dark"], "repaint, then undo");
  assert.equal($("#theme-toggle").dataset.themePreference, "dark");
  assert.match($("#status").textContent, /保存失败/);
});

test("running translations disable duplicate starts and language changes but retain mode switching", async (t) => {
  const { $ } = await popup(
    t,
    { translationModel: "my-model" },
    { running: true },
  );
  assert.equal($("#translate-page").disabled, true);
  assert.equal($("#source-language").disabled, true);
  assert.equal($("#translation-model").disabled, true);
  assert.equal($("#display-mode-toggle").disabled, false);
});

test("popup shows paragraph counts and keeps show/hide separate from a fresh translation", async t => {
  const { $ } = await popup(t, {}, { running: true, page: {progress: {completed: 4, total: 19}} });
  assert.equal($(".page-progress").value, 4);
  assert.match($("#status").textContent, /4 \/ 19/);
  const done = await popup(t, {immersiveTranslationService: "google-free"},
    {page: {translated: true, visible: false}});
  assert.equal(done.$("#translate-label").textContent, "显示网页译文");
  click(done.$("#translate-page"));
  await tick();
  assert.equal(done.messages.at(-1).type, "IMMERSIVE_POPUP_TOGGLE");
  click(done.$("#retranslate-page"));
  assert.equal(done.messages.at(-1).type, "IMMERSIVE_POPUP_TRANSLATE");
});

test("swapping a concrete webpage language pair is atomic and never changes subtitle settings", async t => {
  const ui = await popup(t, {immersiveSourceLanguage: "it", immersiveTargetLanguage: "ru"});
  click(ui.$("#swap"));
  await tick();
  assert.equal(ui.settings.immersiveSourceLanguage, "ru");
  assert.equal(ui.settings.immersiveTargetLanguage, "it");
  assert.equal(ui.settings.targetLanguage, "zh-CN");
  assert.equal(ui.settings.sourceLanguage, "en");
});

const catalog = {
  translationServices: [
    {
      id: "alpha",
      name: "供应商 A",
      baseUrl: "https://alpha.test/v1",
      apiKey: "key-a",
      models: [{ id: "fast", displayName: "快速" }, { id: "accurate" }],
    },
    {
      id: "beta",
      name: "供应商 B",
      baseUrl: "https://beta.test/v1",
      apiKey: "key-b",
      models: [{ id: "other" }],
    },
    { id: "empty", name: "待配置", models: [] },
  ],
  translationServiceId: "alpha",
  translationModelId: "fast",
  translationJsonResponse: false,
};
async function change(ui, selector, value) {
  setValue(ui.$(selector), value);
  dispatch(ui.$(selector), new ui.window.Event("change"));
  await tick();
}

test("popup switches provider and model used by webpage requests without changing subtitle selection", async (t) => {
  const ui = await popup(t, catalog);
  assert.equal(ui.$("#translation-service").value, "service:alpha");
  assert.equal(ui.$("#translation-model option").textContent, "fast · 快速");
  await change(ui, "#translation-model", "accurate");
  let config = Core.resolveTranslationConfig(ui.settings, "immersive");
  assert.equal(config.model, "accurate");
  assert.equal(config.apiKey, "key-a");
  assert.equal(config.useJsonResponseFormat, false);
  assert.equal(Core.resolveTranslationConfig(ui.settings).model, "fast");
  await change(ui, "#translation-service", "service:beta");
  config = Core.resolveTranslationConfig(ui.settings, "immersive");
  assert.equal(config.apiKey, "key-b");
  assert.equal(
    config.chatCompletionsUrl,
    "https://beta.test/v1/chat/completions",
  );
  assert.equal(config.model, "other");
  assert.equal(ui.$("#translation-model").options.length, 1);
  assert.equal(ui.settings.immersiveTranslationModel, "other");
  assert.equal(Core.resolveTranslationConfig(ui.settings).apiKey, "key-a");
  const reopened = await popup(t, ui.settings);
  assert.equal(reopened.$("#translation-service").value, "service:beta");
  assert.equal(reopened.$("#translation-model").value, "other");
  assert.ok(
    ui.messages.every((message) => message.type === "IMMERSIVE_POPUP_STATUS"),
  );
});

test("Google services hide models and returning to the custom provider keeps its model", async (t) => {
  const ui = await popup(t, {
    ...catalog,
    immersiveTranslationServiceId: "alpha",
    immersiveTranslationModelId: "accurate",
  });
  for (const service of ["google-free"]) {
    await change(ui, "#translation-service", service);
    assert.equal(ui.$("#model-field").hidden, true);
    assert.equal(ui.$("#translation-model").disabled, true);
  }
  await change(ui, "#translation-service", "service:alpha");
  assert.equal(ui.$("#model-field").hidden, false);
  assert.equal(ui.$("#translation-model").value, "accurate");
});

test("empty catalogs explain how to add a model and disable the model picker", async (t) => {
  const empty = await popup(t);
  assert.match(empty.$("#model-hint").textContent, /添加供应商和模型/);
  assert.equal(empty.$("#translation-model").disabled, true);
  const ui = await popup(t, catalog);
  await change(ui, "#translation-service", "service:empty");
  assert.equal(ui.$("#translation-model").disabled, true);
  assert.match(ui.$("#model-hint").textContent, /为此供应商添加模型/);
  assert.equal(
    Core.resolveTranslationConfig(ui.settings, "immersive").model,
    "",
  );
});

test("failed provider and model changes restore the saved effective configuration", async (t) => {
  const ui = await popup(t, catalog, { saveError: true });
  await change(ui, "#translation-service", "service:beta");
  assert.equal(ui.$("#translation-service").value, "service:alpha");
  assert.equal(ui.$("#translation-model").value, "fast");
  await change(ui, "#translation-model", "accurate");
  assert.equal(ui.$("#translation-model").value, "fast");
  assert.equal(
    Core.resolveTranslationConfig(ui.settings, "immersive").model,
    "fast",
  );
  assert.match(ui.$("#status").textContent, /保存失败/);
});

test("choosing a legacy provider persists its catalog and retains credentials and subtitle model", async (t) => {
  const ui = await popup(t, {
    translationProvider: "custom",
    translationBaseUrl: "https://legacy.test/v1",
    translationApiKey: "legacy-key",
    translationModel: "legacy-model",
  });
  assert.equal(ui.settings.translationServices.length, 0);
  await change(ui, "#translation-service", "service:legacy-realtime");
  assert.equal(ui.settings.translationServices.length, 1);
  assert.equal(
    Core.resolveTranslationConfig(ui.settings, "immersive").apiKey,
    "legacy-key",
  );
  assert.equal(
    Core.resolveTranslationConfig(ui.settings).model,
    "legacy-model",
  );
});

test("stale service selections display the same fallback model used by translation requests", async (t) => {
  const ui = await popup(t, {
    ...catalog,
    translationServiceId: "deleted",
    translationModelId: "accurate",
    immersiveTranslationServiceId: "also-deleted",
  });
  assert.equal(ui.$("#translation-service").value, "service:alpha");
  assert.equal(
    ui.$("#translation-model").value,
    Core.resolveTranslationConfig(ui.settings, "immersive").model,
  );
  assert.equal(ui.$("#translation-model").value, "accurate");
});
