# Worky

Manage Git worktrees and GitHub pull requests in VS Code. Works locally and over Remote SSH.

## Features

- Create, open, and delete worktrees, including ones created with Git or other tools.
- Open a worktree in the current VS Code window or a new window.
- Copy a worktree or main checkout to a new branch, preserving staged, unstaged, and untracked changes.
- Jump to a worktree or PR by pasting its ticket ID, branch, PR number, or title.
- Switch to another repository from the Repositories list. Worky opens the worktree you last used there, or its main checkout.
- See your current pull request and PRs awaiting your review; open them on GitHub or in a worktree.
- Automatically run your `worky.json` setup commands for new worktrees, each in its own terminal, and its teardown commands before deleting one.
- Open an existing T3 conversation or start a new one for a worktree.
- Hand a task to a T3 agent in a new worktree without leaving the one you are in. Paste an issue link or key and the branch is named after it.
- Collect code snippets with optional comments, edit them as Markdown, and send them together in one T3 message when ready. Supports unsaved files, Git history, and staged changes; saved snippets survive VS Code restarts.

## Get started

Install Worky, open a Git repository, and select **Worky** in the activity bar. For Remote SSH, install the extension on the remote host.

Use **+** or **Worky: Create New Worktree** in the Command Palette. Sign in to GitHub to browse PRs.

Click a worktree or PR to open it in the current window. Enable **Worky: Open In New Window** to change the default. Use the right-click menu to choose a different window option.

## Shortcuts

Available on macOS and Linux.

| Shortcut     | Action                                                          |
| ------------ | --------------------------------------------------------------- |
| Ctrl+Shift+W | Go to a worktree or PR by branch, PR number, or title           |
| Ctrl+Shift+Q | Switch to another repository                                    |
| Ctrl+Shift+T | Open current worktree's T3 chat                                 |
| Ctrl+Shift+Y | Start a new T3 chat for the current worktree                    |
| Ctrl+Shift+N | Start a T3 task in a new worktree                               |
| Ctrl+Shift+C | Save selected code for a later T3 message                       |
| Ctrl+Shift+V | Send all saved citations (from an editor or the Citations list) |

## Setup

Optionally commit a `worky.json` file at the repository root:

```json
{
	"baseBranch": "main",
	"setup": [
		{
			"name": "Setup",
			"command": "npm install"
		}
	]
}
```

Setup commands run at the same time, each in its own terminal. Add `cwd` to run a command in a subdirectory. You can keep using the terminals after setup finishes.

Configuration comes from the open checkout. New worktrees run setup from their own `worky.json`; without it, no setup runs. Omit `baseBranch` to use the remote default branch.

Add `teardown` commands to clean up before Worky deletes a worktree, such as dropping its databases:

```json
{
	"teardown": [
		{
			"name": "Databases",
			"command": "npm run db:drop"
		}
	]
}
```

Teardown commands run one at a time in the worktree, from its own `worky.json`, after Worky has checked that the worktree can be deleted. Their output goes to the Worky log. If one fails, Worky asks whether to delete the worktree anyway.

## Review time

Set your team's review time in `worky.json`, in working hours:

```json
{
	"reviewTimeHours": 8
}
```

PRs that request your review directly then show the working time left, such as `3h 20m left`, or how late you are, such as `Overdue by 1h 5m`, in front of the title. The clock starts at the latest request for your review, or when the PR is marked ready if that came later, and only counts your working hours. Drafts and team requests don't count down.

Set your working hours and time zone in your user settings on the computer you work from. Remote machines often run in UTC.

```json
{
	"worky.reviews.timeZone": "Europe/Vilnius",
	"worky.reviews.workingHours": {
		"monday": "09:00-17:00",
		"tuesday": "09:00-17:00",
		"wednesday": "09:00-17:00",
		"thursday": "09:00-17:00",
		"friday": "09:00-12:00, 13:00-17:00",
		"saturday": "",
		"sunday": ""
	}
}
```

Working hours default to 09:00–17:00, Monday to Friday. Public holidays are not skipped.

## T3 Code

The Worktrees header provides **Open Chat**, **New Thread** and **New T3 Task**.

**New T3 Task** asks what the agent should do, then has T3 create a worktree from the base branch and start the agent there. Your window stays where it is; click **Open Chat** in the status bar to follow along. T3 names the branch, unless the text contains an issue key that matches `issuePatterns` in `worky.json`. Then the branch is named after the first key, in upper case:

```json
{
	"issuePatterns": ["ABC-\\d+"]
}
```

With this, pasting `https://tracker.example/issue/ABC-1234/…` or `abc-1234` gives the branch `ABC-1234`. If that branch already has a worktree, the agent starts there instead. T3 runs its own project setup in the new worktree, not `worky.json` setup.

T3 Code is optional. Run its server on the same machine as the repository and add the project to T3. Keep the T3 desktop app connected to open chat links. Worky finds the `t3` command on its own, both for a server T3 manages as a service and for one the desktop app runs; set `worky.t3.cliPath` only for other setups.

## Requirements

Git, VS Code 1.96+, and Bash for setup commands. macOS and Linux are supported.
