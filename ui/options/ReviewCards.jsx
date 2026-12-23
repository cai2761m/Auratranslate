import {useLayoutEffect, useRef, useState} from "react";
import {Icon} from "../shared/Icon";
import {Modal} from "../shared/Modal";

export const ROUND_SIZE = 10;

// Freeze the order for this round. Always read the current entry by ID, even
// when saving a grade makes a word disappear from the filtered notebook.
export function drawCards(entries) {
    const ids = entries.map(entry => entry.id);
    const size = Math.min(ids.length, ROUND_SIZE);
    for (let i = 0; i < size; i++) {
        const j = i + Math.floor(Math.random() * (ids.length - i));
        [ids[i], ids[j]] = [ids[j], ids[i]];
    }
    return ids.slice(0, size);
}

export function ReviewCards({ids, entries, onGrade, onClose}) {
    const [remaining, setRemaining] = useState(ids);
    const [missed, setMissed] = useState([]);
    const [mastered, setMastered] = useState(0);
    const [revealed, setRevealed] = useState(null);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState(null);
    const lock = useRef(false);
    const card = useRef(null);
    const byId = new Map(entries.map(item => [item.id, item]));
    const queue = remaining.filter(id => byId.has(id));
    const retry = missed.filter(id => byId.has(id));
    const entry = byId.get(queue[0]);
    const showing = entry && revealed === entry.id;
    const completed = mastered + missed.length;
    const total = completed + queue.length;

    useLayoutEffect(() => {
        const node = card.current;
        node.closest(".review-frame").querySelector("[data-focus]")?.focus({preventScroll: true});
        node.scrollTop = showing ? node.querySelector(".review-answer").offsetTop - node.offsetTop : 0;
    }, [entry?.id, showing]);

    async function grade(learned) {
        if (!showing || lock.current) return;
        lock.current = true;
        setSaving(true);
        setError(null);
        try {
            await onGrade(entry.id, learned);
            if (learned) setMastered(count => count + 1);
            else setMissed(old => [...old, entry.id]);
            setRemaining(queue.slice(1));
            setRevealed(null);
        } catch (failure) {
            setError({id: entry.id, text: failure.message});
        } finally {
            lock.current = false;
            setSaving(false);
        }
    }

    function handleKey(event) {
        if (event.altKey || event.ctrlKey || event.metaKey || event.repeat || event.isComposing) return;
        if (showing && ["ArrowLeft", "ArrowRight"].includes(event.key)) {
            event.preventDefault();
            grade(event.key === "ArrowRight");
        }
    }

    return (
        <Modal id="review-dialog" titleId="review-title" open onClose={onClose}
               initialFocus="[data-focus]" returnFocus="#start-review, #vocabulary-search" className="review-modal">
            <div className="review-frame" onKeyDown={handleKey}>
                <header>
                    <h2 id="review-title"><Icon name="cards"/>卡片复习</h2>
                    {entry && <span>{completed + 1} / {total}</span>}
                    <button type="button" className="icon-button" aria-label="结束复习" onClick={onClose}>
                        <Icon name="close"/>
                    </button>
                </header>
                <progress aria-label="本轮复习进度" value={completed} max={total || 1}/>
                <div className="review-body" ref={card} aria-live="polite">
                    {entry ? <>
                        <div className="review-front" key={entry.id}>
                            <h3 dir="auto">{entry.sourceText}</h3>
                            {entry.wordDetails?.phonetic && <span>{entry.wordDetails.phonetic}</span>}
                            {entry.contextText && <p dir="auto">{entry.contextText}</p>}
                        </div>
                        {showing && <div className="review-answer" tabIndex={-1} data-focus="">
                            <strong dir="auto">{entry.translatedText}</strong>
                            {entry.wordDetails?.meanings.map(({partOfSpeech, meaning}, index) =>
                                <p key={index}>{partOfSpeech} {meaning}</p>)}
                            {entry.notes && <p className="review-note">笔记 · {entry.notes}</p>}
                        </div>}
                    </> : <div className="review-front">
                        <Icon name="check"/>
                        <h3 data-focus="" tabIndex={-1}>{completed ? "本轮复习完成" : "这组词条已移除"}</h3>
                        <p>已掌握 {mastered} 条 · 待学习 {retry.length} 条</p>
                    </div>}
                </div>
                {error && error.id === entry?.id && <p role="alert">保存失败，请重试。{error.text}</p>}
                <footer>
                    {!entry ? <>
                        <button type="button" className="secondary" onClick={onClose}>返回生词本</button>
                        {!!retry.length && <button type="button" id="review-retry" onClick={() => {
                            setRemaining(retry);
                            setMastered(0);
                            setMissed([]);
                            setRevealed(null);
                        }}>再练 {retry.length} 条</button>}
                    </> : showing ? <>
                        <button type="button" className="secondary" id="review-again" aria-keyshortcuts="ArrowLeft"
                                disabled={saving} onClick={() => grade(false)}>← 再练习</button>
                        <button type="button" id="review-mastered" aria-keyshortcuts="ArrowRight"
                                disabled={saving} onClick={() => grade(true)}>已掌握 →</button>
                    </> : <button type="button" id="review-reveal" data-focus="" onClick={() => setRevealed(entry.id)}>
                        <Icon name="eye"/>查看译文
                    </button>}
                </footer>
            </div>
        </Modal>
    );
}
