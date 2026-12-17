import { test } from "node:test";
import assert from "node:assert/strict";
import { GitHubClient, reviewClockStart } from "../src/github";

const pr = (number: number) => ({
	number,
	title: `PR ${number}`,
	html_url: `https://github.com/example/apps/pull/${number}`,
	user: { login: "author" },
	draft: number === 2,
	head: {
		ref: `PLAN-${number}`,
		sha: "abc",
		repo: { full_name: "example/apps" },
	},
});

test("paginates all PRs and marks review requests using the authenticated account", async () => {
	const urls: string[] = [];
	const request: typeof fetch = async (input) => {
		const url = String(input);
		urls.push(url);
		if (url.endsWith("/user")) return Response.json({ login: "me" });
		if (url.includes("/search/issues")) {
			assert.ok(decodeURIComponent(url).includes("review-requested:me"));
			return Response.json({
				items: [{ number: 2 }],
				total_count: 1,
				incomplete_results: false,
			});
		}
		if (url.endsWith("page=2")) return Response.json([pr(2)]);
		return Response.json([pr(1)], {
			headers: {
				link: '<https://api.github.com/repos/example/apps/pulls?page=2>; rel="next"',
			},
		});
	};
	const result = await new GitHubClient("test-token", request).list(
		"example/apps",
	);
	assert.equal(result.pullRequests.length, 2);
	assert.equal(result.pullRequests[0]?.reviewRequested, false);
	assert.equal(result.pullRequests[1]?.reviewRequested, true);
	assert.equal(result.pullRequests[1]?.draft, true);
	assert.equal(urls.length, 4);
});

test("review lookup failure retains PRs and reports unavailable badges", async () => {
	const request: typeof fetch = async (input) =>
		String(input).endsWith("/user")
			? Response.json({ login: "me" })
			: String(input).includes("/search/")
				? new Response("", { status: 403 })
				: Response.json([pr(1)]);
	const result = await new GitHubClient("token", request).list(
		"example/apps",
	);
	assert.equal(result.pullRequests.length, 1);
	assert.ok(result.reviewWarning);
});

test("pagination never sends credentials to a different host", async () => {
	const urls: string[] = [];
	const request: typeof fetch = async (input) => {
		urls.push(String(input));
		return String(input).endsWith("/user")
			? Response.json({ login: "me" })
			: Response.json([pr(1)], {
					headers: {
						link: '<https://example.invalid/steal>; rel="next"',
					},
				});
	};
	await assert.rejects(
		new GitHubClient("token", request).list("example/apps"),
		/Unexpected GitHub API/,
	);
	assert.equal(urls.length, 2);
});

test("cancellation stops an active GitHub request and prevents further requests", async () => {
	const controller = new AbortController();
	let calls = 0;
	const request: typeof fetch = async (_input, options) => {
		calls++;
		return new Promise((_resolve, reject) => {
			options!.signal!.addEventListener(
				"abort",
				() => reject(options!.signal!.reason),
				{ once: true },
			);
		});
	};
	const client = new GitHubClient("token", request, controller.signal);
	const pending = client.list("example/apps");
	controller.abort();
	await assert.rejects(pending, { name: "AbortError" });
	await assert.rejects(client.list("example/apps"), { name: "AbortError" });
	assert.equal(calls, 1);
});

test("cancelling review lookup is not converted to a successful partial result", async () => {
	const controller = new AbortController();
	const request: typeof fetch = async (input) => {
		if (String(input).endsWith("/user"))
			return Response.json({ login: "me" });
		if (String(input).includes("/search/")) {
			controller.abort();
			throw controller.signal.reason;
		}
		return Response.json([pr(1)]);
	};
	await assert.rejects(
		new GitHubClient("token", request, controller.signal).list(
			"example/apps",
		),
		{ name: "AbortError" },
	);
});

test("the review clock starts at the latest direct request for you, or when the PR is marked ready", () => {
	const events = [
		{
			event: "review_requested",
			created_at: "2026-12-14T15:01:10Z",
			requested_reviewer: { login: "Me" },
		},
		{
			event: "review_requested",
			created_at: "2026-12-15T09:00:00Z",
			requested_reviewer: { login: "someone" },
		},
		{
			event: "review_requested",
			created_at: "2026-12-16T09:13:50Z",
			requested_reviewer: { login: "me" },
		},
		{ event: "review_requested", created_at: "2026-12-16T11:00:00Z" },
	];
	assert.equal(reviewClockStart(events, "me"), "2026-12-16T09:13:50Z");
	assert.equal(
		reviewClockStart(
			[
				...events,
				{
					event: "ready_for_review",
					created_at: "2026-12-16T10:00:00Z",
				},
			],
			"me",
		),
		"2026-12-16T10:00:00Z",
	);
	assert.equal(reviewClockStart(events, "nobody"), undefined);
});

test("review clocks are read only for non-draft PRs that request you directly, and cached", async () => {
	const timelines: string[] = [];
	let updated = "2026-12-16T09:00:00Z";
	const request: typeof fetch = async (input) => {
		const url = String(input);
		if (url.endsWith("/user")) return Response.json({ login: "me" });
		if (url.includes("/search/issues"))
			return Response.json({
				items: [{ number: 1 }, { number: 3 }],
				total_count: 2,
				incomplete_results: false,
			});
		if (url.includes("/timeline")) {
			timelines.push(url);
			return Response.json([
				{
					event: "review_requested",
					created_at: updated,
					requested_reviewer: { login: "me" },
				},
			]);
		}
		return Response.json([
			{
				...pr(1),
				requested_reviewers: [{ login: "me" }],
				updated_at: updated,
			},
			{
				...pr(2),
				requested_reviewers: [{ login: "me" }],
				updated_at: updated,
			},
			{ ...pr(3), requested_reviewers: [], updated_at: updated },
		]);
	};
	const client = new GitHubClient("token", request);
	await client.list("example/cached");
	assert.equal(timelines.length, 0, "no timelines without a review policy");
	const first = await client.list("example/cached", true);
	assert.deepEqual(
		first.pullRequests.map((item) => item.reviewClockStart),
		[updated, undefined, undefined],
	);
	assert.equal(timelines.length, 1);
	assert.ok(timelines[0]!.includes("/issues/1/timeline"));
	await client.list("example/cached", true);
	assert.equal(timelines.length, 1, "unchanged PRs reuse their clock");
	updated = "2026-12-16T10:00:00Z";
	assert.equal(
		(await client.list("example/cached", true)).pullRequests[0]
			?.reviewClockStart,
		updated,
	);
	assert.equal(timelines.length, 2);
});
