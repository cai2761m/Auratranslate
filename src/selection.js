// Selection UI lives in a shadow root so webpage styles cannot alter its controls.
// React renders the toolbar and card; this controller owns selection capture,
// translation, copy fallbacks and the shadow host.
(function () {
    "use strict";
    const Core = globalThis.YTBTCore;
    if (!Core || !globalThis.chrome?.runtime || globalThis.YTBTSelection) return;
    const state = {ready: false, enabled: true, revision: 0, selection: null, host: null,
        shadow: null, container: null, view: null, result: null, translating: false, saving: false,
        saved: false, error: "", toolbar: Core.normalizeSelectionToolbar(), copied: false, toolbarError: "",
        cardPosition: null, cardSize: null, gesture: null, speech: null, speaking: false, speechError: ""};
    globalThis.YTBTSelection = {state, dismiss};
    let timer;
    const EDITABLE = "input,textarea,select,[contenteditable]:not([contenteditable='false']),[role='textbox']";
    const OWN_UI = "[data-ytbt-selection-root],[data-ytbt-immersive-root],script,style,noscript";
    const elementOf = (node) => node?.nodeType === 1 ? node : node?.parentElement;
    const send = (message) => Core.sendRuntimeMessage(chrome.runtime, message, 130000).then((result) => {
        if (!result?.ok) throw new Error(result?.error || "扩展未返回结果，请重试。");
        return result;
    });

    function dismiss() {
        clearTimeout(timer);
        endGeometry();
        stopSpeech();
        state.revision++;
        state.host?.remove();
        const view = state.view;
        state.view = null;
        Object.assign(state, {host: null, shadow: null, container: null, selection: null, result: null,
            translating: false, saving: false, saved: false, error: "", copied: false, toolbarError: "",
            cardPosition: null, speechError: ""});
        if (view) view.unmount();
    }

    function readSelection() {
        const selection = window.getSelection();
        if (!selection?.rangeCount || selection.isCollapsed || elementOf(document.activeElement)?.closest(EDITABLE)) return null;
        const range = selection.getRangeAt(0);
        const start = elementOf(range.startContainer), end = elementOf(range.endContainer);
        if (!start || !end || start.closest(`${EDITABLE},${OWN_UI}`) || end.closest(`${EDITABLE},${OWN_UI}`)) return null;
        const originalText = selection.toString();
        const sourceText = originalText.replace(/\s+/g, " ").trim();
        if (!sourceText || sourceText.length > Core.SELECTION_MAX_CHARS) return null;
        const rect = typeof range.getBoundingClientRect === "function" ? range.getBoundingClientRect() : null;
        if (!rect || (!rect.width && !rect.height)) return null;
        const block = start.closest("p,li,blockquote,figcaption,td,dd,h1,h2,h3,h4,h5,h6,article,main") || start;
        const clone = block.cloneNode(true);
        for (const node of clone.querySelectorAll("[data-ytbt-immersive-translation],script,style,[data-ytbt-selection-root]")) node.remove();
        const context = (clone.textContent || "").replace(/\s+/g, " ").trim();
        const index = context.toLowerCase().indexOf(sourceText.toLowerCase());
        const offset = Math.max(0, index - 600);
        return {sourceText, originalText, contextText: context.slice(offset, offset + 1800),
            sourceUrl: location.href, sourceTitle: document.title, rect};
    }

    function capture() {
        if (!state.ready || !state.enabled || state.gesture) return;
        // Selecting/copying the result or focusing its buttons keeps the card open.
        if (document.activeElement === state.host || window.getSelection()?.anchorNode?.getRootNode() === state.shadow ||
            state.host?.contains(window.getSelection()?.anchorNode)) return;
        const selection = readSelection();
        if (!selection) { if (state.host && !state.translating) dismiss(); return; }
        if (state.selection?.originalText === selection.originalText && state.selection?.contextText === selection.contextText &&
            state.selection?.sourceUrl === selection.sourceUrl) {
            state.selection.rect = selection.rect;
            position();
            return;
        }
        dismiss();
        state.selection = selection;
        mount();
        render();
    }

    function schedule(event) {
        if (event?.composedPath().includes(state.host)) return;
        clearTimeout(timer);
        timer = setTimeout(capture, 160);
    }

    function mount() {
        const host = document.createElement("div");
        host.dataset.ytbtSelectionRoot = "";
        host.dataset.ytbtImmersiveRoot = "";
        host.style.cssText = "all:initial!important;position:fixed!important;z-index:2147483647!important;pointer-events:none!important;";
        state.host = host;
        state.shadow = host.attachShadow({mode: "open"});
        state.container = document.createElement("div");
        state.shadow.append(state.container);
        document.documentElement.append(host);
        if (globalThis.AuraContentUI) {
            state.view = globalThis.AuraContentUI.mountSelection(state.container, selectionProps());
        }
    }

    function selectionProps() {
        const mode = !state.translating && !state.result && !state.error ? "toolbar" : "card";
        return {
            mode,
            toolbar: state.toolbar,
            selection: state.selection,
            result: state.result,
            translating: state.translating,
            saving: state.saving,
            saved: state.saved,
            error: state.error,
            copied: state.copied,
            toolbarError: state.toolbarError,
            speaking: state.speaking,
            speechError: state.speechError,
            onAction: handleSelectionAction,
            onGeometryStart: startGeometry,
            onGeometryKey: geometryKey
        };
    }

    function handleSelectionAction(action) {
        if (action === "translate" || action === "retry") translate();
        else if (action === "copy") copySelection();
        else if (action === "vocabulary" || action === "book") openBook();
        else if (action === "save") saveWord();
        else if (action === "dismiss") dismiss();
        else if (action === "pronounce") pronounce();
    }

    function render() {
        if (!state.shadow || !state.selection || !state.view) return;
        const focusedAction = state.shadow.activeElement?.dataset.action;
        state.view.update(selectionProps());
        if (focusedAction) state.shadow.querySelector(`[data-action="${focusedAction}"]`)?.focus();
        position();
    }

    function viewportBounds() {
        const viewport = window.visualViewport;
        const left = (viewport?.offsetLeft || 0) + 8, top = (viewport?.offsetTop || 0) + 8;
        return {left, top, right: left + (viewport?.width || innerWidth) - 16,
            bottom: top + (viewport?.height || innerHeight) - 16};
    }

    const clamp = (value, min, max) => Math.max(min, Math.min(value, Math.max(min, max)));

    function position() {
        if (!state.host || !state.selection) return;
        const selected = window.getSelection();
        if (selected?.rangeCount && selected.anchorNode?.getRootNode() !== state.shadow &&
            selected.toString().replace(/\s+/g, " ").trim() === state.selection.sourceText) {
            const range = selected.getRangeAt(0);
            if (typeof range.getBoundingClientRect === "function") {
                const rect = range.getBoundingClientRect();
                if (rect.width || rect.height) state.selection.rect = rect;
            }
        }
        const rect = state.selection.rect;
        const surface = state.shadow.querySelector(".surface");
        if (!surface) return;
        const bounds = viewportBounds();
        const isToolbar = surface.classList.contains("selection-toolbar");
        if (!isToolbar) {
            const maxWidth = Math.max(1, bounds.right - bounds.left), maxHeight = Math.max(1, bounds.bottom - bounds.top);
            surface.style.maxWidth = `${maxWidth}px`;
            surface.style.maxHeight = `${maxHeight}px`;
            if (state.cardSize) {
                surface.style.width = `${clamp(state.cardSize.width, Math.min(260, maxWidth), maxWidth)}px`;
                surface.style.height = `${clamp(state.cardSize.height, Math.min(180, maxHeight), maxHeight)}px`;
            }
        }
        const width = surface.offsetWidth || (isToolbar ? 28 : 360), height = surface.offsetHeight || (isToolbar ? 28 : 44);
        const below = rect.bottom + 6, above = rect.top - height - 6;
        const preferAbove = isToolbar && state.toolbar.position === "above";
        const top = preferAbove ? (above >= bounds.top ? above : below) :
            (below + height <= bounds.bottom ? below : above);
        const left = clamp(!isToolbar && state.cardPosition ? state.cardPosition.left : rect.right, bounds.left, bounds.right - width);
        const placedTop = clamp(!isToolbar && state.cardPosition ? state.cardPosition.top : top, bounds.top, bounds.bottom - height);
        if (!isToolbar && state.cardPosition) state.cardPosition = {left, top: placedTop};
        state.host.style.setProperty("left", `${left}px`, "important");
        state.host.style.setProperty("top", `${placedTop}px`, "important");
    }

    function cardGeometry() {
        const surface = state.shadow?.querySelector(".selection-card");
        if (!surface) return null;
        return {left: parseFloat(state.host.style.left), top: parseFloat(state.host.style.top),
            width: surface.offsetWidth || 360, height: surface.offsetHeight || 180};
    }

    function startGeometry(kind, event) {
        if (event.button !== 0 || event.isPrimary === false || state.gesture ||
            (kind === "move" && event.target.closest("button"))) return;
        const geometry = cardGeometry();
        if (!geometry) return;
        event.preventDefault();
        clearTimeout(timer);
        state.cardPosition = {left: geometry.left, top: geometry.top};
        state.gesture = {kind, ...geometry, x: event.clientX, y: event.clientY,
            pointerId: event.pointerId, target: event.currentTarget};
        event.currentTarget.setPointerCapture?.(event.pointerId);
    }

    function changeGeometry(kind, geometry, dx, dy) {
        const bounds = viewportBounds();
        if (kind === "move") state.cardPosition = {left: geometry.left + dx, top: geometry.top + dy};
        else {
            state.cardPosition = {left: geometry.left, top: geometry.top};
            const availableWidth = Math.max(1, bounds.right - geometry.left), availableHeight = Math.max(1, bounds.bottom - geometry.top);
            state.cardSize = {width: clamp(geometry.width + dx, Math.min(260, availableWidth), availableWidth),
                height: clamp(geometry.height + dy, Math.min(180, availableHeight), availableHeight)};
        }
        position();
    }

    function moveGeometry(event) {
        const gesture = state.gesture;
        if (!gesture || event.pointerId !== gesture.pointerId) return;
        event.preventDefault();
        changeGeometry(gesture.kind, gesture, event.clientX - gesture.x, event.clientY - gesture.y);
    }

    function endGeometry(event) {
        const gesture = state.gesture;
        if (!gesture || event && event.pointerId !== gesture.pointerId) return;
        state.gesture = null;
        if (gesture.target.hasPointerCapture?.(gesture.pointerId)) gesture.target.releasePointerCapture(gesture.pointerId);
    }

    function geometryKey(kind, event) {
        if (!event.key.startsWith("Arrow") || event.target !== event.currentTarget) return;
        const geometry = cardGeometry();
        if (!geometry) return;
        event.preventDefault();
        event.stopPropagation();
        const step = event.shiftKey ? 40 : 10;
        changeGeometry(kind, geometry, event.key === "ArrowLeft" ? -step : event.key === "ArrowRight" ? step : 0,
            event.key === "ArrowUp" ? -step : event.key === "ArrowDown" ? step : 0);
    }

    function stopSpeech() {
        if (!state.speech) return;
        clearTimeout(state.speech.timer);
        state.speech = null;
        state.speaking = false;
        window.speechSynthesis?.cancel();
    }

    function pronounce() {
        if (!state.result || !Core.isSingleWord(state.selection?.sourceText)) return;
        if (state.speaking) {stopSpeech(); render(); return;}
        state.speechError = "";
        if (!window.speechSynthesis || !window.SpeechSynthesisUtterance) {
            state.speechError = "当前浏览器不支持发音，请使用支持语音的浏览器。";
            render();
            return;
        }
        const utterance = new SpeechSynthesisUtterance(state.selection.sourceText);
        const language = state.result.wordDetails?.language || state.result.sourceLanguage;
        if (language && language !== "auto") utterance.lang = language;
        else if (/^[a-z'’-]+$/i.test(state.selection.sourceText)) utterance.lang = "en";
        else if (/\p{Script=Han}/u.test(state.selection.sourceText)) utterance.lang = "zh-CN";
        utterance.rate = 0.85;
        const finish = (message = "") => {
            if (state.speech !== utterance) return;
            clearTimeout(utterance.timer);
            state.speech = null;
            state.speaking = false;
            state.speechError = message;
            render();
        };
        utterance.onend = () => finish();
        utterance.onerror = () => finish("发音失败，请检查设备语音设置后重试。");
        state.speech = utterance;
        state.speaking = true;
        utterance.timer = setTimeout(() => {
            if (state.speech !== utterance) return;
            stopSpeech();
            state.speechError = "发音未能完成，请检查设备是否已安装对应语言的语音。";
            render();
        }, 12000);
        render();
        try { window.speechSynthesis.speak(utterance); }
        catch (_) { finish("发音失败，请检查设备语音设置后重试。"); }
    }

    async function copySelection() {
        if (!state.selection) return;
        const revision = state.revision;
        const text = state.selection.originalText;
        try {
            if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(text);
            else {
                // HTTP pages may not expose Clipboard API. Keep a synchronous fallback in the user gesture.
                const selection = window.getSelection();
                const ranges = Array.from({length: selection.rangeCount}, (_, i) => selection.getRangeAt(i).cloneRange());
                const focused = state.shadow.activeElement || document.activeElement;
                const input = document.createElement("textarea");
                input.value = text;
                input.readOnly = true;
                input.style.cssText = "position:fixed;left:0;top:0;width:1px;height:1px;opacity:0;pointer-events:none";
                state.shadow.append(input);
                try {
                    input.select();
                    if (!document.execCommand?.("copy")) throw new Error("clipboard unavailable");
                } finally {
                    input.remove();
                    selection.removeAllRanges();
                    ranges.forEach(range => selection.addRange(range));
                    focused?.focus({preventScroll: true});
                }
            }
            if (revision === state.revision) { state.copied = true; state.toolbarError = ""; }
        } catch (_) {
            if (revision === state.revision) { state.copied = false; state.toolbarError = "无法复制，请使用系统复制菜单或 Ctrl/Cmd+C。"; }
        }
        if (revision === state.revision) render();
    }

    async function translate() {
        if (!state.selection || state.translating) return;
        const revision = state.revision, selection = state.selection;
        state.translating = true;
        state.error = "";
        render();
        try {
            const {rect, originalText, ...payload} = selection;
            const result = await send({type: "SELECTION_TRANSLATE", ...payload});
            if (revision !== state.revision) return;
            if (location.href !== selection.sourceUrl) { dismiss(); return; }
            state.result = result;
        } catch (error) {
            if (revision !== state.revision) return;
            state.error = `翻译失败：${error.message}`;
        } finally {
            if (revision === state.revision) { state.translating = false; render(); }
        }
    }

    async function saveWord() {
        if (!state.result || state.saving || state.saved) return;
        const revision = state.revision;
        state.saving = true;
        state.error = "";
        render();
        try {
            await send({type: "VOCABULARY", action: "add", entry: state.result});
            if (revision === state.revision) state.saved = true;
        } catch (error) {
            if (revision === state.revision) state.error = `收藏失败：${error.message}`;
        } finally {
            if (revision === state.revision) { state.saving = false; render(); }
        }
    }

    async function openBook() {
        const revision = state.revision;
        try { await send({type: "OPEN_VOCABULARY"}); }
        catch (error) {
            if (revision === state.revision) { state.error = `无法打开生词本：${error.message}`; render(); }
        }
    }

    document.addEventListener("selectionchange", schedule);
    document.addEventListener("pointerup", schedule);
    document.addEventListener("pointermove", moveGeometry, true);
    document.addEventListener("pointerup", endGeometry, true);
    document.addEventListener("pointercancel", endGeometry, true);
    document.addEventListener("lostpointercapture", endGeometry, true);
    document.addEventListener("keyup", (event) => {
        if (event.key === "Escape") dismiss();
        else if (event.key.startsWith("Arrow") || event.key === "Shift") schedule(event);
    });
    document.addEventListener("pointerdown", (event) => {
        if (state.host && !event.composedPath().includes(state.host)) dismiss();
    }, true);
    document.addEventListener("scroll", (event) => {
        if (state.host && !event.composedPath().includes(state.host)) dismiss();
    }, true);
    window.addEventListener("resize", position);
    window.addEventListener("blur", () => {
        endGeometry();
        if (document.activeElement?.tagName === "IFRAME") dismiss();
    });
    window.visualViewport?.addEventListener("resize", position);
    window.addEventListener("popstate", dismiss);
    window.addEventListener("hashchange", dismiss);
    chrome.storage.onChanged?.addListener((changes, area) => {
        if (area !== "local") return;
        if (changes.selectionTranslationEnabled) state.enabled = changes.selectionTranslationEnabled.newValue !== false;
        if (changes.selectionToolbar) state.toolbar = Core.normalizeSelectionToolbar(changes.selectionToolbar.newValue);
        if (!state.enabled) dismiss();
        else if (changes.selectionToolbar) render();
    });
    chrome.storage.local.get({selectionTranslationEnabled: true, selectionToolbar: Core.DEFAULT_SETTINGS.selectionToolbar}, (settings) => {
        const error = chrome.runtime.lastError;
        if (error) return;
        state.enabled = settings.selectionTranslationEnabled !== false;
        state.toolbar = Core.normalizeSelectionToolbar(settings.selectionToolbar);
        state.ready = true;
        capture();
    });
})();
