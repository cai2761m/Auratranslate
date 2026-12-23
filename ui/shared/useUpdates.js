import {useEffect, useRef, useState} from "react";
import {api} from "./settings";

const send = (message) => api((done) => chrome.runtime.sendMessage(message, done));

export function useUpdates() {
    const [status, setStatus] = useState(null);
    const [prompt, setPrompt] = useState(null);
    const [checking, setChecking] = useState(false);
    const [error, setError] = useState("");
    const alive = useRef(true);
    const busy = useRef(false);

    function apply(result, manual = false) {
        if (!alive.current) return;
        if (!result?.ok) throw new Error(result?.error || "无法连接更新服务。");
        setStatus(result);
        if (manual) setError(result.error || "");
        if (result.available && (!result.dismissed || manual) && !result.error) {
            setPrompt(result.release);
        } else if (!result.available || result.dismissed) {
            setPrompt(null);
        }
    }

    useEffect(() => {
        alive.current = true;
        if (!chrome.runtime?.sendMessage) return;
        send({type: "UPDATE_CHECK"}).then((result) => apply(result)).catch(() => {});
        const changed = (changes, area) => {
            if (area !== "local" || !(changes.auraUpdateCheck || changes.auraUpdateDismissedVersion)) return;
            send({type: "UPDATE_STATUS"}).then((result) => apply(result)).catch(() => {});
        };
        chrome.storage.onChanged?.addListener(changed);
        return () => {
            alive.current = false;
            chrome.storage.onChanged?.removeListener(changed);
        };
    }, []);

    async function check() {
        if (busy.current) return;
        busy.current = true;
        setChecking(true);
        setError("");
        try {
            apply(await send({type: "UPDATE_CHECK", force: true}), true);
        } catch (failure) {
            if (alive.current) setError(failure.message);
        } finally {
            busy.current = false;
            if (alive.current) setChecking(false);
        }
    }

    async function dismiss() {
        if (!prompt) return;
        const version = prompt.version;
        setPrompt(null);
        try {
            apply(await send({type: "UPDATE_DISMISS", version}));
        } catch (failure) {
            if (alive.current) setError(failure.message);
        }
    }

    async function openRelease() {
        if (!prompt) return;
        try {
            await api((done) => chrome.tabs.create({url: prompt.url}, done));
            await dismiss();
        } catch (failure) {
            if (alive.current) setError(failure.message);
        }
    }

    return {status, prompt, checking, error, check, dismiss, openRelease,
        show: () => { setError(""); setPrompt(status?.release || null); }};
}
