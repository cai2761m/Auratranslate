import {useEffect, useRef, useState} from "react";
import {Icon} from "../shared/Icon";
import {Core, popupSelection} from "../shared/settings";
import {LanguagePair} from "./LanguagePair";

const limit = Core.SELECTION_MAX_CHARS;
const serviceKey = (service, model) => JSON.stringify([service.id, model]);
const google = "google-free";

export function QuickTranslate({settings, hidden}) {
    const {plan, service, model} = popupSelection(settings);
    const [provider, setProvider] = useState(() => settings.immersiveTranslationService === google || !model
        ? google : serviceKey(service, model));
    const [source, setSource] = useState(settings.immersiveSourceLanguage);
    const [target, setTarget] = useState(settings.immersiveTargetLanguage || settings.targetLanguage);
    const [text, setText] = useState("");
    const [result, setResult] = useState(null);
    const [saved, setSaved] = useState(false);
    const [busy, setBusy] = useState("");
    const [notice, setNotice] = useState(null);
    const input = useRef(null);
    const revision = useRef(0);
    const warning = source === target ? "请选择不同的原文和译文语言。"
        : text.length > limit ? `超出 ${text.length - limit} 个字符，请分段翻译。` : "";
    const canTranslate = !busy && !warning && !!text.trim();

    useEffect(() => {
        if (!hidden) input.current?.focus();
    }, [hidden]);

    function reset() {
        revision.current++;
        setNotice(null);
        setResult(null);
        setSaved(false);
        setBusy("");
    }

    async function run(action) {
        if (busy || (action === "translate" && !canTranslate)) return;
        const current = ++revision.current;
        setBusy(action);
        setNotice(null);
        try {
            if (action === "copy") {
                await navigator.clipboard.writeText(result.translatedText);
                if (current === revision.current) setNotice({text: "译文已复制"});
                return;
            }
            const [serviceId, modelId] = provider === google ? [] : JSON.parse(provider);
            const response = await Core.sendRuntimeMessage(chrome.runtime, action === "save"
                ? {type: "VOCABULARY", action: "add", entry: result}
                : {type: "QUICK_TRANSLATE", sourceText: text.trim(), sourceLanguage: source, targetLanguage: target,
                    service: provider === google ? google : "ai", serviceId, modelId});
            if (current !== revision.current) return;
            if (!response?.ok) throw new Error(response?.error || "操作未完成，请重试。");
            if (action === "save") {
                setSaved(true);
                setNotice({text: response.duplicate ? "生词本中已有这条译文" : "已收藏到生词本"});
            } else {
                if (!response.translatedText) throw new Error("未收到译文，请重试。");
                setResult(response);
                setSaved(false);
            }
        } catch (error) {
            if (current === revision.current) setNotice({error: true,
                text: action === "copy" ? "复制失败，请选中译文手动复制。" : error.message});
        } finally {
            if (current === revision.current) setBusy("");
        }
    }

    return (
        <section id="quick-panel" className="translation-controls quick-panel" aria-label="文本翻译" hidden={hidden}>
            <LanguagePair prefix="quick-" source={source} target={target}
                          onChange={(from, to) => {reset(); setSource(from); setTarget(to);}}/>
            <div className="quick-editor">
                <textarea ref={input} id="quick-input" rows={result ? 2 : 3} aria-label="待翻译文本" dir="auto"
                          spellCheck={false} autoComplete="off"
                          placeholder="输入或粘贴要翻译的文字…" value={text}
                          onChange={event => {reset(); setText(event.target.value);}}
                          onKeyDown={event => {
                              if (event.key === "Enter" && (event.ctrlKey || event.metaKey) &&
                                  !event.nativeEvent.isComposing && !event.repeat) {
                                  event.preventDefault();
                                  run("translate");
                              }
                          }}/>
                <div className="quick-meta">
                    <span data-error={text.length > limit}>{text.length} / {limit}</span>
                    {text && <button type="button" className="text-button" id="quick-clear"
                                     onClick={() => {reset(); setText(""); input.current.focus();}}>
                        <Icon name="close"/>清空
                    </button>}
                </div>
            </div>
            <label className="select-field service-field">
                <span><Icon name="services"/>翻译服务</span>
                <select id="quick-service" aria-label="文本翻译服务" value={provider}
                        onChange={event => {reset(); setProvider(event.target.value);}}>
                    {plan.services.filter(item => item.models.length).map(item => (
                        <optgroup key={item.id} label={item.name || "自定义供应商"}>
                            {item.models.map(option => <option key={option.id} value={serviceKey(item, option.id)}>
                                {item.name || "自定义供应商"} · {option.displayName || option.id}
                            </option>)}
                        </optgroup>
                    ))}
                    <option value={google}>Google 翻译 · 免 Key</option>
                </select>
            </label>
            <button id="quick-translate" className="primary" type="button" disabled={!canTranslate}
                    aria-keyshortcuts="Control+Enter Meta+Enter" onClick={() => run("translate")}>
                {busy === "translate" ? <><span className="button-spinner"/>正在翻译…</>
                    : <><Icon name="translate"/>翻译文本<kbd>{/Mac/.test(navigator.platform) ? "⌘" : "Ctrl"} ↵</kbd></>}
            </button>
            {result && <div className="quick-result">
                <div className="quick-meta">
                    <strong role="status">{!notice?.error && notice?.text || (result.cached ? "译文 · 缓存" : "译文")}</strong>
                    <button type="button" className="text-button" id="quick-copy" disabled={!!busy}
                            onClick={() => run("copy")}><Icon name="copy"/>复制</button>
                    <button type="button" className="text-button" id="quick-save" disabled={!!busy || saved}
                            onClick={() => run("save")}>
                        <Icon name={saved ? "check" : "bookmark"}/>{saved ? "已收藏" : "收藏"}
                    </button>
                </div>
                <div className="quick-output" tabIndex={0} aria-label="文本译文" role="region" aria-live="polite">
                    <p dir="auto">{result.translatedText}</p>
                    {result.wordDetails?.phonetic && <small>{result.wordDetails.phonetic}</small>}
                    {result.wordDetails?.meanings.map(({partOfSpeech, meaning}, index) =>
                        <small key={index}>{partOfSpeech} {meaning}</small>)}
                </div>
            </div>}
            <p className="status" data-error={!!(warning || notice?.error)} role="status">
                {warning || (notice?.error && notice.text) || (!result && (provider === google
                    ? "提交后由 Google 翻译，英文单词还会查询 Free Dictionary。"
                    : "提交后使用所选服务，语言和模型仅用于本次弹窗。"))}
            </p>
        </section>
    );
}
