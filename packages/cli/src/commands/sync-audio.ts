import * as fs from 'fs';
import * as path from 'path';
import { PlaudConfig, PlaudAuth, PlaudClient } from '@plaud/core';

// Dedup state lives OUTSIDE the sync folder deliberately: the sync folder
// (e.g. call-pipeline's inbox/) is a work queue - a downstream pipeline
// moves files out of it once processed (inbox/ -> processing/ -> done/ or
// failed/). Checking "does the file still exist in folder/" (what sync.ts
// does for transcripts) would treat every already-processed recording as
// new again on the next run, since it always drains back out of folder/.
// Tracking synced IDs in <folder>/../.plaud_audio_synced.json instead means
// each recording is fetched at most once, independent of what the
// downstream pipeline later does with the file.
function stateFilePath(folder: string): string {
  return path.join(folder, '..', '.plaud_audio_synced.json');
}

function loadSyncedIds(statePath: string): Set<string> {
  try {
    const raw = fs.readFileSync(statePath, 'utf-8');
    return new Set(Object.keys(JSON.parse(raw)));
  } catch {
    return new Set();
  }
}

function markSynced(statePath: string, id: string): void {
  let state: Record<string, string> = {};
  try {
    state = JSON.parse(fs.readFileSync(statePath, 'utf-8'));
  } catch {
    // no state file yet, or unreadable - start fresh
  }
  state[id] = new Date().toISOString();
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2));
}

export async function syncAudioCommand(args: string[]): Promise<void> {
  const folder = args[0];
  if (!folder) {
    console.error('Usage: plaud sync-audio <folder>');
    process.exit(1);
  }

  const config = new PlaudConfig();
  const creds = config.getCredentials();
  const auth = new PlaudAuth(config);
  const client = new PlaudClient(auth, creds?.region ?? 'eu');

  fs.mkdirSync(folder, { recursive: true });
  const statePath = stateFilePath(folder);
  const synced = loadSyncedIds(statePath);

  const recordings = await client.listRecordings();
  console.log(`Found ${recordings.length} recording(s). Checking for new ones...`);

  let fetched = 0;
  let failed = 0;
  for (const rec of recordings) {
    if (synced.has(rec.id)) continue;

    console.log(`Fetching audio: ${rec.filename} (${rec.id})...`);
    try {
      const date = new Date(rec.start_time).toISOString().slice(0, 10);
      const slug = rec.filename?.replace(/[^a-zA-Z0-9]+/g, '_').slice(0, 50) || rec.id;

      // Prefer MP3 (matches download.ts): smaller/more compatible than raw
      // Opus, and ffprobe/ffmpeg downstream handle it without surprises.
      const mp3Url = await client.getMp3Url(rec.id);
      let buffer: ArrayBuffer;
      let ext = 'opus';
      if (mp3Url) {
        const res = await fetch(mp3Url);
        buffer = await res.arrayBuffer();
        ext = 'mp3';
      } else {
        buffer = await client.downloadAudio(rec.id);
      }

      const audioFile = path.join(folder, `${date}_${slug}_${rec.id}.${ext}`);
      fs.writeFileSync(audioFile, Buffer.from(buffer));
      markSynced(statePath, rec.id);
      synced.add(rec.id);
      fetched++;
    } catch (err: any) {
      // One recording failing to download shouldn't abort the whole batch -
      // leave it unmarked so the next run retries it.
      console.error(`  WARNING: failed to fetch ${rec.id}: ${err.message}`);
      failed++;
    }
  }

  const parts: string[] = [];
  if (fetched > 0) parts.push(`fetched ${fetched} new recording(s)`);
  if (failed > 0) parts.push(`${failed} failed (will retry next run)`);
  console.log(parts.length > 0 ? parts.join(', ') + '.' : 'Already up to date.');
}
