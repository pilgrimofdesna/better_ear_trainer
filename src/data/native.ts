// The Android app (Capacitor). Its native bridge puts window.Capacitor on the page, with every
// native plugin under Capacitor.Plugins; nothing from @capacitor/* is bundled, because the plugin
// packages load their web fallbacks with dynamic imports and the published page must stay one
// script file. In a browser or the artifact viewer everything here is absent and does nothing.

interface Listener {
  remove: () => Promise<void> | void;
}
interface Bridge {
  isNativePlatform?: () => boolean;
  Plugins?: {
    Filesystem?: { writeFile: (o: { path: string; data: string; directory: string; encoding?: string }) => Promise<{ uri: string }> };
    Share?: { share: (o: { title?: string; files?: string[]; dialogTitle?: string }) => Promise<unknown> };
    App?: {
      addListener: (event: 'backButton', cb: () => void) => Listener | Promise<Listener>;
      minimizeApp: () => Promise<void>;
    };
  };
}

const bridge = (): Bridge | undefined => (globalThis as { Capacitor?: Bridge }).Capacitor;

/** Running inside the Android app. */
export const isNative = (): boolean => bridge()?.isNativePlatform?.() === true;

/**
 * Write a backup to the app's cache folder and open the Android share sheet for it (save to
 * Drive or Files, send to a chat). The cache folder is the one the app's file provider can share.
 */
export async function shareBackup(filename: string, text: string): Promise<'shared' | 'cancelled'> {
  const p = bridge()?.Plugins;
  if (!p?.Filesystem || !p.Share) throw new Error('native file sharing is not available');
  const { uri } = await p.Filesystem.writeFile({ path: filename, data: text, directory: 'CACHE', encoding: 'utf8' });
  try {
    await p.Share.share({ title: filename, files: [uri], dialogTitle: '백업 파일 보내기' });
    return 'shared';
  } catch (e) {
    // closing the share sheet without picking anything rejects with "Share canceled"
    if (String((e as Error)?.message ?? e).toLowerCase().includes('cancel')) return 'cancelled';
    throw e;
  }
}

/** Android's back gesture. Returns a function that removes the handler. */
export function onBackButton(handler: () => void): () => void {
  const app = bridge()?.Plugins?.App;
  if (!isNative() || !app) return () => {};
  const l = Promise.resolve(app.addListener('backButton', handler));
  return () => void l.then((x) => x.remove()).catch(() => {});
}

/** Back on the home screen: send the app to the background, as Android does for its own apps. */
export const minimizeApp = () => void bridge()?.Plugins?.App?.minimizeApp().catch(() => {});
