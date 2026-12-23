// Release metadata only. Updates are downloaded and installed by the user.
const UPDATE_API_URL = "https://api.github.com/repos/cai2761m/auratranslate/releases/latest";
const UPDATE_RELEASES_URL = "https://github.com/cai2761m/auratranslate/releases";
const UPDATE_ALARM = "aura-check-updates";
const UPDATE_INTERVAL_MS = 24 * 60 * 60 * 1000;
const UPDATE_RETRY_MS = 60 * 60 * 1000;
let updateCheckInFlight = null;

function parseUpdateVersion(value) {
    const match = /^v?(\d+(?:\.\d+){1,3})$/i.exec(String(value || "").trim());
    return match ? match[1].split(".").map(Number) : null;
}

function isNewerUpdateVersion(candidate, current) {
    const next = parseUpdateVersion(candidate), installed = parseUpdateVersion(current);
    if (!next || !installed) return false;
    for (let i = 0; i < Math.max(next.length, installed.length); i++) {
        const difference = (next[i] || 0) - (installed[i] || 0);
        if (difference) return difference > 0;
    }
    return false;
}

function updateReleaseFromTag(tag, notes = "") {
    const version = parseUpdateVersion(tag);
    if (!version) throw new Error("无法识别发布版本号。");
    return {
        version: version.join("."),
        url: `${UPDATE_RELEASES_URL}/tag/${encodeURIComponent(tag)}`,
        notes: typeof notes === "string" ? notes.slice(0, 4000) : "",
    };
}

async function checkUpdateReleasePage(signal) {
    // Public release redirects do not consume the unauthenticated REST quota.
    // HEAD follows /latest to the stable tag without downloading HTML or code.
    const response = await fetch(`${UPDATE_RELEASES_URL}/latest`, {
        method: "HEAD", redirect: "follow", cache: "no-store", credentials: "omit", signal,
    });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`GitHub 发布页返回 HTTP ${response.status}`);
    const url = new URL(response.url);
    const match = /^\/cai2761m\/auratranslate\/releases\/tag\/([^/]+)\/?$/i.exec(url.pathname);
    if (url.origin !== "https://github.com" || !match) throw new Error("无法获取最新发布版本。");
    return updateReleaseFromTag(decodeURIComponent(match[1]));
}

async function getUpdateStatus() {
    const saved = await storageGet({auraUpdateCheck: null, auraUpdateDismissedVersion: ""});
    const cached = saved.auraUpdateCheck;
    const currentVersion = chrome.runtime.getManifest().version;
    const release = cached?.release || null;
    const available = !!release && isNewerUpdateVersion(release.version, currentVersion);
    return {
        ok: true, currentVersion, release, available,
        dismissed: available && saved.auraUpdateDismissedVersion === release.version,
        checkedAt: cached?.checkedAt || 0,
        error: cached?.error || "",
    };
}

async function updateReleaseBadge(status) {
    if (!chrome.action?.setBadgeText) return;
    try {
        await chrome.action.setBadgeText({text: status.available ? "NEW" : ""});
        if (status.available) await chrome.action.setBadgeBackgroundColor?.({color: "#0e7490"});
    } catch {
        // Some Android browsers do not display action badges.
    }
}

function checkForUpdates(force = false) {
    if (updateCheckInFlight) return updateCheckInFlight;
    updateCheckInFlight = (async () => {
        const {auraUpdateCheck: cached} = await storageGet({auraUpdateCheck: null});
        const age = Date.now() - (cached?.attemptedAt || 0);
        const interval = cached?.error ? UPDATE_RETRY_MS : UPDATE_INTERVAL_MS;
        if (!force && cached && age >= 0 && age < interval) {
            const status = await getUpdateStatus();
            await updateReleaseBadge(status);
            return status;
        }
        const attemptedAt = Date.now();
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 15000);
        let result;
        try {
            const response = await fetch(UPDATE_API_URL, {
                headers: {Accept: "application/vnd.github+json"},
                cache: "no-store", credentials: "omit", signal: controller.signal,
            });
            let release = null;
            if (response.status === 403 || response.status === 429) {
                release = await checkUpdateReleasePage(controller.signal);
            } else if (response.status !== 404) {
                if (!response.ok) {
                    throw new Error(`更新服务返回 HTTP ${response.status}`);
                }
                const data = await response.json();
                if (!data || typeof data !== "object" || typeof data.tag_name !== "string") {
                    throw new Error("更新服务返回了无效的版本信息。");
                }
                if (!data.draft && !data.prerelease) {
                    release = updateReleaseFromTag(data.tag_name, data.body);
                }
            }
            result = {attemptedAt, checkedAt: Date.now(), release, error: ""};
        } catch (error) {
            result = {
                ...cached, attemptedAt,
                error: controller.signal.aborted ? "检查更新超时，请稍后重试。"
                    : `无法检查更新：${error.message || String(error)}`,
            };
        } finally {
            clearTimeout(timer);
        }
        await storageSet({auraUpdateCheck: result});
        const status = await getUpdateStatus();
        await updateReleaseBadge(status);
        return status;
    })().finally(() => { updateCheckInFlight = null; });
    return updateCheckInFlight;
}

async function handleUpdateMessage(message) {
    if (message.type === "UPDATE_CHECK") return checkForUpdates(message.force === true);
    if (message.type === "UPDATE_DISMISS") {
        const status = await getUpdateStatus();
        // Do not let a stale dialog dismiss a later release discovered meanwhile.
        if (status.release?.version === message.version) {
            await storageSet({auraUpdateDismissedVersion: message.version});
        }
    }
    return getUpdateStatus();
}

function initializeUpdateChecks() {
    if (!chrome.alarms) return;
    const run = () => checkForUpdates().catch(() => {});
    chrome.alarms.onAlarm.addListener((alarm) => {
        if (alarm.name === UPDATE_ALARM) run();
    });
    chrome.runtime.onStartup?.addListener(run);
    chrome.runtime.onInstalled?.addListener(run);
    // Recreate missing alarms after a browser/extension restart. A periodic alarm
    // wakes MV3 workers; an in-memory interval cannot do that reliably.
    chrome.alarms.get(UPDATE_ALARM, (alarm) => {
        if (chrome.runtime.lastError) return;
        if (!alarm) chrome.alarms.create(UPDATE_ALARM, {delayInMinutes: 1, periodInMinutes: 60});
    });
}

initializeUpdateChecks();
