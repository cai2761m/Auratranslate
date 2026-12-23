import {useEffect, useState} from "react";
import {Core} from "../shared/settings";
import {useSettings} from "./useSettings";
import {ServiceDetail} from "./ServiceDetail";
import {ServiceDialog} from "./ServiceDialog";
import {ModelTestDialog} from "./ModelTestDialog";
import {TranslationSettings} from "./TranslationSettings";
import {GeneralSettings} from "./GeneralSettings";
import {SelectionSettings} from "./SelectionSettings";
import {Vocabulary} from "./Vocabulary";
import {Icon} from "../shared/Icon";
import {useUpdates} from "../shared/useUpdates";
import {UpdateNotice} from "../shared/UpdateNotice";

const PAGES = [
    ["translation-services", "翻译服务", "供应方与模型目录"],
    ["realtime-api", "实时字幕", "视频双语字幕"],
    ["immersive-api", "沉浸式翻译", "网页翻译"],
    ["selection-settings", "划词翻译", "所选文字与上下文"],
    ["vocabulary", "生词本", "收藏、笔记与学习状态"],
    ["general-settings", "通用设置", "外观与缓存"],
];
const currentPage = () =>
    PAGES.find(([id]) => id === location.hash.replace(/^#\/?/, ""))?.[0] ||
    PAGES[0][0];

export function OptionsApp() {
    const updates = useUpdates();
    const {settings, update, status, clearCache} = useSettings();
    const [page, setPage] = useState(currentPage);
    const [selectedId, setSelectedId] = useState("");
    const [draft, setDraft] = useState(undefined);
    const [testing, setTesting] = useState(null);
    const [picking, setPicking] = useState(false);
    const [review, setReview] = useState(null);
    const modal = draft !== undefined || !!testing || !!review;
    const updateOpen = !!updates.prompt && !modal && !picking;
    const service =
        settings &&
        (Core.findTranslationService(settings.translationServices, selectedId) ||
            Core.findTranslationService(
                settings.translationServices,
                settings.translationServiceId,
            ) ||
            settings.translationServices[0]);
    useEffect(() => {
        const follow = () => setPage(currentPage());
        window.addEventListener("hashchange", follow);
        window.addEventListener("popstate", follow);
        return () => {
            window.removeEventListener("hashchange", follow);
            window.removeEventListener("popstate", follow);
        };
    }, []);
    useEffect(() => {
        if (page !== "vocabulary") setReview(null);
        document.title = `${PAGES.find(([id]) => id === page)[1]} · AuraTranslate 设置`;
        const revealTab = () => {
            const nav = document.querySelector(".sidebar-nav");
            const tab = document.getElementById(`tab-${page}`);
            if (!nav || !tab || nav.scrollWidth <= nav.clientWidth) return;
            const bounds = nav.getBoundingClientRect(), selected = tab.getBoundingClientRect();
            const offset = selected.left < bounds.left ? selected.left - bounds.left - 8
                : selected.right > bounds.right ? selected.right - bounds.right + 8 : 0;
            if (offset) nav.scrollBy?.({left: offset});
        };
        revealTab();
        window.addEventListener("resize", revealTab);
        return () => window.removeEventListener("resize", revealTab);
    }, [page]);

    function navigate(id, focus = false) {
        setPage(id);
        if (location.hash !== `#${id}`) {
            try {
                history.pushState(null, "", `#${id}`);
            } catch {
            }
        }
        if (focus) document.getElementById(`tab-${id}`)?.focus();
        window.scrollTo({
            top: Math.max(
                0,
                (document.querySelector(".settings-layout")?.getBoundingClientRect()
                    .top || 0) +
                window.scrollY -
                20,
            ),
            behavior: window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
        });
    }

    function navigateKey(event, index) {
        const next = {
            ArrowDown: index + 1,
            ArrowRight: index + 1,
            ArrowUp: index - 1,
            ArrowLeft: index - 1,
            Home: 0,
            End: PAGES.length - 1,
        }[event.key];
        if (next === undefined) return;
        event.preventDefault();
        navigate(PAGES[(next + PAGES.length) % PAGES.length][0], true);
    }

    function changeService(patch) {
        update(
            (current) => ({
                translationServices: current.translationServices.map((item) =>
                    item.id === service.id ? {...item, ...patch} : item,
                ),
            }),
            false,
        );
    }

    function saveDraft(value) {
        const id =
            value.id ||
            `service-${1 + Math.max(0, ...settings.translationServices.map((item) => Number(/^service-(\d+)$/.exec(item.id)?.[1] || 0)))}`;
        update((current) => ({
            translationServices: value.id
                ? current.translationServices.map((item) =>
                    item.id === id ? {...value, id} : item,
                )
                : [...current.translationServices, {...value, id}],
        }));
        setSelectedId(id);
        setDraft(undefined);
    }

    return (
        <main className="page">
            <h1 className="sr-only">AuraTranslate 设置</h1>
            <div className="settings-layout">
                <aside className="settings-sidebar" inert={modal || picking || updateOpen}>
                    <div className="settings-brand" aria-hidden="true">
                        <img src="../icons/icon.svg" alt="" width="34" height="34"/>
                        <strong>AuraTranslate</strong>
                    </div>
                    <nav
                        className="sidebar-nav"
                        role="tablist"
                        aria-orientation="vertical"
                        aria-label="设置导航"
                    >
                        {PAGES.map(([id, label, desc], index) => (
                            <button
                                type="button"
                                id={`tab-${id}`}
                                key={id}
                                className="sidebar-link"
                                role="tab"
                                aria-controls={id}
                                aria-selected={page === id}
                                tabIndex={page === id ? 0 : -1}
                                title={desc}
                                onClick={() => navigate(id)}
                                onKeyDown={(event) => navigateKey(event, index)}
                            >
                                <Icon name={["services", "subtitles", "webpage", "translate", "book", "settings"][index]}/>
                                <span className="sidebar-copy">
                                    <span className="sidebar-title">{label}</span>
                                </span>
                            </button>
                        ))}
                    </nav>
                </aside>
                <div className="settings-content">
                    <div id="settings-form" className="panel" inert={modal || picking || updateOpen}>
                        {settings && (
                            <>
                                <section
                                    id="translation-services"
                                    className="settings-section"
                                    role="tabpanel"
                                    aria-labelledby="tab-translation-services"
                                    hidden={page !== "translation-services"}
                                >
                                    <div className="section-heading">
                                        <h2>翻译服务</h2>
                                        <p>网页、文本、字幕和划词翻译共用的服务与模型。</p>
                                    </div>
                                    <div className={`services-workspace${service ? "" : " is-empty"}`}>
                                        <aside
                                            className="services-sidebar"
                                            hidden={!service}
                                            aria-label="翻译服务列表"
                                        >
                                            <div className="services-scroll">
                                                <div className="service-group">
                                                    <h3>我的服务 <span>{settings.translationServices.length}</span></h3>
                                                    <div
                                                        className="service-list"
                                                        id="custom-service-list"
                                                    >
                                                        {settings.translationServices.map((item) => (
                                                            <button
                                                                type="button"
                                                                key={item.id}
                                                                className="service-entry"
                                                                data-select-service={item.id}
                                                                aria-controls="service-detail"
                                                                aria-current={item.id === service?.id}
                                                                onClick={() => setSelectedId(item.id)}
                                                            >
                                <span className="service-avatar">
                                  <Icon name="services"/>
                                </span>
                                                                <span className="service-entry-copy">
                                  <span className="service-entry-name">
                                    {item.name || "未命名供应方"}
                                  </span>
                                  <span className="service-entry-hint">
                                    {[
                                            item.id === settings.translationServiceId &&
                                            "默认",
                                            item.id === settings.immersiveTranslationServiceId &&
                                            "网页默认",
                                        ].filter(Boolean).join(" · ") ||
                                        `${item.models.length} 个模型`}
                                  </span>
                                </span>
                                                            </button>
                                                        ))}
                                                    </div>
                                                </div>
                                            </div>
                                            {service && <div className="services-add">
                                                <button
                                                    type="button"
                                                    id="add-service"
                                                    onClick={() => setDraft(null)}
                                                >
                                                    <Icon name="plus"/> 添加翻译服务
                                                </button>
                                            </div>}
                                        </aside>
                                        <ServiceDetail
                                            service={service}
                                            onChange={changeService}
                                            onEdit={() => setDraft(service)}
                                            onTest={() => setTesting(service)}
                                            blocked={modal}
                                            setPicking={setPicking}
                                            onDelete={() => {
                                                update({
                                                    translationServices:
                                                        settings.translationServices.filter(
                                                            (item) => item.id !== service.id,
                                                        ),
                                                });
                                                setSelectedId("");
                                            }}
                                        />
                                        {!service && (
                                            <div className="service-welcome">
                                                <span className="welcome-icon"><Icon name="services"/></span>
                                                <h3>连接你的 AI 翻译服务</h3>
                                                <p>填写 API 地址、密钥和模型，即可使用 AI 翻译和视频总结。<br/>支持 OpenAI、Anthropic 和 Gemini。</p>
                                                <button type="button" id="add-service"
                                                        onClick={() => setDraft(null)}>
                                                    <Icon name="plus"/>添加翻译服务
                                                </button>
                                                <small>没有密钥？打开扩展弹窗，选择「Google 翻译 · 免 Key」即可翻译网页和文本。</small>
                                            </div>
                                        )}
                                    </div>
                                </section>
                                <TranslationSettings
                                    settings={settings}
                                    update={update}
                                    hidden={page !== "realtime-api"}
                                    navigate={navigate}
                                />
                                <TranslationSettings
                                    settings={settings}
                                    update={update}
                                    immersive
                                    hidden={page !== "immersive-api"}
                                />
                                <SelectionSettings settings={settings} update={update}
                                                   hidden={page !== "selection-settings"} navigate={navigate}/>
                                <Vocabulary hidden={page !== "vocabulary"} navigate={navigate}
                                            review={review} setReview={setReview}/>
                                <GeneralSettings
                                    updates={updates}
                                    settings={settings}
                                    update={update}
                                    clearCache={clearCache}
                                    hidden={page !== "general-settings"}
                                />
                            </>
                        )}
                        <p id="status" className="status" role="status" data-error={/失败|无法/.test(status)}>
                            {status}
                        </p>
                    </div>
                </div>
            </div>
            {draft !== undefined && (
                <ServiceDialog
                    service={draft}
                    onSave={saveDraft}
                    onClose={() => setDraft(undefined)}
                />
            )}
            {testing && (
                <ModelTestDialog service={testing} onClose={() => setTesting(null)}/>
            )}
            <UpdateNotice updates={updates} blocked={modal || picking}/>
        </main>
    );
}
