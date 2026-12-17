import * as fs from "node:fs/promises";
import * as path from "node:path";

export interface SetupCommand {
	name: string;
	cwd: string;
	command: string;
}
export interface ProjectConfig {
	baseBranch?: string;
	remote?: string;
	pullRequests?: { enabled?: boolean };
	setup: SetupCommand[];
	teardown?: SetupCommand[];
	issuePatterns?: string[];
	reviewTimeHours?: number;
}

function issueRegExp(pattern: string): RegExp {
	// A key must stand alone: ABC-12 in "xABC-12" or "ABC-123" is not a match.
	return new RegExp(`(?<![A-Za-z0-9])(?:${pattern})(?![A-Za-z0-9])`, "i");
}

/** The earliest issue key in the text, in upper case, for use as a branch name. */
export function findIssueKey(
	text: string,
	patterns: string[],
): string | undefined {
	let found: RegExpExecArray | undefined;
	for (const pattern of patterns) {
		const match = issueRegExp(pattern).exec(text);
		if (match?.[0] && (!found || match.index < found.index)) found = match;
	}
	return found?.[0].toUpperCase();
}

function object(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function string(value: unknown, field: string): string {
	if (typeof value !== "string" || !value.trim() || value.includes("\0"))
		throw new Error(`${field} must be a nonempty string.`);
	return value;
}

export function parseConfig(value: unknown): ProjectConfig {
	if (!object(value)) throw new Error("worky.json must contain an object.");
	for (const key of Object.keys(value)) {
		if (
			![
				"$schema",
				"baseBranch",
				"remote",
				"pullRequests",
				"setup",
				"teardown",
				"issuePatterns",
				"reviewTimeHours",
			].includes(key)
		)
			throw new Error(`Unknown worky.json field: ${key}.`);
	}
	const config: ProjectConfig = { setup: [] };
	if (value.baseBranch !== undefined)
		config.baseBranch = string(value.baseBranch, "baseBranch");
	if (value.remote !== undefined)
		config.remote = string(value.remote, "remote");
	if (value.pullRequests !== undefined) {
		if (!object(value.pullRequests))
			throw new Error("pullRequests must be an object.");
		for (const key of Object.keys(value.pullRequests)) {
			if (key !== "enabled")
				throw new Error(`Unknown pullRequests field: ${key}.`);
		}
		const enabled = value.pullRequests.enabled;
		if (enabled !== undefined && typeof enabled !== "boolean")
			throw new Error("pullRequests.enabled must be a boolean.");
		config.pullRequests = enabled === undefined ? {} : { enabled };
	}
	if (value.setup !== undefined)
		config.setup = parseCommands(value.setup, "setup");
	if (value.teardown !== undefined)
		config.teardown = parseCommands(value.teardown, "teardown");
	if (value.issuePatterns !== undefined) {
		if (!Array.isArray(value.issuePatterns))
			throw new Error("issuePatterns must be an array of strings.");
		config.issuePatterns = value.issuePatterns.map((pattern, index) => {
			const label = `issuePatterns[${index}]`;
			string(pattern, label);
			try {
				issueRegExp(pattern);
			} catch {
				throw new Error(`${label} is not a valid regular expression.`);
			}
			return pattern;
		});
	}
	if (value.reviewTimeHours !== undefined) {
		const hours = value.reviewTimeHours;
		if (
			typeof hours !== "number" ||
			!Number.isFinite(hours) ||
			hours <= 0 ||
			hours > 1000
		)
			throw new Error(
				"reviewTimeHours must be a positive number of working hours.",
			);
		config.reviewTimeHours = hours;
	}
	return config;
}

function parseCommands(value: unknown, field: string): SetupCommand[] {
	if (!Array.isArray(value))
		throw new Error(`${field} must be an array of commands.`);
	const names = new Set<string>();
	return value.map((entry, index) => {
		const label = `${field}[${index}]`;
		if (!object(entry)) throw new Error(`${label} must be an object.`);
		for (const key of Object.keys(entry)) {
			if (!["name", "cwd", "command"].includes(key))
				throw new Error(`Unknown ${label} field: ${key}.`);
		}
		const name = string(entry.name, `${label}.name`).trim();
		if (names.has(name))
			throw new Error(`Duplicate ${field} command name: ${name}.`);
		names.add(name);
		const cwd =
			entry.cwd === undefined ? "." : string(entry.cwd, `${label}.cwd`);
		// Use portable repository-relative paths, also when this file was written on another OS.
		if (
			path.posix.isAbsolute(cwd) ||
			path.win32.isAbsolute(cwd) ||
			cwd.includes("\\") ||
			cwd.split("/").includes("..")
		) {
			throw new Error(
				`${label}.cwd must be a relative path inside the worktree.`,
			);
		}
		return {
			name,
			cwd,
			command: string(entry.command, `${label}.command`),
		};
	});
}

export async function readConfig(root: string): Promise<ProjectConfig> {
	const filename = path.join(root, "worky.json");
	try {
		return parseConfig(JSON.parse(await fs.readFile(filename, "utf8")));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT")
			return { setup: [] };
		throw new Error(
			`Cannot load ${filename}: ${error instanceof Error ? error.message : String(error)}`,
		);
	}
}

export async function commandDirectory(
	root: string,
	cwd: string,
): Promise<string> {
	const base = await fs.realpath(root);
	const directory = await fs.realpath(path.resolve(base, cwd));
	const relative = path.relative(base, directory);
	if (
		relative.startsWith(".." + path.sep) ||
		relative === ".." ||
		path.isAbsolute(relative) ||
		!(await fs.stat(directory)).isDirectory()
	) {
		throw new Error(`Setup directory must be inside the worktree: ${cwd}`);
	}
	return directory;
}
