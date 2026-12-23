import {Modal} from "./Modal";

export function UpdateNotice({updates, blocked = false}) {
    const release = updates.prompt;
    if (!release || blocked) return null;
    return (
        <Modal id="update-dialog" titleId="update-dialog-title" open onClose={updates.dismiss}
               className="update-modal" initialFocus="#update-later">
            <h2 id="update-dialog-title">发现新版本 v{release.version}</h2>
            <p className="update-description">当前版本 v{updates.status?.currentVersion}。前往发布页面下载并安装新版。</p>
            {release.notes && <pre className="update-notes">{release.notes}</pre>}
            {updates.error && <p className="update-error" role="status">{updates.error}</p>}
            <div className="update-actions">
                <button id="update-later" type="button" className="update-secondary" onClick={updates.dismiss}>稍后再说</button>
                <button id="update-download" type="button" className="update-primary" onClick={updates.openRelease}>前往更新</button>
            </div>
        </Modal>
    );
}
