import { describe, it, expect } from 'vitest';
import { audioFileName, tooLong } from '../src/commands/sync-audio-name.js';

// call-pipeline derives each call's slug from "YYYY-MM-DD_YYYY_MM_DD_HH_MM_SS_<id>",
// which came from Plaud's default (local-time) recording names. Plaud 4.0 can give
// recordings AI titles instead, so the timestamp part must not depend on the name.
describe('audioFileName', () => {
  it('keeps the legacy format for date-named recordings', () => {
    const rec = { id: 'abc', filename: '2026-11-18 16:17:24', start_time: Date.UTC(2026, 10, 18, 15, 17, 24) };
    expect(audioFileName(rec, 'mp3', 'Europe/Berlin')).toBe('2026-11-18_2026_11_18_16_17_24_abc.mp3');
  });
  it('uses the local start time when the recording has a non-date title', () => {
    const rec = { id: 'f_01x', filename: 'Weekly sync with Ola', start_time: Date.UTC(2026, 10, 28, 9, 26, 5) };
    expect(audioFileName(rec, 'ogg', 'Europe/Berlin')).toBe('2026-11-28_2026_11_28_10_26_05_f_01x.ogg');
  });
});

describe('tooLong', () => {
  it('flags recordings over the limit', () => {
    expect(tooLong({ duration: 1381 * 60000 }, 240)).toBe(true);
    expect(tooLong({ duration: 45 * 60000 }, 240)).toBe(false);
    expect(tooLong({ duration: 1381 * 60000 }, 0)).toBe(false);   // 0 = no limit
  });
});
