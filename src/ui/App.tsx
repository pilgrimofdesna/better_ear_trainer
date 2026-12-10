import { signal } from '@preact/signals';
import { Home } from './Home';
import { Trainer } from './Trainer';
import { Stats } from './Stats';
import { SettingsPage } from './SettingsPage';
import type { ExerciseKind } from '../data/db';

export type Route = 'home' | ExerciseKind | 'stats' | 'settings';
export const route = signal<Route>('home');

export function go(r: Route) {
  route.value = r;
  scrollTo(0, 0);
}

export function App() {
  switch (route.value) {
    case 'single':
    case 'dictation':
    case 'poly2':
    case 'pad':
    case 'guidetone':
      return <Trainer key={route.value} exercise={route.value} />;
    case 'stats':
      return <Stats />;
    case 'settings':
      return <SettingsPage />;
    default:
      return <Home />;
  }
}
