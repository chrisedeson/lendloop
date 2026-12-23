import { CATEGORIES, type Category } from "@/convex/lib/constants";

/** Today's date in the user's time zone, as "YYYY-MM-DD". */
export function localToday(): string {
  const now = new Date();
  const offsetMs = now.getTimezoneOffset() * 60_000;
  return new Date(now.getTime() - offsetMs).toISOString().slice(0, 10);
}

const dayFormat = new Intl.DateTimeFormat("en", {
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});

/** "Mar 3" or "Mar 3 to Mar 7". Dates are calendar days, so format in UTC. */
export function formatRange(startDate: string, endDate: string): string {
  const start = dayFormat.format(new Date(`${startDate}T00:00:00Z`));
  if (startDate === endDate) return start;
  return `${start} to ${dayFormat.format(new Date(`${endDate}T00:00:00Z`))}`;
}

const relative = new Intl.RelativeTimeFormat("en", { numeric: "auto" });

/** "2 days ago", "5 minutes ago", "just now". */
export function timeAgo(timestamp: number, now = Date.now()): string {
  const seconds = Math.round((timestamp - now) / 1000);
  if (Math.abs(seconds) < 45) return "just now";
  const units: [Intl.RelativeTimeFormatUnit, number][] = [
    ["day", 86_400],
    ["hour", 3_600],
    ["minute", 60],
  ];
  for (const [unit, size] of units) {
    if (Math.abs(seconds) >= size) {
      return relative.format(Math.round(seconds / size), unit);
    }
  }
  return relative.format(seconds, "second");
}

export function categoryLabel(category: Category): string {
  return CATEGORIES[category];
}
