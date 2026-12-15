import { t } from "../i18n.js";
const defaultZone = "America/New_York";
const dayMs = 86400000;
const formatters = new Map();

function calendar(timeZone) {
  if (typeof timeZone !== "string" || !timeZone || /^[+-]/.test(timeZone)) return null;
  if (!formatters.has(timeZone)) {
    try {
      formatters.set(timeZone, new Intl.DateTimeFormat("en-US", {
        timeZone, year:"numeric", month:"2-digit", day:"2-digit",
      }));
    } catch { return null; }
  }
  return formatters.get(timeZone);
}

// Use UTC exclusively for arithmetic on calendar dates, never to measure
// elapsed hours between local midnights (which can be 23 or 25 hours apart).
function dateIndex(day) {
  if (typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const ms = Date.parse(day + "T00:00:00Z");
  if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0,10) !== day) return null;
  return ms / dayMs;
}

function localIndex(value, formatter) {
  if (typeof value === "string") {
    if (value.length === 10) return dateIndex(value);
    if (!/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/i.test(value) ||
        dateIndex(value.slice(0,10)) === null) return null;
    value = Date.parse(value);
  }
  if (!Number.isFinite(value) || !Number.isFinite(new Date(value).valueOf())) return null;
  const parts = Object.fromEntries(formatter.formatToParts(value).map(part => [part.type,part.value]));
  return dateIndex(parts.year.padStart(4,"0")+"-"+parts.month+"-"+parts.day);
}

export function localDay(value,timeZone=defaultZone) {
  const formatter=calendar(timeZone);
  const index=formatter && localIndex(value,formatter);
  return index===null ? null : new Date(index*dayMs).toISOString().slice(0,10);
}

function weekday(index) {
  const day = new Date(index * dayMs).getUTCDay();
  return day !== 0 && day !== 6;
}

// The start date is day zero. Count Monday–Friday in (start, today].
export function workingDays(since, now, timeZone=defaultZone, holidays=[]) {
  const formatter = calendar(timeZone);
  if (!formatter || !Array.isArray(holidays)) return null;
  const start = localIndex(since,formatter), end = localIndex(now,formatter);
  if (start === null || end === null) return null;
  if (end <= start) return 0;
  const weeks = Math.floor((end-start)/7);
  let count = weeks * 5;
  for (let day=start+weeks*7+1; day<=end; day++) if (weekday(day)) count++;
  for (const holiday of new Set(holidays)) {
    const day = dateIndex(holiday);
    if (day === null) return null;
    if (day > start && day <= end && weekday(day)) count--;
  }
  return count;
}

export function monitorSettings(env={}) {
  const days = String(env.JARVIS_APPROVAL_MONITOR_DAYS ?? "").trim() || "3,5,10";
  const values = days.split(",").map(s=>s.trim());
  const thresholds = values.map(Number);
  if (values.length !== 3 || values.some((value,i)=>!/^[1-9]\d*$/.test(value) ||
      !Number.isSafeInteger(thresholds[i]) || (i>0 && thresholds[i]<=thresholds[i-1]))) {
    throw new Error(t("Для JARVIS_APPROVAL_MONITOR_DAYS укажи три возрастающих целых числа рабочих дней, например 3,5,10.","Set JARVIS_APPROVAL_MONITOR_DAYS to three increasing whole numbers of business days, such as 3,5,10."));
  }
  const timeZone = String(env.JARVIS_APPROVAL_MONITOR_TZ ?? "").trim() || defaultZone;
  if (!calendar(timeZone)) throw new Error(t("Для JARVIS_APPROVAL_MONITOR_TZ укажи часовой пояс IANA, например America/New_York.","Set JARVIS_APPROVAL_MONITOR_TZ to an IANA time zone such as America/New_York."));
  const dates = String(env.JARVIS_APPROVAL_MONITOR_HOLIDAYS ?? "").trim();
  const holidays = dates ? [...new Set(dates.split(",").map(s=>s.trim()))] : [];
  if (holidays.some(date=>dateIndex(date)===null)) {
    throw new Error(t("Для JARVIS_APPROVAL_MONITOR_HOLIDAYS укажи даты в формате YYYY-MM-DD через запятую.","Set JARVIS_APPROVAL_MONITOR_HOLIDAYS to a comma-separated list of dates in YYYY-MM-DD format."));
  }
  return {thresholds,timeZone,holidays};
}
