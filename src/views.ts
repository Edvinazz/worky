import * as vscode from "vscode";
import { ReviewClock, reviewStatus } from "./review-time";
import { matchesPullRequest } from "./git";
import { compareWorktrees, PullRequest, Worktree } from "./model";
import type { Repository } from "./repositories";

export function ageLabel(date?: Date): string {
	if (!date || !Number.isFinite(date.getTime())) return "age unknown";
	const seconds = Math.max(
		0,
		Math.floor((Date.now() - date.getTime()) / 1000),
	);
	if (seconds < 60) return "just now";
	if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
	if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
	return `${Math.floor(seconds / 86400)}d ago`;
}

export class InfoItem extends vscode.TreeItem {
	constructor(label: string, command?: string, tooltip?: string) {
		super(label);
		this.iconPath = new vscode.ThemeIcon("info");
		this.tooltip = tooltip ?? label;
		if (command) this.command = { command, title: label };
	}
}

export class LoadingItem extends InfoItem {
	constructor(label: string) {
		super(label);
		this.iconPath = new vscode.ThemeIcon("loading~spin");
	}
}

export interface WorktreeActivity {
	worktree: Worktree;
	label: string;
}
export function pullRequestKey(pr: PullRequest): string {
	return `${pr.repository}#${pr.number}`;
}

export class WorktreeItem extends vscode.TreeItem {
	constructor(
		readonly worktree: Worktree,
		currentPath?: string,
		activity?: string,
		baseBranch?: string,
		pullRequest?: PullRequest,
	) {
		const branch =
			worktree.branch ?? `detached ${worktree.head.slice(0, 8)}`;
		super(branch);
		this.id = worktree.path;
		const current = worktree.path === currentPath;
		const setup = worktree.state?.setup.status;
		const statusLabel = {
			pending: "Setup queued",
			running: "Setting up",
			ready: "Ready",
			failed: "Setup failed",
			interrupted: "Setup interrupted",
			skipped: undefined,
		};
		const details = [
			activity,
			worktree.main ? "Main" : undefined,
			current ? "Current" : undefined,
			worktree.main ? undefined : ageLabel(worktree.createdAt),
			worktree.prunable
				? "Missing"
				: worktree.locked
					? "Locked"
					: undefined,
			worktree.changes
				? `${worktree.changes} change${worktree.changes === 1 ? "" : "s"}`
				: undefined,
			setup ? statusLabel[setup] : undefined,
			worktree.statusError ? "Status unavailable" : undefined,
		].filter(Boolean);
		this.description = details.join(" · ");
		this.contextValue = activity
			? "worktree-busy"
			: [
					"worktree",
					!worktree.bare &&
					!worktree.prunable &&
					setup !== "running" &&
					setup !== "pending"
						? "duplicable"
						: "",
					!worktree.main &&
					!current &&
					!worktree.locked &&
					!worktree.prunable &&
					setup !== "running" &&
					setup !== "pending"
						? "removable"
						: "",
					setup === "failed" || setup === "interrupted"
						? "retry"
						: "",
				]
					.filter(Boolean)
					.join("-");
		this.iconPath = new vscode.ThemeIcon(
			activity || setup === "running"
				? "loading~spin"
				: current
					? "check"
					: worktree.main ||
						  (baseBranch && worktree.branch === baseBranch)
						? "repo"
						: "git-branch",
			!activity && (setup === "failed" || setup === "interrupted")
				? new vscode.ThemeColor("errorForeground")
				: undefined,
		);
		if (!activity)
			this.command = {
				command: "worky.open",
				title: "Open Worktree",
				arguments: [this],
			};
		const tooltip = new vscode.MarkdownString();
		tooltip.appendText(branch + "\n\n" + worktree.path);
		if (current && pullRequest)
			tooltip.appendText(
				`\n\nPR #${pullRequest.number}: ${pullRequest.title}`,
			);
		if (worktree.createdAt)
			tooltip.appendText(
				`\n\n${worktree.ageIsApproximate ? "Directory created (approximate)" : "Created"}: ${worktree.createdAt.toLocaleString()}`,
			);
		if (worktree.state) {
			if (worktree.state.setup.error)
				tooltip.appendText(`\n\n${worktree.state.setup.error}`);
			for (const appState of Object.values(worktree.state.setup.tasks)) {
				tooltip.appendText(
					`\n\n${appState.name}: ${appState.status}${appState.error ? ` — ${appState.error}` : ""}`,
				);
			}
		}
		if (worktree.statusError)
			tooltip.appendText("\n\n" + worktree.statusError);
		this.tooltip = tooltip;
	}
}

export class PullRequestItem extends vscode.TreeItem {
	constructor(
		readonly pullRequest: PullRequest,
		worktrees: Worktree[],
		activity?: string,
		currentPath?: string,
		clock?: ReviewClock,
	) {
		const review =
			clock && pullRequest.reviewClockStart
				? reviewStatus(
						Date.parse(pullRequest.reviewClockStart),
						Date.now(),
						clock,
					)
				: undefined;
		// The time left leads, so the most urgent review reads first.
		super(
			review
				? `${review.label} · ${pullRequest.title}`
				: pullRequest.title,
		);
		this.id = pullRequestKey(pullRequest);
		const existing = worktrees.find((item) =>
			matchesPullRequest(item, pullRequest),
		);
		const current = worktrees.some(
			(item) =>
				item.path === currentPath &&
				matchesPullRequest(item, pullRequest),
		);
		this.description = [
			activity,
			!review && pullRequest.reviewRequested
				? "Your review requested"
				: undefined,
			current ? "Current" : existing ? "Checked out" : undefined,
			pullRequest.draft ? "Draft" : undefined,
		]
			.filter(Boolean)
			.join(" · ");
		this.contextValue = activity ? "pullRequest-busy" : "pullRequest";
		this.iconPath = new vscode.ThemeIcon(
			activity
				? "loading~spin"
				: current
					? "check"
					: pullRequest.draft
						? "git-pull-request-draft"
						: "git-pull-request",
			!activity && review?.overdue
				? new vscode.ThemeColor("errorForeground")
				: !activity && !current && pullRequest.reviewRequested
					? new vscode.ThemeColor(
							"notificationsWarningIcon.foreground",
						)
					: undefined,
		);
		if (!activity)
			this.command = {
				command: "worky.openPullRequest",
				title: "Open PR in Worktree",
				arguments: [this],
			};
		const time = (instant: number) =>
			new Date(instant).toLocaleString(undefined, {
				timeZone: clock?.timeZone,
				weekday: "short",
				month: "short",
				day: "numeric",
				hour: "2-digit",
				minute: "2-digit",
			});
		this.tooltip = `#${pullRequest.number} ${pullRequest.title}\n${pullRequest.headBranch}\nBy ${pullRequest.author}${existing ? `\nWorktree: ${existing.path}` : ""}${pullRequest.reviewRequested ? "\nYour review requested (directly or through a team)" : ""}${review ? `\nReview time started: ${time(Date.parse(pullRequest.reviewClockStart!))}\nRespond by: ${time(review.due)} (${clock!.timeZone})` : ""}`;
	}
}

export class WorktreesView implements vscode.TreeDataProvider<
	WorktreeItem | InfoItem
> {
	private readonly emitter = new vscode.EventEmitter<void>();
	readonly onDidChangeTreeData = this.emitter.event;
	items: Worktree[] = [];
	readonly activity = new Map<string, WorktreeActivity>();
	creating?: string;
	currentPath?: string;
	currentPullRequest?: PullRequest;
	baseBranch?: string;
	error?: string;
	getTreeItem(item: WorktreeItem | InfoItem): vscode.TreeItem {
		return item;
	}
	getChildren(): (WorktreeItem | InfoItem)[] {
		if (this.error)
			return [
				new InfoItem(
					"Configure repository",
					"worky.settings",
					this.error,
				),
			];
		const items = new Map(this.items.map((item) => [item.path, item]));
		// Keep deleting rows visible until the operation and its refresh have finished.
		for (const [key, value] of this.activity)
			if (!items.has(key)) items.set(key, value.worktree);
		const rows: (WorktreeItem | InfoItem)[] = this.creating
			? [new LoadingItem(`Creating ${this.creating}…`)]
			: [];
		rows.push(
			...[...items.values()]
				.sort(compareWorktrees(this.currentPath))
				.map(
					(item) =>
						new WorktreeItem(
							item,
							this.currentPath,
							this.activity.get(item.path)?.label,
							this.baseBranch,
							this.currentPullRequest,
						),
				),
		);
		return rows.length ? rows : [new LoadingItem("Loading worktrees…")];
	}
	refresh(): void {
		this.emitter.fire();
	}
	dispose(): void {
		this.emitter.dispose();
	}
}

export class PullRequestsView implements vscode.TreeDataProvider<
	PullRequestItem | InfoItem
> {
	constructor(
		private readonly worktreeActivity: Map<string, WorktreeActivity>,
	) {}
	private readonly emitter = new vscode.EventEmitter<void>();
	readonly onDidChangeTreeData = this.emitter.event;
	items: PullRequest[] = [];
	readonly activity = new Map<string, string>();
	worktrees: Worktree[] = [];
	currentPath?: string;
	signedIn = false;
	loading = false;
	error?: string;
	reviewWarning?: string;
	reviewClock?: ReviewClock;
	getTreeItem(item: PullRequestItem | InfoItem): vscode.TreeItem {
		return item;
	}
	getChildren(): (PullRequestItem | InfoItem)[] {
		if (!this.signedIn)
			return [new InfoItem("Sign in to GitHub", "worky.signIn")];
		if (this.loading && !this.items.length)
			return [new LoadingItem("Loading pull requests…")];
		const rows: (PullRequestItem | InfoItem)[] = [];
		if (this.error)
			rows.push(
				new InfoItem(
					"Could not refresh PRs — click to retry",
					"worky.refresh",
					this.error,
				),
			);
		if (this.reviewWarning)
			rows.push(
				new InfoItem(
					"Review requests unavailable",
					"worky.refresh",
					this.reviewWarning,
				),
			);
		const current = this.worktrees.find(
			(item) => item.path === this.currentPath,
		);
		rows.push(
			...[...this.items]
				.sort(
					(a, b) =>
						Number(
							Boolean(current && matchesPullRequest(current, b)),
						) -
							Number(
								Boolean(
									current && matchesPullRequest(current, a),
								),
							) ||
						Number(b.reviewRequested) - Number(a.reviewRequested) ||
						// Earliest review clock first; PRs without one last.
						(Date.parse(a.reviewClockStart ?? "") || Infinity) -
							(Date.parse(b.reviewClockStart ?? "") ||
								Infinity) ||
						0,
				)
				.map((item) => {
					const existing = this.worktrees.find((worktree) =>
						matchesPullRequest(worktree, item),
					);
					const activity =
						this.activity.get(pullRequestKey(item)) ??
						(existing &&
							this.worktreeActivity.get(existing.path)?.label);
					return new PullRequestItem(
						item,
						this.worktrees,
						activity,
						this.currentPath,
						this.reviewClock,
					);
				}),
		);
		if (!rows.length) rows.push(new InfoItem("No open pull requests"));
		return rows;
	}
	refresh(): void {
		this.emitter.fire();
	}
	dispose(): void {
		this.emitter.dispose();
	}
}

export function repositoryDescription(
	repository: Repository,
	current: boolean,
): string {
	const target = repository.target;
	return [
		current ? "Current" : undefined,
		repository.error
			? "Unavailable"
			: target &&
				(target.branch ?? `detached ${target.head.slice(0, 8)}`),
		repository.location,
	]
		.filter(Boolean)
		.join(" · ");
}

export class RepositoryItem extends vscode.TreeItem {
	constructor(
		readonly repository: Repository,
		currentPath?: string,
		activity?: string,
	) {
		super(repository.name);
		this.id = repository.path;
		const current = repository.path === currentPath;
		this.description = [
			activity,
			repositoryDescription(repository, current),
		]
			.filter(Boolean)
			.join(" · ");
		this.contextValue = activity
			? "repository-busy"
			: [
					"repository",
					repository.target && !repository.target.main
						? "worktree"
						: "",
				]
					.filter(Boolean)
					.join("-");
		this.iconPath = new vscode.ThemeIcon(
			activity ? "loading~spin" : current ? "check" : "repo",
			repository.error
				? new vscode.ThemeColor("errorForeground")
				: undefined,
		);
		if (!activity)
			this.command = {
				command: "worky.openRepository",
				title: "Open Repository",
				arguments: [this],
			};
		this.tooltip = [
			repository.path,
			repository.error ??
				(repository.target &&
					`Opens ${repository.target.main ? "the main checkout" : `last used worktree ${repository.target.path}`}`),
		]
			.filter(Boolean)
			.join("\n\n");
	}
}

export class RepositoriesView implements vscode.TreeDataProvider<
	RepositoryItem | InfoItem
> {
	private readonly emitter = new vscode.EventEmitter<void>();
	readonly onDidChangeTreeData = this.emitter.event;
	items?: Repository[];
	readonly activity = new Map<string, string>();
	currentPath?: string;
	getTreeItem(item: RepositoryItem | InfoItem): vscode.TreeItem {
		return item;
	}
	getChildren(): (RepositoryItem | InfoItem)[] {
		if (!this.items) return [new LoadingItem("Loading repositories…")];
		if (!this.items.length)
			return [
				new InfoItem(
					"No Git repositories found",
					"worky.settings",
					"Change worky.repositoryDirectories or worky.hiddenRepositories.",
				),
			];
		return this.items.map(
			(item) =>
				new RepositoryItem(
					item,
					this.currentPath,
					this.activity.get(item.path),
				),
		);
	}
	refresh(): void {
		this.emitter.fire();
	}
	dispose(): void {
		this.emitter.dispose();
	}
}
