// Inside the claude.ai artifact viewer the page can't hand out files itself. There it
// saves backups through the viewer's `downloads` capability and can copy the log into the
// artifact's own database (`db`), where the Claude session that built the app reads it.
import { exportBackupText } from './db';

interface ClaudeRuntime {
  use(name: string): Promise<any>;
}
const runtime = (): ClaudeRuntime | undefined => (window as unknown as { claude?: ClaudeRuntime }).claude;

/** True when the page runs inside the artifact viewer. */
export const inViewer = () => typeof runtime()?.use === 'function';

function deviceId(): string {
  const KEY = 'stellar-ear.device';
  try {
    let id = localStorage.getItem(KEY);
    if (!id) {
      id = Math.random().toString(36).slice(2, 10);
      localStorage.setItem(KEY, id);
    }
    return id;
  } catch {
    return 'nostore';
  }
}

/**
 * Copy the whole log to the artifact database as chunked documents `logs/<device>-<part>`
 * (a document holds at most 256 KiB). Each upload replaces this device's previous one.
 */
export async function uploadLog(): Promise<{ lines: number; parts: number }> {
  const db = await runtime()?.use('db');
  if (!db) throw new Error('unavailable');
  const lines = (await exportBackupText()).split('\n');
  const chunks: string[][] = [[]];
  let size = 0;
  for (const line of lines) {
    if (size + line.length > 150_000 && chunks[chunks.length - 1].length) {
      chunks.push([]);
      size = 0;
    }
    chunks[chunks.length - 1].push(line);
    size += line.length + 1;
  }
  const device = deviceId();
  const uploadedAt = Date.now();
  for (let i = 0; i < chunks.length; i++) {
    // one write at a time
    await db.doc(`logs/${device}-${String(i).padStart(4, '0')}`).set({
      device,
      part: i,
      parts: chunks.length,
      uploadedAt,
      userAgent: navigator.userAgent,
      lines: chunks[i],
    });
  }
  return { lines: lines.length, parts: chunks.length };
}

/** Save a text backup through the viewer (it asks the person to confirm). */
export async function saveViaViewer(filename: string, data: string): Promise<void> {
  const downloads = await runtime()?.use('downloads');
  if (!downloads) throw new Error('unavailable');
  await downloads.save({ filename, data });
}
