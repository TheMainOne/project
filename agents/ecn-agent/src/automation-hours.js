// Shared with the Node 18 monitoring site. Always use the plant's local clock,
// including DST transitions, regardless of the operating system time zone.
const clock = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York", weekday: "short", hour: "2-digit", hourCycle: "h23",
});

export function inAutomationHours(at = Date.now()) {
  const { weekday, hour } = Object.fromEntries(clock.formatToParts(at).map(p => [p.type, p.value]));
  return weekday !== "Sat" && weekday !== "Sun" && Number(hour) >= 8 && Number(hour) < 18;
}
