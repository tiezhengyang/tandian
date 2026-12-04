const DAY = 86400000;
const SHANGHAI_OFFSET = 8 * 3600000;
const localDate = time => new Date(time + SHANGHAI_OFFSET);
const shanghaiDate = time => localDate(time).toISOString().slice(0, 10);

function periodWindow(period, now = Date.now(), date) {
  const end = now + 1;
  if (date !== undefined && period !== 'day') return null;
  const today = Math.floor((now + SHANGHAI_OFFSET) / DAY) * DAY - SHANGHAI_OFFSET;
  if (period === 'day') {
    let start = today;
    if (date !== undefined) {
      if (typeof date !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(date)) return null;
      start = Date.parse(date + 'T00:00:00+08:00');
      if (!Number.isFinite(start) || start > today || shanghaiDate(start) !== date) return null;
    }
    return { start, end: Math.min(end, start + DAY) };
  }
  if (period === 'all') return { start: null, end };
  if (period === '7d') return { start: today - 6 * DAY, end };
  if (period !== '1m' && period !== '6m') return null;
  // Use the same local day of the target month, clamping to its last day.
  const boundary = localDate(today + DAY);
  const targetDay = boundary.getUTCDate();
  boundary.setUTCDate(1);
  boundary.setUTCMonth(boundary.getUTCMonth() - (period === '1m' ? 1 : 6) + 1);
  boundary.setUTCDate(0);
  boundary.setUTCDate(Math.min(targetDay, boundary.getUTCDate()));
  return { start: boundary.getTime() - SHANGHAI_OFFSET, end };
}

const timeFormats = { hour: '%H', day: '%Y-%m-%d', month: '%Y-%m', year: '%Y' };
function trendGrain(period, first, end) {
  if (period === 'day') return 'hour';
  if (period === '6m') return 'month';
  if (period !== 'all' || first == null || end - first <= 31 * DAY) return 'day';
  return end - first <= 731 * DAY ? 'month' : 'year';
}

function fillTrend(rows, grain, first, end) {
  if (first == null) return [];
  const byKey = new Map(rows.map(row => [row.day, row]));
  const cursor = localDate(first);
  cursor.setUTCMinutes(0, 0, 0);
  if (grain !== 'hour') cursor.setUTCHours(0);
  if (grain === 'month' || grain === 'year') cursor.setUTCDate(1);
  if (grain === 'year') cursor.setUTCMonth(0);
  const trend = [];
  while (cursor.getTime() < end + SHANGHAI_OFFSET) {
    const iso = cursor.toISOString();
    const day = grain === 'hour' ? iso.slice(11, 13) : iso.slice(0, {day:10, month:7, year:4}[grain]);
    trend.push(byKey.get(day) || { day, total: 0, ready: 0, failed: 0 });
    if (grain === 'year') cursor.setUTCFullYear(cursor.getUTCFullYear() + 1);
    else if (grain === 'month') cursor.setUTCMonth(cursor.getUTCMonth() + 1);
    else if (grain === 'day') cursor.setUTCDate(cursor.getUTCDate() + 1);
    else cursor.setUTCHours(cursor.getUTCHours() + 1);
  }
  return trend;
}

module.exports = { periodWindow, shanghaiDate, timeFormats, trendGrain, fillTrend };
