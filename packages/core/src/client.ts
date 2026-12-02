import { PlaudAuth } from './auth.js';
import { BASE_URLS, PLAUD_V4_MIGRATED_STATUS, fetchRequester } from './types.js';
import type { PlaudRecording, PlaudRecordingDetail, PlaudUserInfo, Requester } from './types.js';

export class PlaudClient {
  private auth: PlaudAuth;
  private region: string;
  private requester: Requester;

  constructor(auth: PlaudAuth, region: string = 'us', requester: Requester = fetchRequester) {
    this.auth = auth;
    this.region = region;
    this.requester = requester;
  }

  private get baseUrl(): string {
    return BASE_URLS[this.region] ?? BASE_URLS['us'];
  }

  private async request(path: string, options?: { method?: string; headers?: Record<string, string>; body?: string }): Promise<any> {
    const token = await this.auth.getToken();
    const url = `${this.baseUrl}${path}`;
    const res = await this.requester({
      url,
      method: options?.method ?? 'GET',
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json',
        ...options?.headers,
      },
      body: options?.body,
    });

    if (!res.ok) {
      throw new Error(`Plaud API error: ${res.status}`);
    }

    const data = await res.json();

    // Handle region mismatch
    if (data?.status === -302 && data?.data?.domains?.api) {
      const domain: string = data.data.domains.api;
      this.region = domain.includes('euc1') ? 'eu' : 'us';
      return this.request(path, options);
    }

    return data;
  }

  async listRecordings(): Promise<PlaudRecording[]> {
    const data = await this.request('/file/simple/web');
    if (data?.status === PLAUD_V4_MIGRATED_STATUS || /migrated to 4\.0/i.test(String(data?.msg ?? ''))) {
      return this.listRecordingsV4();
    }
    // Never read an error answer as "no recordings" (that hid the 4.0 migration
    // for weeks: every sync printed "Already up to date").
    if (typeof data?.status === 'number' && data.status !== 0) {
      throw new Error(`Plaud API error listing recordings: status ${data.status} ${data.msg ?? ''}`.trim());
    }
    const list: PlaudRecording[] = data.data_file_list ?? data.data ?? [];
    return list.filter(r => !r.is_trash);
  }

  /** Plaud 4.0: GET /file-app/v4/recordings/all (cursor-paginated, newest first). */
  async listRecordingsV4(): Promise<PlaudRecording[]> {
    const out: PlaudRecording[] = [];
    let cursor = '';
    for (let page = 0; page < 400; page++) {
      const q = `sort_by=created&sort_order=desc&page_size=200${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
      const data = await this.request(`/file-app/v4/recordings/all?${q}`);
      if (data?.status !== 0) {
        throw new Error(`Plaud 4.0 API error listing recordings: status ${data?.status} ${data?.msg ?? ''}`.trim());
      }
      const items: any[] = data.data?.items ?? [];
      for (const it of items) {
        if (!it.file_id) continue;               // folders / non-file nodes
        const fileId: string = it.file_id;
        const duration = Number(it.duration_ms ?? 0);
        const start = Number(it.created_at_show_ms ?? 0);
        out.push({
          // Migrated recordings are of_<legacy id>: keep the legacy id so
          // anything already synced under it is recognised.
          id: fileId.startsWith('of_') ? fileId.slice(3) : fileId,
          filename: it.name ?? fileId,
          fullname: it.name ?? fileId,
          filesize: 0,
          duration,
          start_time: start,
          end_time: start + duration,
          is_trash: false,
          is_trans: false,
          is_summary: false,
          keywords: [],
          serial_number: '',
          v4_file_id: fileId,
        });
      }
      cursor = data.data?.next_cursor ?? '';
      if (!cursor || items.length === 0) return out;
    }
    throw new Error('Plaud 4.0 recordings list did not end after 400 pages');
  }

  /** Plaud 4.0 audio: presigned URL (expires ~1h) from /file-app/v4/files/detail. */
  async getAudioUrlV4(fileId: string): Promise<{ url: string; ext: string }> {
    const data = await this.request(`/file-app/v4/files/detail/${encodeURIComponent(fileId)}`);
    if (data?.status !== 0) {
      throw new Error(`Plaud 4.0 API error for ${fileId}: status ${data?.status} ${data?.msg ?? ''}`.trim());
    }
    const objects: any[] = data.data?.objects ?? [];
    const obj = objects.find(o => o.object_type === 'AUDIO_TRANSCODED') ?? objects.find(o => o.object_type === 'AUDIO');
    if (!obj) throw new Error(`Plaud 4.0: no audio object for ${fileId}`);
    let url: string | undefined = obj.content_url;
    if (!url && obj.content_id) {
      const r = await this.request('/file-app/v4/files/content/url', {
        method: 'POST', body: JSON.stringify({ content_ids: [obj.content_id] }),
      });
      url = r?.data?.url_map?.[obj.content_id];
    }
    if (!url) throw new Error(`Plaud 4.0: no audio URL for ${fileId}`);
    const mime = String(obj.mime_type ?? '');
    const ext = /mpeg|mp3/.test(mime) || obj.object_type === 'AUDIO_TRANSCODED' ? 'mp3'
      : /ogg|opus/.test(mime) ? 'ogg' : 'audio';
    return { url, ext };
  }

  async getRecording(id: string): Promise<PlaudRecordingDetail> {
    const data = await this.request(`/file/detail/${id}`);
    const raw = data.data ?? data;

    let transcript = '';
    const preDownload: any[] = raw.pre_download_content_list ?? [];
    for (const item of preDownload) {
      const content = item.data_content ?? '';
      if (content.length > transcript.length) transcript = content;
    }

    return {
      ...raw,
      id: raw.file_id ?? id,
      filename: raw.file_name ?? raw.filename ?? id,
      transcript,
    } as PlaudRecordingDetail;
  }

  async getUserInfo(): Promise<PlaudUserInfo> {
    const data = await this.request('/user/me');
    const user = data.data_user ?? data.data ?? data;
    return {
      id: user.id,
      nickname: user.nickname,
      email: user.email,
      country: user.country,
      membership_type: data.data_state?.membership_type ?? 'unknown',
    };
  }

  async downloadAudio(id: string): Promise<ArrayBuffer> {
    const token = await this.auth.getToken();
    const res = await this.requester({
      url: `${this.baseUrl}/file/download/${id}`,
      headers: { 'Authorization': `Bearer ${token}` },
    });
    if (!res.ok) throw new Error(`Download failed: ${res.status}`);
    return res.arrayBuffer();
  }

  async getMp3Url(id: string): Promise<string | null> {
    try {
      const data = await this.request(`/file/temp-url/${id}?is_opus=false`);
      return data?.url ?? data?.data?.url ?? data?.data ?? data?.temp_url ?? null;
    } catch {
      return null;
    }
  }
}
