export const weekdays = [
	"sunday",
	"monday",
	"tuesday",
	"wednesday",
	"thursday",
	"friday",
	"saturday",
] as const;
export type Weekday = (typeof weekdays)[number];

/** Minutes since midnight, [start, end). Indexed by `Date.getUTCDay()` (0 = Sunday). */
export type WeeklySchedule = [number, number][][];

export interface ReviewClock {
	hours: number;
	schedule: WeeklySchedule;
	timeZone: string;
}

export const defaultWorkingHours: Record<Weekday, string> = {
	monday: "09:00-17:00",
	tuesday: "09:00-17:00",
	wednesday: "09:00-17:00",
	thursday: "09:00-17:00",
	friday: "09:00-17:00",
	saturday: "",
	sunday: "",
};

const minute = 60_000;
const day = 24 * 60 * minute;

/** Parses `{ monday: "09:00-12:00, 13:00-17:00", sunday: "" }`. Missing days are days off. */
export function parseWorkingHours(value: unknown): WeeklySchedule {
	if (typeof value !== "object" || value === null || Array.isArray(value))
		throw new Error("worky.reviews.workingHours must be an object.");
	for (const key of Object.keys(value))
		if (!(weekdays as readonly string[]).includes(key))
			throw new Error(
				`Unknown day in worky.reviews.workingHours: ${key}.`,
			);
	const schedule = weekdays.map((name) => {
		const text = (value as Record<string, unknown>)[name] ?? "";
		if (typeof text !== "string")
			throw new Error(
				`worky.reviews.workingHours.${name} must be a string.`,
			);
		const ranges = text
			.split(",")
			.map((range) => range.trim())
			.filter(Boolean)
			.map((range) => {
				const match =
					/^(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})$/.exec(range);
				const [start, end] = match
					? [
							+match[1]! * 60 + +match[2]!,
							+match[3]! * 60 + +match[4]!,
						]
					: [NaN, NaN];
				if (
					!match ||
					+match[2]! > 59 ||
					+match[4]! > 59 ||
					!(start < end) ||
					end > 24 * 60
				)
					throw new Error(
						`worky.reviews.workingHours.${name}: “${range}” is not a range like 09:00-17:00.`,
					);
				return [start, end] as [number, number];
			})
			.sort((a, b) => a[0] - b[0]);
		ranges.forEach((range, index) => {
			if (index && range[0] < ranges[index - 1]![1])
				throw new Error(
					`worky.reviews.workingHours.${name} has overlapping ranges.`,
				);
		});
		return ranges;
	});
	if (!schedule.some((ranges) => ranges.length))
		throw new Error("worky.reviews.workingHours has no working time.");
	return schedule;
}

export function validTimeZone(timeZone: string): boolean {
	try {
		new Intl.DateTimeFormat("en-US", { timeZone });
		return true;
	} catch {
		return false;
	}
}

const formatters = new Map<string, Intl.DateTimeFormat>();
/** The wall clock in a time zone, as if it were UTC. */
function wallClock(instant: number, timeZone: string): number {
	let format = formatters.get(timeZone);
	if (!format) {
		format = new Intl.DateTimeFormat("en-US", {
			timeZone,
			hourCycle: "h23",
			year: "numeric",
			month: "numeric",
			day: "numeric",
			hour: "numeric",
			minute: "numeric",
			second: "numeric",
		});
		formatters.set(timeZone, format);
	}
	const parts = Object.fromEntries(
		format.formatToParts(instant).map((part) => [part.type, +part.value]),
	);
	return Date.UTC(
		parts.year!,
		parts.month! - 1,
		parts.day!,
		parts.hour!,
		parts.minute!,
		parts.second!,
	);
}

/**
 * The instant a wall clock time happens; the earlier one when a DST change
 * repeats it. A time a DST change skips maps to the moment of the change.
 */
function instantOf(wall: number, timeZone: string): number {
	// The offsets a day either side are the ones before and after any change.
	const candidates = [wall - day, wall + day]
		.map((nearby) => wall - (wallClock(nearby, timeZone) - nearby))
		.sort((a, b) => a - b);
	for (const candidate of candidates)
		if (wallClock(candidate, timeZone) === wall) return candidate;
	let [before, after] = candidates as [number, number];
	while (after - before > 1_000) {
		const middle = before + Math.floor((after - before) / 2);
		if (wallClock(middle, timeZone) < wall) before = middle;
		else after = middle;
	}
	return after;
}

/** Working intervals as instants, day by day from the local day containing `from`. */
function* workingIntervals(
	from: number,
	clock: Pick<ReviewClock, "schedule" | "timeZone">,
): Generator<[number, number]> {
	const local = wallClock(from, clock.timeZone);
	let date = local - (((local % day) + day) % day);
	// A schedule with working time yields at least one interval a week.
	for (;;) {
		for (const [start, end] of clock.schedule[
			new Date(date).getUTCDay()
		]!) {
			const interval: [number, number] = [
				instantOf(date + start * minute, clock.timeZone),
				instantOf(date + end * minute, clock.timeZone),
			];
			if (interval[1] > from) yield interval;
		}
		date += day;
	}
}

/** When `hours` of working time after `start` have passed. */
export function reviewDueAt(start: number, clock: ReviewClock): number {
	let remaining = clock.hours * 60 * minute;
	for (const [begin, end] of workingIntervals(start, clock)) {
		const from = Math.max(begin, start);
		if (end - from >= remaining) return from + remaining;
		remaining -= end - from;
	}
	throw new Error("unreachable");
}

/** Working time between two instants; negative when `to` is before `from`. */
export function workingTimeBetween(
	from: number,
	to: number,
	clock: Pick<ReviewClock, "schedule" | "timeZone">,
): number {
	if (to < from) return -workingTimeBetween(to, from, clock);
	let total = 0;
	for (const [begin, end] of workingIntervals(from, clock)) {
		if (begin >= to) break;
		total += Math.min(end, to) - Math.max(begin, from);
	}
	return total;
}

export function formatDuration(milliseconds: number): string {
	const minutes = Math.max(1, Math.ceil(milliseconds / minute));
	const hours = Math.floor(minutes / 60);
	if (!hours) return `${minutes}m`;
	return minutes % 60 ? `${hours}h ${minutes % 60}m` : `${hours}h`;
}

export interface ReviewStatus {
	/** When the review time runs out. */
	due: number;
	/** Working time left; negative when overdue. */
	left: number;
	label: string;
	overdue: boolean;
}

export function reviewStatus(
	start: number,
	now: number,
	clock: ReviewClock,
): ReviewStatus {
	const due = reviewDueAt(start, clock);
	const left = workingTimeBetween(now, due, clock);
	const overdue = now >= due;
	return {
		due,
		left,
		overdue,
		label: overdue
			? // Past due but no working time since, such as a weekend after review time ran out on Friday.
				-left < minute
				? "Overdue"
				: `Overdue by ${formatDuration(-left)}`
			: `${formatDuration(left)} left`,
	};
}
