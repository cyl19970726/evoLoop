/**
 * What every view showing a page that is not ours is shut with: a partition of its own kept in memory, sandboxed, without Node, without a preload,
 * so that it can ask nothing of this application; every permission refused, nothing downloaded, no certificate given.
 */
import { session as sessions, type Session, type WebContents, type WebPreferences } from "electron";

export function shutPartition(name: string): Session {
  // No "persist:": what the page stores is in memory, and goes with the application.
  const partition = sessions.fromPartition(name);
  partition.setPermissionRequestHandler((_contents, _permission, answer) => answer(false));
  partition.setPermissionCheckHandler(() => false);
  partition.setDevicePermissionHandler(() => false);
  partition.on("will-download", event => event.preventDefault());
  return partition;
}

export const shutPreferences = (partition: Session): WebPreferences => ({ session: partition, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, webviewTag: false,
  spellcheck: false, navigateOnDragDrop: false, disableDialogs: true });

export function shutContents(contents: WebContents): void {
  // Traffic that does not go the partition's way does not go at all.
  contents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
  contents.on("will-attach-webview", event => event.preventDefault());
  // A site that asks who this computer is gets no certificate; left alone, the first one found would be given.
  contents.on("select-client-certificate", (event, _url, _list, answer) => { event.preventDefault(); (answer as () => void)(); });
}

/** `undefined` when it failed, or did not come in time. */
export const soon = <T>(work: Promise<T>, ms = 3000): Promise<T | undefined> => new Promise(done => {
  const late = setTimeout(() => done(undefined), ms);
  work.then(value => { clearTimeout(late); done(value); }, () => { clearTimeout(late); done(undefined); });
});
