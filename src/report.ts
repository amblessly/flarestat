// Each command is one base query plus a list of sections. A new command is a row here, not new query code.
import { ALL_ROWS, type Dimension, type Range, type Report, type Row, type Section, type UnknownRow } from "./query.ts";

// The dimensions that `flarestat top` accepts, by the plural word a person types.
export const TOP_DIMENSIONS = {
	paths: "path",
	referrers: "referrer",
	countries: "country",
	devices: "device",
	browsers: "browser",
} as const satisfies Record<string, Dimension>;
export type TopDimension = keyof typeof TOP_DIMENSIONS;

export const PERIODS = ["day", "week"] as const;
export type Period = (typeof PERIODS)[number];

export type Command =
	| { name: "summary" }
	| { name: "views"; by: Period }
	| { name: "top"; dimension: TopDimension; limit: number }
	| { name: "page"; path: string }
	| { name: "sites" };

// An ungrouped selection returns one row at most, so its limit changes nothing but the server's behaviour:
// with the --site OR filter, Cloudflare answered no rows at limit 1 and the totals at limit 2 and above.
const totals: Section = { name: "totals", groupBy: null, limit: ALL_ROWS };

export function sectionsFor(command: Command): Section[] {
	switch (command.name) {
		case "summary":
			return [
				totals,
				{ name: "paths", groupBy: "path", limit: 5 },
				{ name: "referrers", groupBy: "referrer", limit: 5 },
				{ name: "countries", groupBy: "country", limit: 5 },
			];
		case "views":
			return [totals, { name: command.by === "day" ? "days" : "weeks", groupBy: "date", limit: ALL_ROWS }];
		case "top":
			return [totals, { name: command.dimension, groupBy: TOP_DIMENSIONS[command.dimension], limit: command.limit }];
		case "page":
			return [
				totals,
				{ name: "days", groupBy: "date", limit: ALL_ROWS },
				{ name: "referrers", groupBy: "referrer", limit: 10 },
				{ name: "countries", groupBy: "country", limit: 10 },
			];
		case "sites":
			return [totals, { name: "hosts", groupBy: "host", limit: 50 }];
	}
}

// The line that ends the table when the totals come back empty.
export function emptyHint(command: Command): string {
	switch (command.name) {
		case "page":
			return (
				`No page views matched the path ${command.path} exactly. The path must match exactly, including a trailing slash. ` +
				"Run flarestat top paths to see the recorded paths."
			);
		case "sites":
			return "Try a wider range with --days or --from.";
		default:
			return "Check the range and --site. Run flarestat sites to see the hosts that send data.";
	}
}

const DAY_MS = 86_400_000;
const dayKey = (time: number) => new Date(time).toISOString().slice(0, 10);

// One row for every UTC day the range touches. The API omits days with no events. Exact data makes an omitted day
// a real 0. A sample can miss a day that had traffic, so before exactSince it is unknown.
export function fillDays(rows: (Row | UnknownRow)[], range: Range, exactSince: Date | null): (Row | UnknownRow)[] {
	const byDay = new Map(rows.map((row) => [row.key, row]));
	const filled: (Row | UnknownRow)[] = [];
	const last = Math.floor((range.to.getTime() - 1) / DAY_MS) * DAY_MS;
	for (let day = Math.floor(range.from.getTime() / DAY_MS) * DAY_MS; day <= last; day += DAY_MS) {
		const key = dayKey(day);
		const exact = exactSince !== null && day + DAY_MS > exactSince.getTime();
		const counts = exact ? { views: 0, visits: 0 } : { views: null, visits: null };
		filled.push(byDay.get(key) ?? { key, ...counts, sampleInterval: null });
	}
	return filled;
}

// Groups filled days into weeks that start on Monday in UTC, keyed by the Monday's date. The interval is total
// views over the recorded events, the same rule that merges chunks. A week that adds up to 0 with a day unknown is unknown.
export function toWeeks(days: (Row | UnknownRow)[]): (Row | UnknownRow)[] {
	const weeks = new Map<string, { views: number; visits: number; recorded: number; partial: boolean }>();
	for (const day of days) {
		const time = Date.parse(`${day.key}T00:00:00.000Z`);
		const monday = dayKey(time - ((new Date(time).getUTCDay() + 6) % 7) * DAY_MS);
		const week = weeks.get(monday) ?? { views: 0, visits: 0, recorded: 0, partial: false };
		week.partial ||= day.views === null;
		week.views += day.views ?? 0;
		week.visits += day.visits ?? 0;
		week.recorded += day.sampleInterval === null ? 0 : day.views / day.sampleInterval;
		weeks.set(monday, week);
	}
	return [...weeks].map(([key, { views, visits, recorded, partial }]) =>
		partial && views === 0
			? { key, views: null, visits: null, sampleInterval: null }
			: { key, views, visits, sampleInterval: recorded === 0 ? null : views / recorded },
	);
}

// The date section, if the report has one, with the omitted days filled and grouped by the period.
export function byPeriod(report: Report, by: Period): Report {
	const sections = report.sections.map((section) => {
		if (section.groupBy !== "date") return section;
		const days = fillDays(section.rows, report.query.range, report.exactSince);
		return { ...section, rows: by === "day" ? days : toWeeks(days) };
	});
	return { ...report, sections };
}
