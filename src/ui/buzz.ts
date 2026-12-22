import { settings } from '../settings';

/** A tap answered, or a miss, felt in the hand. Android asks the app itself for the permission (AndroidManifest.xml). */
export const TAP = 8;
export const MISS = [25, 50, 25];
export const buzz = (pattern: number | number[]) => void (settings.value.vibrate && navigator.vibrate?.(pattern));
