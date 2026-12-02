import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { PlaudClient } from '../src/client.js';
import { PlaudAuth } from '../src/auth.js';
import { PlaudConfig } from '../src/config.js';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';

// Plaud migrated accounts to its 4.0 backend (old API switched off ~2026-11-02 for
// migrated accounts): legacy /file/... endpoints answer HTTP 200 with
// {"status":-1800907,"msg":"Account migrated to 4.0..."}. Before this fix
// listRecordings() read that as an empty list and every sync said "Already up to date".

const mockFetch = vi.fn();
vi.stubGlobal('fetch', mockFetch);
const ok = (body: any) => ({ ok: true, status: 200, json: async () => body, arrayBuffer: async () => new ArrayBuffer(0) });
const MIGRATED = { status: -1800907, msg: 'Account migrated to 4.0. Please update and reinitialize.' };

describe('PlaudClient on a Plaud 4.0 account', () => {
  let tmpDir: string;
  let client: PlaudClient;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'plaud-v4-'));
    const config = new PlaudConfig(tmpDir);
    const exp = Math.floor(Date.now() / 1000) + 300 * 86400;
    const payload = Buffer.from(JSON.stringify({ sub: 'abc', exp, iat: 1 })).toString('base64url');
    config.saveCredentials({ email: 't@t.com', password: 'p', region: 'eu' });
    config.saveToken({ accessToken: `h.${payload}.s`, tokenType: 'Bearer', issuedAt: Date.now(), expiresAt: exp * 1000 });
    client = new PlaudClient(new PlaudAuth(config), 'eu');
    mockFetch.mockReset();
  });
  afterEach(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  it('falls back to /file-app/v4/recordings/all, paginating by cursor', async () => {
    mockFetch
      .mockResolvedValueOnce(ok(MIGRATED))
      .mockResolvedValueOnce(ok({ status: 0, data: { next_cursor: 'C2', items: [
        { file_id: 'of_0123456789abcdef0123456789abcdef', node_id: 'on_f_x', name: '2026-11-20 10:30:01',
          created_at_show_ms: 1763631001000, duration_ms: 2100000 },
      ] } }))
      .mockResolvedValueOnce(ok({ status: 0, data: { next_cursor: '', items: [
        { file_id: 'f_01abc', node_id: 'n_01abc', name: 'Weekly sync', created_at_show_ms: 1764489488314, duration_ms: 556200 },
        { node_id: 'n_folder', name: 'not a file' },
      ] } }));
    const recs = await client.listRecordings();
    expect(mockFetch.mock.calls[1][0]).toContain('/file-app/v4/recordings/all');
    expect(mockFetch.mock.calls[2][0]).toContain('cursor=C2');
    expect(recs.map(r => r.id)).toEqual(['0123456789abcdef0123456789abcdef', 'f_01abc']);
    expect(recs[0].v4_file_id).toBe('of_0123456789abcdef0123456789abcdef');
    expect(recs[1]).toMatchObject({ filename: 'Weekly sync', start_time: 1764489488314, duration: 556200, is_trash: false });
  });

  it('throws on an unexpected API status instead of returning an empty list', async () => {
    mockFetch.mockResolvedValueOnce(ok({ status: -1234, msg: 'something new' }));
    await expect(client.listRecordings()).rejects.toThrow(/-1234/);
  });

  it('throws if the 4.0 list itself fails', async () => {
    mockFetch.mockResolvedValueOnce(ok(MIGRATED)).mockResolvedValueOnce(ok({ status: -5, msg: 'nope' }));
    await expect(client.listRecordings()).rejects.toThrow(/-5/);
  });

  it('gets a 4.0 audio URL, preferring the transcoded MP3', async () => {
    mockFetch.mockResolvedValueOnce(ok({ status: 0, data: { objects: [
      { object_type: 'AUDIO', mime_type: 'audio/ogg', content_url: 'https://s3/raw.ogg' },
      { object_type: 'AUDIO_TRANSCODED', mime_type: 'audio/mpeg', content_url: 'https://s3/t.mp3' },
    ] } }));
    expect(await client.getAudioUrlV4('f_01abc')).toEqual({ url: 'https://s3/t.mp3', ext: 'mp3' });
    expect(mockFetch.mock.calls[0][0]).toContain('/file-app/v4/files/detail/f_01abc');
  });

  it('falls back to raw ogg audio and resolves a content_id when there is no URL', async () => {
    mockFetch
      .mockResolvedValueOnce(ok({ status: 0, data: { objects: [
        { object_type: 'MARK_MEMO', mime_type: 'text/x', content_url: 'https://s3/memo' },
        { object_type: 'AUDIO', mime_type: 'audio/ogg', content_id: 'cid-1' },
      ] } }))
      .mockResolvedValueOnce(ok({ status: 0, data: { url_map: { 'cid-1': 'https://s3/raw.ogg' } } }));
    expect(await client.getAudioUrlV4('of_abc')).toEqual({ url: 'https://s3/raw.ogg', ext: 'ogg' });
    expect(mockFetch.mock.calls[1][0]).toContain('/file-app/v4/files/content/url');
    expect(JSON.parse(mockFetch.mock.calls[1][1].body)).toEqual({ content_ids: ['cid-1'] });
  });

  it('throws when a 4.0 recording has no audio object', async () => {
    mockFetch.mockResolvedValueOnce(ok({ status: 0, data: { objects: [] } }));
    await expect(client.getAudioUrlV4('f_x')).rejects.toThrow(/no audio/i);
  });
});
