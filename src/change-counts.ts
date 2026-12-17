import { execFile } from "node:child_process";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { promisify } from "node:util";
import { countChanges, git } from "./git";
import { message, Worktree } from "./model";

const execute = promisify(execFile);

/** How long a count is reused while the worktree's HEAD and index are unchanged. */
const maxAge = 30 * 60_000;
/** At most this many old counts are refreshed per schedule, so they do not all expire at once. */
const expiredPerSchedule = 2;
/** Rest between scans so counting never keeps the disk busy. */
const pause = 1_000;

interface Entry {
	fingerprint: string;
	checkedAt: number;
	changes?: number;
	error?: string;
}

/** Changes when a worktree's HEAD or index does: checkout, commit, stage, reset. */
export async function statusFingerprint(
	worktreePath: string,
	head = "",
): Promise<string> {
	const dotGit = path.join(worktreePath, ".git");
	let gitDirectory = dotGit;
	if ((await fs.stat(dotGit)).isFile()) {
		const pointer = (await fs.readFile(dotGit, "utf8")).trim();
		if (!pointer.startsWith("gitdir: "))
			throw new Error(`Unexpected .git file in ${worktreePath}.`);
		gitDirectory = path.resolve(worktreePath, pointer.slice(8));
	}
	const stamp = async (name: string) => {
		try {
			const stat = await fs.stat(path.join(gitDirectory, name));
			return `${stat.mtimeMs}:${stat.size}`;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT")
				return "none";
			throw error;
		}
	};
	// The HEAD file names the branch; `head` is its commit, which moves without touching it.
	return `${head}|${await stamp("HEAD")}|${await stamp("index")}`;
}

let lowPriority: Promise<string[]> | undefined;
/** `nice`/`ionice` prefixes where available, so counting yields CPU and disk to real work. */
function lowPriorityPrefix(): Promise<string[]> {
	lowPriority ??= (async () => {
		if (process.platform === "darwin") return [];
		const available = async (command: string) => {
			try {
				await execute(command, ["--version"], { timeout: 5_000 });
				return true;
			} catch {
				return false;
			}
		};
		return [
			...((await available("nice")) ? ["nice", "-n", "19"] : []),
			...((await available("ionice")) ? ["ionice", "-c", "3"] : []),
		];
	})();
	return lowPriority;
}

async function status(worktreePath: string): Promise<number> {
	const args = ["status", "--porcelain=v1", "-z", "--untracked-files=normal"];
	const prefix = await lowPriorityPrefix();
	if (!prefix.length)
		return countChanges(await git(worktreePath, args, 120_000));
	const [command, ...rest] = prefix;
	try {
		const { stdout } = await execute(
			command!,
			[...rest, "git", "-C", worktreePath, ...args],
			{
				encoding: "utf8",
				timeout: 120_000,
				maxBuffer: 8 * 1024 * 1024,
				env: {
					...process.env,
					GIT_TERMINAL_PROMPT: "0",
					GIT_OPTIONAL_LOCKS: "0",
				},
			},
		);
		return countChanges(stdout);
	} catch (error) {
		const failure = error as { stderr?: string; message: string };
		throw new Error(failure.stderr?.trim() || failure.message);
	}
}

export interface ChangeCounterOptions {
	/** Shared by every window of the repository, so a restart need not recount. */
	cacheFile: string;
	/** Called after counts change, at most once per scan. */
	onUpdate: () => void;
	log?: (line: string) => void;
	pause?: number;
	count?: (worktreePath: string) => Promise<number>;
}

/**
 * Counts worktree changes in the background, one worktree at a time. Listing
 * worktrees never waits for it; counts appear as they finish, or not at all.
 */
export class ChangeCounter {
	private entries = new Map<string, Entry>();
	private loaded?: Promise<void>;
	private queue: { path: string; head: string; force: boolean }[] = [];
	private active?: string;
	private running?: Promise<void>;
	private disposed = false;
	private saving = Promise.resolve();
	private listed?: Set<string>;

	constructor(private readonly options: ChangeCounterOptions) {}

	/** The last known count, possibly old. */
	get(worktreePath: string): { changes?: number; error?: string } {
		const entry = this.entries.get(worktreePath);
		return entry ? { changes: entry.changes, error: entry.error } : {};
	}

	/** Applies known counts to listed worktrees. */
	apply(worktrees: Worktree[]): void {
		for (const item of worktrees) {
			const { changes, error } = this.get(item.path);
			item.changes = changes;
			if (error && !item.statusError) item.statusError = error;
		}
	}

	/**
	 * Replaces the queue: the current worktree first, then worktrees without a
	 * count, then a few old counts. `rescan` recounts every worktree. Unchanged
	 * worktrees are skipped after a cheap HEAD and index check.
	 */
	async schedule(
		worktrees: Worktree[],
		options: { currentPath?: string; rescan?: boolean } = {},
	): Promise<void> {
		const before = new Map(this.entries);
		await this.load(true);
		// Counts another window saved can show now, even if nothing needs a scan.
		if (
			[...this.entries].some(
				([key, entry]) =>
					before.get(key)?.checkedAt !== entry.checkedAt,
			)
		)
			this.options.onUpdate();
		const countable = worktrees.filter(
			(item) => !item.bare && !item.prunable,
		);
		const listed = new Set(countable.map((item) => item.path));
		this.listed = listed;
		for (const key of this.entries.keys())
			if (!listed.has(key)) this.entries.delete(key);
		const now = Date.now();
		const current = countable.find(
			(item) =>
				options.currentPath &&
				path.resolve(item.path) === path.resolve(options.currentPath),
		);
		const missing = countable.filter(
			(item) => item !== current && !this.entries.has(item.path),
		);
		const known = countable
			.filter((item) => item !== current && this.entries.has(item.path))
			.sort(
				(a, b) =>
					this.entries.get(a.path)!.checkedAt -
					this.entries.get(b.path)!.checkedAt,
			);
		const expired = new Set(
			known
				.filter(
					(item) =>
						now - this.entries.get(item.path)!.checkedAt >= maxAge,
				)
				.slice(0, expiredPerSchedule)
				.map((item) => item.path),
		);
		// Forced scans still waiting, such as from Refresh, survive a new schedule.
		const forced = new Set(
			this.queue.filter((job) => job.force).map((job) => job.path),
		);
		const job = (item: Worktree, force: boolean) => ({
			path: item.path,
			head: item.head,
			force: force || forced.has(item.path),
		});
		this.queue = [
			// The current worktree is not queued again while it is being scanned.
			...(current && current.path !== this.active
				? [job(current, true)]
				: []),
			...missing.map((item) => job(item, true)),
			...known.map((item) =>
				job(item, Boolean(options.rescan) || expired.has(item.path)),
			),
		];
		this.running ??= this.work().finally(() => {
			this.running = undefined;
		});
	}

	/** Resolves when the queue is empty and counts are saved. For tests. */
	async idle(): Promise<void> {
		while (this.running) await this.running;
		await this.saving;
	}

	dispose(): void {
		this.disposed = true;
		this.queue = [];
	}

	private async work(): Promise<void> {
		for (let job = this.queue.shift(); job; job = this.queue.shift()) {
			if (this.disposed) return;
			this.active = job.path;
			const scanned = await this.check(
				job.path,
				job.head,
				job.force,
			).finally(() => {
				this.active = undefined;
			});
			if (scanned && this.queue.length)
				await new Promise((resolve) =>
					setTimeout(resolve, this.options.pause ?? pause),
				);
		}
	}

	/** Returns whether git ran. */
	private async check(
		worktreePath: string,
		head: string,
		force: boolean,
	): Promise<boolean> {
		let fingerprint: string;
		try {
			fingerprint = await statusFingerprint(worktreePath, head);
		} catch {
			return false; // Removed while queued.
		}
		const cached = this.entries.get(worktreePath);
		if (!force && cached?.fingerprint === fingerprint) return false;
		const entry: Entry = { fingerprint, checkedAt: Date.now() };
		try {
			entry.changes = await (this.options.count ?? status)(worktreePath);
		} catch (error) {
			entry.error = message(error);
		}
		if (this.disposed) return true;
		this.entries.set(worktreePath, entry);
		this.options.onUpdate();
		this.save();
		return true;
	}

	/** Merges counts other windows saved. */
	private load(reload = false): Promise<void> {
		if (this.loaded && !reload) return this.loaded;
		this.loaded = (async () => {
			try {
				const saved = JSON.parse(
					await fs.readFile(this.options.cacheFile, "utf8"),
				) as Record<string, Entry>;
				for (const [key, entry] of Object.entries(saved)) {
					if (
						typeof entry?.fingerprint !== "string" ||
						typeof entry.checkedAt !== "number"
					)
						continue;
					const mine = this.entries.get(key);
					if (!mine || mine.checkedAt < entry.checkedAt)
						this.entries.set(key, entry);
				}
			} catch {
				// No counts saved yet, or an unreadable file: count again.
			}
		})();
		return this.loaded;
	}

	private save(): void {
		this.saving = this.saving.then(async () => {
			try {
				await this.load(true);
				// Drop removed worktrees, also ones another window saved.
				if (this.listed)
					for (const key of this.entries.keys())
						if (!this.listed.has(key)) this.entries.delete(key);
				await fs.mkdir(path.dirname(this.options.cacheFile), {
					recursive: true,
				});
				const temporary = `${this.options.cacheFile}.${process.pid}.tmp`;
				await fs.writeFile(
					temporary,
					JSON.stringify(Object.fromEntries(this.entries)),
				);
				await fs.rename(temporary, this.options.cacheFile);
			} catch (error) {
				this.options.log?.(`Change counts: ${message(error)}`);
			}
		});
	}
}
