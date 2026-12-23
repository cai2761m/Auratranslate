import {Icon} from "../shared/Icon";
import {Core} from "../shared/settings";

const languages = Object.entries(Core.TRANSLATION_LANGUAGES);

export function LanguagePair({prefix = "", source, target, disabled, onChange}) {
    const automatic = source === "auto";
    return (
        <div className="language-pair">
            <label className="select-field">
                <span>原文语言</span>
                <select id={prefix + "source-language"} aria-label="原文语言" disabled={disabled} value={source}
                        onChange={event => onChange(event.target.value, target)}>
                    <option value="auto">自动检测</option>
                    {languages.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
                </select>
            </label>
            <button id={prefix + "swap"} className="direction icon-button" type="button"
                    aria-label="交换语言" title={automatic ? "指定原文语言后可交换" : "交换语言"}
                    disabled={disabled || automatic || source === target} onClick={() => onChange(target, source)}>
                <Icon name={automatic ? "arrow" : "swap"}/>
            </button>
            <label className="select-field">
                <span>译文语言</span>
                <select id={prefix + "target-language"} aria-label="译文语言" disabled={disabled} value={target}
                        onChange={event => onChange(source, event.target.value)}>
                    {languages.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
                </select>
            </label>
        </div>
    );
}
