# Issue tracker: GitHub

Issues and specs for this repo live as GitHub issues. Use the `gh` CLI for all operations.

## Conventions

- **Create an issue**: `gh issue -R lschneiderny/airi create --title "..." --body "..."`. Use a heredoc for multi-line bodies.
- **Read an issue**: `gh issue -R lschneiderny/airi view <number> --json number,title,body,labels,comments`.
- **List issues**: `gh issue -R lschneiderny/airi list --state open --json number,title,body,labels,comments --jq '[.[] | {number, title, body, labels: [.labels[].name], comments: [.comments[].body]}]'` with appropriate `--label` and `--state` filters.
- **Make an issue a sub-issue of a parent**: `gh issue -R lschneiderny/airi create --parent <parent> ...`, or `gh issue -R lschneiderny/airi edit <parent> --add-sub-issue <child>` afterwards (`gh` 2.94+). Older `gh`: `gh api --method POST repos/lschneiderny/airi/issues/<parent>/sub_issues -F sub_issue_id=<child-db-id>` (database id, as in **Blocking** below). Without sub-issues, put `Part of #<parent>` at the top of the child body.
- **Blocking**: GitHub's **native issue dependencies**, the canonical, UI-visible representation. Add an edge with `gh issue -R lschneiderny/airi create --blocked-by <n>,<n> ...` or `gh issue -R lschneiderny/airi edit <child> --add-blocked-by <blocker>` (`gh` 2.94+). Older `gh`: `gh api --method POST repos/lschneiderny/airi/issues/<child>/dependencies/blocked_by -F issue_id=<blocker-db-id>`, where `<blocker-db-id>` is the blocker's numeric **database id** (`gh api repos/lschneiderny/airi/issues/<n> --jq .id`, _not_ the `#number` or `node_id`). Where dependencies aren't available, fall back to a `Blocked by: #<n>, #<n>` line at the top of the child body. A ticket is unblocked when every blocker is closed.
- **Count open blockers**: `gh api repos/lschneiderny/airi/issues/<n> --jq .issue_dependencies_summary.blocked_by` (open blockers only; 0 means startable). `gh issue -R lschneiderny/airi view <n> --json blockedBy` also lists closed blockers, so filter it: `--jq '[.blockedBy.nodes[] | select(.state == "OPEN")] | length'`.
- **Comment on an issue**: `gh issue -R lschneiderny/airi comment <number> --body "..."`
- **Apply / remove labels**: `gh issue -R lschneiderny/airi edit <number> --add-label "..."` / `--remove-label "..."`
- **Close**: post the explanation with `gh issue -R lschneiderny/airi comment <number> --body "..."`, then `gh issue -R lschneiderny/airi close <number>`. On an already-closed issue, `gh issue -R lschneiderny/airi close --comment` drops the comment and still exits 0.

The repo is `lschneiderny/airi`, a fork of `moeru-ai/airi`. Never file issues, comments, or labels into `moeru-ai/airi`: in a fork, `gh` can default to the upstream parent, so always pass `-R lschneiderny/airi` (or `repos/lschneiderny/airi` for `gh api`).

The Obsidian vault (`$DTUBER_VAULT`, used by `/idea`, `/vault-triage`, and `/vault-sync`) remains the capture inbox. These skills do not write to it.

## Results and handoffs

| What you have | Where it goes |
| --- | --- |
| Proof that a change works, with its complete measurements | The pull request body |
| A result that a later ticket needs | A comment on that ticket: the finding in a few lines, and a link to the pull request |
| A gap or limit that needs work | A new issue, as a sub-issue of the spec |
| Changed behaviour, or a limit that stays | The doc of that feature, replacing the text it makes wrong |
| Working notes and state within a run | The run folder, or `.scratch/` |

Status is the state of the issue and its sub-issues. Write ticket criteria in these terms, for example "Report foot error before and after in the pull request, and comment the result on #376".

## Pull requests as a triage surface

**PRs as a request surface: no.** _(Set to `yes` if this repo treats external PRs as feature requests; `/triage` reads this flag.)_

When set to `yes`, PRs run through the same labels and states as issues, using the `gh pr` equivalents:

- **Read a PR**: `gh pr view <number>`, then `gh pr view <number> --comments` (off a TTY, `--comments` prints only the comments, not the body), and `gh pr diff <number>` for the diff.
- **List external PRs for triage**: `gh api --paginate 'repos/lschneiderny/airi/pulls?state=open' --jq '.[] | select(.author_association | IN("OWNER","MEMBER","COLLABORATOR") | not) | {number, title, author: .user.login, author_association, labels: [.labels[].name]}'`.
- **Comment / label / close**: `gh pr comment`, `gh pr edit --add-label`/`--remove-label`, `gh pr close`.

GitHub shares one number space across issues and PRs, so a bare `#42` may be either: resolve with `gh pr -R lschneiderny/airi view 42` and fall back to `gh issue -R lschneiderny/airi view 42`.

## When a skill says "publish to the issue tracker"

Create a GitHub issue.

## When a skill says "fetch the relevant ticket"

Read it as in **Read an issue** above.

## Wayfinding operations

Used by `/wayfinder`. The **map** is a single issue with **child** issues as tickets.

- **Map**: a single issue labelled `wayfinder:map`, holding the Notes / Decisions-so-far / Fog body. `gh issue -R lschneiderny/airi create --label wayfinder:map`.
- **Child ticket**: an issue linked to the map as a GitHub sub-issue (see **Make an issue a sub-issue of a parent**). Where sub-issues aren't enabled, add the child to a task list in the map body and put `Part of #<map>` at the top of the child body. Labels: `wayfinder:<type>` (`research`/`prototype`/`grilling`/`task`). Once claimed, the ticket is assigned to the driving dev.
- **Blocking**: see **Blocking** under Conventions.
- **Frontier query**: list the map's open sub-issues with no assignee and no open blocker, in map order; the first wins. `gh api --paginate repos/lschneiderny/airi/issues/<map>/sub_issues --jq '.[] | select(.state == "open" and (.assignees | length) == 0 and .issue_dependencies_summary.blocked_by == 0) | "#\(.number) \(.title)"'`. Without sub-issues, read the children from the map's task list instead, and drop any with an assignee or an open issue in its `Blocked by` line.
- **Claim**: `gh issue -R lschneiderny/airi edit <n> --add-assignee @me`, the session's first write.
- **Resolve**: `gh issue -R lschneiderny/airi comment <n> --body "<answer>"`, then `gh issue -R lschneiderny/airi close <n>`, then append a context pointer (gist + link) to the map's Decisions-so-far.
