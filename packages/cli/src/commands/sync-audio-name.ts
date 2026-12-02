// File naming for sync-audio. call-pipeline derives each call's slug from
// "YYYY-MM-DD_YYYY_MM_DD_HH_MM_SS_<id>", which used to come from Plaud's default
// (local-time) recording names. Plaud 4.0 may give recordings AI titles instead,
// so a non-date name is replaced by the recording's local start time.

const DATE_NAME = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;

function localStamp(ms: number, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(ms));
  const g = (t: string) => parts.find(p => p.type === t)?.value ?? '00';
  return `${g('year')}-${g('month')}-${g('day')} ${g('hour')}:${g('minute')}:${g('second')}`;
}

export function audioFileName(
  rec: { id: string; filename?: string; start_time: number },
  ext: string,
  timeZone: string = Intl.DateTimeFormat().resolvedOptions().timeZone,
): string {
  const date = new Date(rec.start_time).toISOString().slice(0, 10);
  const name = rec.filename && DATE_NAME.test(rec.filename) ? rec.filename : localStamp(rec.start_time, timeZone);
  const slug = name.replace(/[^a-zA-Z0-9]+/g, '_').slice(0, 50) || rec.id;
  return `${date}_${slug}_${rec.id}.${ext}`;
}

/** maxMinutes <= 0 means no limit. */
export function tooLong(rec: { duration: number }, maxMinutes: number): boolean {
  return maxMinutes > 0 && rec.duration > maxMinutes * 60000;
}
