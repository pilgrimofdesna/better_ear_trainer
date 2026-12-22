import { render } from 'preact';
import './styles.css';
import { App } from './ui/App';
import { startSky } from './ui/sky';
import { loadStars } from './ui/stars';
import { archiveOldTrials, requestPersistence } from './data/db';
import { isNative } from './data/native';
import { settings } from './settings';
import { loadVoices } from './audio/strings';

startSky(document.getElementById('sky') as HTMLCanvasElement);
render(<App />, document.getElementById('app')!);

// decode the recorded voices in use while the user is still on the first page
setTimeout(() => void loadVoices([...settings.value.timbres, ...(settings.value.progression.sound === 'strings' ? (['strings'] as const) : [])]), 400);

void requestPersistence();
void loadStars().catch((e) => console.error('stars not counted', e));
// keep the live table small; older trials move into gzip archives (nothing is dropped)
void archiveOldTrials(20000).catch(() => {});

// The Android app serves its files from the APK itself; a worker there could keep serving
// the old files after an update.
if ('serviceWorker' in navigator && import.meta.env.PROD && window.isSecureContext && !isNative()) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
} else if ('serviceWorker' in navigator && import.meta.env.DEV) {
  // `npm run serve` and the dev server share localhost:5173; keep the preview's worker out of dev
  navigator.serviceWorker
    .getRegistrations()
    .then((rs) => rs.forEach((r) => void r.unregister()))
    .catch(() => {});
}
