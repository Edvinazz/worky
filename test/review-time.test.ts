import { test } from "node:test";
import assert from "node:assert/strict";
import {
	defaultWorkingHours,
	formatDuration,
	parseWorkingHours,
	reviewDueAt,
	reviewStatus,
	validTimeZone,
	workingTimeBetween,
} from "../src/review-time";

const vilnius = {
	hours: 8,
	timeZone: "Europe/Vilnius",
	schedule: parseWorkingHours(defaultWorkingHours),
};
const at = (iso: string) => Date.parse(iso);
const iso = (instant: number) => new Date(instant).toISOString();

test("review time counts only working hours in the reviewer's time zone", () => {
	// Vilnius is UTC+2 in winter: 09:00-17:00 local is 07:00-15:00 UTC.
	// Wednesday 10:00 local plus 8 working hours: Thursday 10:00 local.
	assert.equal(
		iso(reviewDueAt(at("2026-12-16T08:00:00Z"), vilnius)),
		"2026-12-17T08:00:00.000Z",
	);
	// Friday 16:00 local: 1 hour Friday, 7 hours Monday, due Monday 16:00 local.
	assert.equal(
		iso(reviewDueAt(at("2026-12-18T14:00:00Z"), vilnius)),
		"2026-12-21T14:00:00.000Z",
	);
	// Saturday: the clock starts Monday 09:00, due Monday 17:00.
	assert.equal(
		iso(reviewDueAt(at("2026-12-19T10:00:00Z"), vilnius)),
		"2026-12-21T15:00:00.000Z",
	);
	// Before work in Amsterdam (UTC+1): starts 09:00, due 17:00 the same day.
	assert.equal(
		iso(
			reviewDueAt(at("2026-12-16T06:00:00Z"), {
				...vilnius,
				timeZone: "Europe/Amsterdam",
			}),
		),
		"2026-12-16T16:00:00.000Z",
	);
	// Lunch breaks are not working time.
	const lunch = {
		...vilnius,
		hours: 4,
		schedule: parseWorkingHours({ monday: "09:00-12:00, 13:00-17:00" }),
	};
	// Monday 11:00 local: 1 hour before lunch, 3 after, due 16:00 local.
	assert.equal(
		iso(reviewDueAt(at("2026-12-21T09:00:00Z"), lunch)),
		"2026-12-21T14:00:00.000Z",
	);
});

test("review time follows daylight saving changes", () => {
	// Vilnius moves to UTC+3 on Sunday 2027-03-28. Friday 16:00 (UTC+2) plus 8 hours
	// is Monday 16:00 local, which is now 13:00 UTC.
	assert.equal(
		iso(reviewDueAt(at("2027-03-26T14:00:00Z"), vilnius)),
		"2027-03-29T13:00:00.000Z",
	);
});

test("time left and overdue count working time only", () => {
	const friday = at("2026-12-18T14:00:00Z"); // 16:00 local, due Monday 16:00
	assert.equal(
		reviewStatus(friday, at("2026-12-19T12:00:00Z"), vilnius).label,
		"7h left",
	);
	const overdue = reviewStatus(friday, at("2026-12-22T08:30:00Z"), vilnius);
	assert.equal(overdue.overdue, true);
	// Monday 16:00-17:00 plus Tuesday 09:00-10:30.
	assert.equal(overdue.label, "Overdue by 2h 30m");
	assert.equal(
		workingTimeBetween(
			at("2026-12-18T15:00:00Z"),
			at("2026-12-21T07:00:00Z"),
			vilnius,
		),
		0,
	);
	assert.equal(formatDuration(30_000), "1m");
	assert.equal(formatDuration(61 * 60_000), "1h 1m");
	assert.equal(formatDuration(120 * 60_000), "2h");
});

test("working hours and time zones are validated", () => {
	assert.deepEqual(
		parseWorkingHours({ monday: "9:00-12:00,13:00-17:30" })[1],
		[
			[540, 720],
			[780, 1050],
		],
	);
	for (const value of [
		null,
		[],
		{},
		{ monday: "" },
		{ mondy: "09:00-17:00" },
		{ monday: 9 },
		{ monday: "17:00-09:00" },
		{ monday: "09:00-25:00" },
		{ monday: "09:60-10:00" },
		{ monday: "09:00-12:00, 11:00-13:00" },
		{ monday: "nine to five" },
	])
		assert.throws(() => parseWorkingHours(value), /workingHours/);
	assert.equal(validTimeZone("Europe/Vilnius"), true);
	assert.equal(validTimeZone("Mars/Base"), false);
});

test("working hours in a skipped DST hour start when the clocks change", () => {
	// New York skips 02:00-03:00 on 2026-03-08; work 02:00-04:00 is 07:00-08:00 UTC.
	assert.equal(
		iso(
			reviewDueAt(at("2026-03-08T05:00:00Z"), {
				hours: 1,
				timeZone: "America/New_York",
				schedule: parseWorkingHours({ sunday: "02:00-04:00" }),
			}),
		),
		"2026-03-08T08:00:00.000Z",
	);
});

test("review time ending with a working day is overdue without a made-up amount over the weekend", () => {
	const utc = { ...vilnius, timeZone: "UTC" };
	const status = reviewStatus(
		at("2026-12-18T09:00:00Z"),
		at("2026-12-19T12:00:00Z"),
		utc,
	);
	assert.equal(status.overdue, true);
	assert.equal(status.label, "Overdue");
	assert.equal(
		reviewStatus(
			at("2026-12-18T09:00:00Z"),
			at("2026-12-21T09:30:00Z"),
			utc,
		).label,
		"Overdue by 30m",
	);
});
