import {React} from "./runtime.js";
import shadowStyles from "./selection.css";

// Selection UI renders inside a shadow root so webpage styles cannot reach it.
// selection.js keeps the selection state machine and the shadow host; this
// component renders the toolbar or the translation card into it.
export function SelectionUI(props) {
    return (
        <>
            <style>{shadowStyles}</style>
            {props.mode === "toolbar"
                ? <SelectionToolbar {...props}/>
                : <SelectionCard {...props}/>}
        </>
    );
}

function SelectionToolbar({toolbar, copied, toolbarError, onAction}) {
    const Core = globalThis.YTBTCore || {};
    const actions = Core.SELECTION_TOOLBAR_ACTIONS || [];
    const moveFocus = (event) => {
        const buttons = [...event.currentTarget.querySelectorAll("button")];
        const root = event.currentTarget.getRootNode();
        const index = buttons.indexOf(root.activeElement);
        if (index < 0 || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
        event.preventDefault();
        const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 :
            (index + (event.key === "ArrowRight" ? 1 : -1) + buttons.length) % buttons.length;
        buttons[next].focus();
    };
    return (
        <div className="surface selection-toolbar" role="toolbar" aria-label="划词工具栏"
             data-size={toolbar.size} data-labels={String(toolbar.showLabels)}
             onKeyDown={moveFocus}>
            {toolbar.actions.map((id) => {
                const definition = actions.find((action) => action.id === id);
                const actionCopied = id === "copy" && copied;
                return (
                    <button key={id} type="button"
                            className={`selection-tool${id === "translate" ? " selection-trigger" : ""}`}
                            data-action={id}
                            data-copied={actionCopied ? "true" : undefined}
                            aria-label={definition ? definition.title : id}
                            title={actionCopied ? "已复制" : (definition ? definition.title : id)}
                            onMouseDown={(event) => event.preventDefault()}
                            onClick={() => onAction(id)}>
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65"
                             strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <path d={actionCopied ? "m5 12 4 4L19 6" : (definition ? definition.path : "")}/>
                        </svg>
                        {toolbar.showLabels && <span>{definition ? definition.label : id}</span>}
                    </button>
                );
            })}
            {(toolbarError || copied) && (
                <p className={toolbarError ? "toolbar-feedback error" : "sr-only"} role="status">
                    {toolbarError || "已复制所选文字"}
                </p>
            )}
        </div>
    );
}

function SelectionCard({selection, result, translating, saving, saved, error, speaking, speechError, onAction, onGeometryStart, onGeometryKey}) {
    const isWord = result && globalThis.YTBTCore?.isSingleWord(selection?.sourceText);
    const details = result?.wordDetails;
    return (
        <section className="surface selection-card" role="dialog" aria-label="划词翻译">
            <header tabIndex={0} aria-label="移动翻译框（方向键）" title="拖动移动翻译框，也可聚焦后使用方向键"
                    onPointerDown={(event) => onGeometryStart("move", event)}
                    onKeyDown={(event) => onGeometryKey("move", event)}>
                <span className="card-title"><svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
                    <circle cx="5" cy="4" r="1"/><circle cx="11" cy="4" r="1"/>
                    <circle cx="5" cy="8" r="1"/><circle cx="11" cy="8" r="1"/>
                    <circle cx="5" cy="12" r="1"/><circle cx="11" cy="12" r="1"/>
                </svg>划词翻译</span>
                <button type="button" className="close" aria-label="关闭划词翻译"
                        onClick={() => onAction("dismiss")}>×</button>
            </header>
            <div className="selection-body">
                <p className="source">{selection ? selection.sourceText : ""}</p>
                {isWord && <div className="pronunciation">
                    <span className="phonetic">{details?.phonetic || "暂无音标"}</span>
                    <button type="button" className="pronounce" aria-label={speaking ? "停止发音" : "播放单词发音"}
                            aria-pressed={speaking} title={speaking ? "停止发音" : "播放单词发音"}
                            onClick={() => onAction("pronounce")}>
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"
                             strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <path d="m11 5-6 4H2v6h3l6 4V5Z"/><path d="M15 8a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14"/>
                        </svg>{speaking ? "停止" : "发音"}
                    </button>
                </div>}
                {speechError && <p className="hint error" role="status">{speechError}</p>}
                <p className={`translation${error ? " error" : ""}`} role="status" aria-live="polite">
                    {translating ? "正在翻译…" : (error || (result ? result.translatedText : ""))}
                </p>
                {isWord && <WordDetails details={details}/>}
            </div>
            <div className="actions card-footer">
                {result ? (
                    <button type="button" className="save" disabled={saving || saved}
                            onClick={() => onAction("save")}>
                        {saving ? "正在收藏…" : saved ? "已收藏" : "收藏到生词本"}
                    </button>
                ) : !translating ? (
                    <button type="button" className="retry" onClick={() => onAction("retry")}>重试翻译</button>
                ) : null}
                <button type="button" className="book" onClick={() => onAction("book")}>打开生词本</button>
            </div>
            {saved && <p className="hint">已保存原文、译文、上下文和来源。</p>}
            <button type="button" className="resize-handle" aria-label="调整翻译框大小"
                    title="拖动调整大小，也可使用方向键（Shift 加速）"
                    onPointerDown={(event) => onGeometryStart("resize", event)}
                    onKeyDown={(event) => onGeometryKey("resize", event)}>
                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
                    <path d="m4 12 8-8m-3 8 3-3"/>
                </svg>
            </button>
        </section>
    );
}

function WordDetails({details}) {
    return <div className="word-details">
        <h3>词性与释义</h3>
        {details?.meanings?.length ? <ul className="word-meanings">
            {details.meanings.map((item, index) => <li key={index}>
                {item.partOfSpeech && <span className="part-of-speech">{item.partOfSpeech}</span>}
                <span>{item.meaning}</span>
            </li>)}
        </ul> : <p className="hint">暂无词性信息</p>}
        <h3>例句</h3>
        {details?.examples?.length ? <ol className="word-examples">
            {details.examples.map((item, index) => <li key={index}>
                <p>{item.text}</p>{item.translation && <p className="example-translation">{item.translation}</p>}
            </li>)}
        </ol> : <p className="hint">暂无例句</p>}
        {!details && <p className="hint">当前服务未提供单词详情，可切换至 AI 翻译后重试。</p>}
        {details?.source === "dictionary" && <p className="dictionary-credit">词典：<a href="https://dictionaryapi.dev/" target="_blank" rel="noreferrer">Free Dictionary API</a></p>}
    </div>;
}
