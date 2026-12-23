// This file is served only by npm run preview; never loaded by the extension.
(() => {
  const initial = {
    translationServices: [
      {
        id: "demo",
        name: "演示供应方",
        apiProtocol: "openai-compatible",
        baseUrl: "https://demo.invalid/v1",
        apiKey: "",
        models: [
          { id: "demo-fast", displayName: "快速模型" },
          { id: "demo-quality", displayName: "高质量模型" },
        ],
      },
    ],
    translationServiceId: "demo",
    translationModelId: "demo-fast",
  };
  let values =
    JSON.parse(localStorage.getItem("auratranslate-ui-preview") || "null") ||
    initial;
  let translated = false;
  let visible = true;
  const persist = () =>
    localStorage.setItem("auratranslate-ui-preview", JSON.stringify(values));
  window.chrome = {
    runtime: {
      getManifest: () => ({ version: "React 预览" }),
      getURL: path => new URL("/" + path, location.origin).href,
      sendMessage(message, done) {
        if (message.type === "QUICK_TRANSLATE") {
          const sample = message.sourceText === "serendipity";
          done({ok: true, sourceText: message.sourceText, sourceLanguage: message.sourceLanguage,
            targetLanguage: message.targetLanguage, translatedText: sample ? "意外发现美好事物的幸运" : "这是本地预览中的示例译文。",
            wordDetails: sample ? {phonetic: "/ˌser.ənˈdɪp.ə.ti/", meanings: [{partOfSpeech: "n.", meaning: "机缘巧合，意外之喜"}], examples: []} : null});
          return;
        }
        if (message.type === "VOCABULARY") {
          const entries = (values.auraVocabulary ??= {version: 1, entries: []}).entries;
          const {normalizeVocabularyEntry, vocabularyIdentity} = window.YTBTCore;
          if (message.action === "add" || message.action === "import") {
            let imported = 0;
            const incoming = message.action === "add" ? [message.entry] : message.book.entries;
            for (const item of incoming) {
              const entry = normalizeVocabularyEntry(item);
              if (!entry || entries.some(existing => vocabularyIdentity(existing) === vocabularyIdentity(entry))) continue;
              entries.push({...entry, id: crypto.randomUUID()});
              imported++;
            }
            persist();
            done({ok: true, duplicate: !imported, imported, skipped: incoming.length - imported});
            return;
          }
          const index = entries.findIndex(entry => entry.id === message.id);
          if (index >= 0 && message.action === "remove") entries.splice(index, 1);
          if (index >= 0 && message.action === "update") Object.assign(entries[index], message.patch);
          if (message.action !== "list") persist();
          done({ok: true, entries: structuredClone(entries)});
          return;
        }
        if (message.type === "UPDATE_DISMISS") {
          values.auraUpdateDismissedVersion = message.version;
          persist();
        }
        const release = values.auraUpdateCheck?.release || null;
        done({ok: true, currentVersion: "0.3.2", available: !!release,
          dismissed: !!release && values.auraUpdateDismissedVersion === release.version,
          release, checkedAt: Date.now(), error: ""});
      },
      openOptionsPage: (done) => {
        location.href = "/options/options.html";
        done?.();
      },
    },
    storage: {
      local: {
        get(defaults, done) {
          done({ ...defaults, ...values });
        },
        set(patch, done) {
          values = { ...values, ...patch };
          persist();
          done?.();
        },
        remove(keys, done) {
          [].concat(keys).forEach((key) => delete values[key]);
          persist();
          done?.();
        },
      },
    },
    tabs: {
      create({url}, done) {
        if (url === chrome.runtime.getURL("options/options.html#vocabulary")) {
          location.href = url;
          return;
        }
        // Preview never navigates to an external download.
        console.info("Preview release page:", url);
        done?.();
      },
      query(query, done) {
        done([{ id: 1, url: "https://docs.example.org/guide" }]);
      },
      sendMessage(id, message, options, done) {
        if (message.type === "IMMERSIVE_POPUP_TRANSLATE") translated = visible = true;
        if (message.type === "IMMERSIVE_POPUP_TOGGLE") visible = !visible;
        done({ ok: true, mode: "idle", translated, visible });
      },
    },
  };
  window.fetch = async (url, options) => {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, 300);
      options?.signal?.addEventListener(
        "abort",
        () => {
          clearTimeout(timer);
          reject(new DOMException("Aborted", "AbortError"));
        },
        { once: true },
      );
    });
    const pathname = new URL(String(url), location.href).pathname;
    const reply = pathname.endsWith("/models")
      ? {data: [{id: "demo-fast"}, {id: "demo-quality"}, {id: "demo-new"}]}
      : pathname.endsWith(":generateContent")
        ? {candidates: [{content: {parts: [{text: "OK"}]}, finishReason: "STOP"}]}
        : pathname.endsWith("/messages")
          ? {content: [{type: "text", text: "OK"}], stop_reason: "end_turn"}
          : pathname.endsWith("/responses")
            ? {status: "completed", output: [{type: "message", content: [{type: "output_text", text: "OK"}]}]}
            : {choices: [{message: {content: "OK"}}]};
    return {
      ok: true,
      json: async () => reply,
    };
  };
})();
