import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { ChangeCounter } from "../src/change-counts";
import { git } from "../src/git";
import { fixture } from "./fixture";

test("change counts run in the background one at a time, current worktree first, and survive restarts", async (t) => {
	const f = await fixture();
	t.after(f.cleanup);
	const others = [];
	for (const branch of ["PFM-1", "PFM-2"])
		others.push((await f.service.create(branch)).worktree.path);
	const current = others[1]!;
	const cacheFile = path.join(f.root, "change-counts.json");
	const scanned: string[] = [];
	let active = 0;
	let parallel = 0;
	const counter = (log = scanned) =>
		new ChangeCounter({
			cacheFile,
			onUpdate: () => {},
			pause: 0,
			count: async (worktreePath) => {
				active++;
				parallel = Math.max(parallel, active);
				log.push(worktreePath);
				await new Promise((resolve) => setTimeout(resolve, 5));
				active--;
				const status = await git(worktreePath, [
					"status",
					"--porcelain=v1",
					"-z",
				]);
				return status.split("\0").filter(Boolean).length;
			},
		});
	const first = counter();
	const worktrees = await f.service.list();
	await first.schedule(worktrees, { currentPath: current });
	assert.deepEqual(first.get(current), {}, "listing never waits for counts");
	await first.idle();
	assert.equal(parallel, 1);
	assert.equal(scanned[0], current);
	assert.equal(scanned.length, 3);
	first.apply(worktrees);
	assert.deepEqual(
		worktrees.map((item) => item.changes),
		[0, 0, 0],
	);

	// Unstaged edits leave HEAD and index alone: only the current worktree is recounted.
	await fs.writeFile(path.join(others[0]!, "tracked.txt"), "edited\n");
	await fs.writeFile(path.join(current, "tracked.txt"), "edited\n");
	scanned.length = 0;
	await first.schedule(worktrees, { currentPath: current });
	await first.idle();
	assert.deepEqual(scanned, [current]);
	assert.equal(first.get(current).changes, 1);
	assert.equal(first.get(others[0]!).changes, 0);

	// Staging changes the index, so that worktree is recounted.
	await git(others[0]!, ["add", "tracked.txt"]);
	scanned.length = 0;
	await first.schedule(worktrees);
	await first.idle();
	assert.deepEqual(scanned, [others[0]]);
	assert.equal(first.get(others[0]!).changes, 1);

	// A new window (or restarted extension host) reuses the saved counts.
	const restartedScans: string[] = [];
	const restarted = counter(restartedScans);
	await restarted.schedule(worktrees);
	await restarted.idle();
	assert.deepEqual(restartedScans, []);
	assert.equal(restarted.get(others[0]!).changes, 1);

	await restarted.schedule(worktrees, { rescan: true });
	await restarted.idle();
	assert.equal(restartedScans.length, 3);
});

test("a moved branch tip is recounted, and a newer schedule keeps pending forced scans", async (t) => {
	const f = await fixture();
	t.after(f.cleanup);
	const other = (await f.service.create("PFM-3")).worktree.path;
	const scanned: string[] = [];
	const counter = new ChangeCounter({
		cacheFile: path.join(f.root, "change-counts.json"),
		onUpdate: () => {},
		pause: 0,
		count: async (worktreePath) => {
			scanned.push(worktreePath);
			await new Promise((resolve) => setTimeout(resolve, 20));
			return 0;
		},
	});
	await counter.schedule(await f.service.list());
	await counter.idle();

	// Committing elsewhere and moving this branch leaves its HEAD file and index alone.
	await fs.writeFile(path.join(f.repository, "moved.txt"), "moved\n");
	await git(f.repository, ["add", "moved.txt"]);
	await git(f.repository, ["commit", "-m", "moved"]);
	const commit = (await git(f.repository, ["rev-parse", "HEAD"])).trim();
	await git(f.repository, ["update-ref", "refs/heads/PFM-3", commit]);
	scanned.length = 0;
	await counter.schedule(await f.service.list());
	await counter.idle();
	// The main checkout changed too: it has the new commit.
	assert.ok(scanned.includes(other));

	// An ordinary refresh while Refresh's rescan is running keeps the rest of it.
	scanned.length = 0;
	const worktrees = await f.service.list();
	await counter.schedule(worktrees, { rescan: true });
	await new Promise((resolve) => setTimeout(resolve, 5));
	await counter.schedule(worktrees);
	await counter.idle();
	assert.deepEqual([...scanned].sort(), [f.repository, other].sort());
});
