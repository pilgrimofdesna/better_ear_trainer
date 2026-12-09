import { signal } from '@preact/signals';
import { useEffect } from 'preact/hooks';
import { Home } from './Home';
import { Trainer } from './Trainer';
import { ChordTrainer } from './ChordTrainer';
import { Stats } from './Stats';
import { SettingsPage } from './SettingsPage';
import { minimizeApp, onBackButton } from '../data/native';

export type Route = 'home' | 'single' | 'dictation' | 'chord' | 'stats' | 'settings';
export const route = signal<Route>('home');

export function go(r: Route) {
  route.value = r;
  scrollTo(0, 0);
}

export function App() {
  // Android back gesture (app only): any page goes Home, as 끝내기 and ← 홈 do (leaving a
  // trainer unmounts it, which stops the sound and closes the session); Home leaves the app.
  useEffect(() => onBackButton(() => (route.value === 'home' ? minimizeApp() : go('home'))), []);
  switch (route.value) {
    case 'single':
      return <Trainer exercise="single" />;
    case 'dictation':
      return <Trainer exercise="dictation" />;
    case 'chord':
      return <ChordTrainer />;
    case 'stats':
      return <Stats />;
    case 'settings':
      return <SettingsPage />;
    default:
      return <Home />;
  }
}
