// Chrome service worker entry. Firefox preloads the same dependencies through
// background.scripts in manifest.json. Register the receiver synchronously.
if (typeof importScripts === "function") {
    importScripts(
        "shared-settings.js",
        "shared-api.js",
        "shared-runtime.js",
        "shared-text.js",
        "shared-captions.js",
        "shared-translation.js",
        "shared-segmentation.js",
        "shared-vocabulary.js",
        "shared.js",
        "background-core.js",
        "background-updates.js",
        "background-subtitles.js",
        "background-asr.js",
        "background-immersive.js",
        "background-google.js",
        "background-requests.js",
        "background-bing.js",
        "background-cache.js",
        "background-summary.js",
        "background-vocabulary.js"
    );
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!message) {
        return false;
    }

    if (["UPDATE_CHECK", "UPDATE_STATUS", "UPDATE_DISMISS"].includes(message.type)) {
        if (!sender?.url?.startsWith(chrome.runtime.getURL(""))) return false;
        handleUpdateMessage(message)
            .then(sendResponse)
            .catch((error) => sendResponse({ok: false, error: error.message || String(error)}));
        return true;
    }

    if (message.type === "LOCAL_ASR") {
        handleLocalAsr(message, sender)
            .then(sendResponse)
            .catch((error) => sendResponse({ok: false, error: error.message || String(error)}));
        return true;
    }

    if (message.type === "QUICK_TRANSLATE") {
        if (sender?.url !== chrome.runtime.getURL("popup/popup.html")) return false;
        handleQuickTranslate(message)
            .then(sendResponse)
            .catch((error) => sendResponse({ok: false, error: error.message || String(error)}));
        return true;
    }

    if (message.type === "VOCABULARY" || message.type === "SELECTION_TRANSLATE") {
        (message.type === "VOCABULARY" ? handleVocabulary(message) : handleSelectionTranslate(message, sender))
            .then(sendResponse)
            .catch((error) => sendResponse({ok: false, error: error?.message || String(error)}));
        return true;
    }

    if (message.type === "OPEN_VOCABULARY") {
        chrome.tabs.create({url: chrome.runtime.getURL("options/options.html#vocabulary")}, () => {
            const error = chrome.runtime.lastError;
            sendResponse(error ? {ok: false, error: error.message} : {ok: true});
        });
        return true;
    }

    if (message.type === "SUMMARIZE_VIDEO") {
        handleSummarizeVideo(message)
            .then(sendResponse)
            .catch((error) => sendResponse({
                type: "SUMMARIZE_VIDEO_RESULT", ok: false, videoId: message.videoId,
                error: error && error.message ? error.message : String(error)
            }));
        return true;
    }

    if (message.type === "TRANSLATE_BATCH") {
        handleTranslateBatch(message)
            .then(sendResponse)
            .catch((error) => {
                sendResponse({
                    type: "TRANSLATE_RESULT",
                    ok: false,
                    videoId: message.videoId,
                    items: [],
                    errors: [{message: error && error.message ? error.message : String(error)}]
                });
            });

        return true;
    }

    if (message.type === "SEGMENT_SUBTITLES") {
        handleSegmentSubtitles(message)
            .then(sendResponse)
            .catch((error) => {
                sendResponse({
                    type: "SEGMENT_SUBTITLES_RESULT",
                    ok: false,
                    videoId: message.videoId,
                    groups: [],
                    errors: [{message: error && error.message ? error.message : String(error)}]
                });
            });

        return true;
    }

    if (message.type === "IMMERSIVE_TRANSLATE") {
        handleImmersiveTranslate(message)
            .then(sendResponse)
            .catch((error) => {
                sendResponse({
                    type: "IMMERSIVE_TRANSLATE_RESULT",
                    ok: false,
                    items: [],
                    errors: [{message: error && error.message ? error.message : String(error),
                        code: error && error.code, phase: error && error.phase}]
                });
            });

        return true;
    }

    return false;
});
