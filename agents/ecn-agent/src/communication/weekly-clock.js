import { localDay } from "../approval-monitor/clock.js";

const hour = 3600000, day = 24 * hour, week = 7 * day;
const nyHour = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "2-digit", hourCycle: "h23" });

export function nextMondayDue(input) {
  const { now, since, lastSent = null, latestDate = null, promiseDay = null } = input ?? {};
  if (![now, since].every(ms => Number.isSafeInteger(ms) && localDay(ms)) ||
      (lastSent !== null && (typeof lastSent !== "string" || lastSent.length <= 10 || !localDay(lastSent))) ||
      [latestDate,promiseDay].some(value=>value!==null &&
        (typeof value!=="string" || value.length!==10 || !localDay(value)))) return null;

  // Full elapsed weeks for known timestamps, calendar weeks for handwritten dates.
  const threshold = Math.max(since, lastSent ? Date.parse(lastSent) : since) + week;
  // Give the assignee the entire promised local day, even when it is a Monday.
  const firstDay = Math.max(Date.parse(localDay(now)), Date.parse(localDay(threshold)),
    latestDate ? Date.parse(latestDate) + week : -Infinity,
    promiseDay ? Date.parse(promiseDay) + day : -Infinity);
  const monday = firstDay + (8 - new Date(firstDay).getUTCDay()) % 7 * day;
  if (!Number.isFinite(monday) || monday >= Date.parse("9999-12-31")) return null;

  // Probe Monday itself so the offset is correct after either Sunday DST change.
  const noonUtc = monday + 12 * hour;
  const opening = noonUtc + (9 - Number(nyHour.format(noonUtc))) * hour;
  return new Date(Math.max(opening, threshold)).toISOString();
}
