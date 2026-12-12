---
name: vault-sync
description: Bring the dTuber Obsidian vault (`$DTUBER_VAULT`) up to date with this repository after new commits. Proposes new bugs and follow-ups, marks tracked items whose fix landed, and lists reference notes the changes touched, then applies what the user approves. Use when the user runs /vault-sync, or asks to sync, refresh, or catch the vault up after a pull or merge.
---

# Sync the vault with the repository

The dTuber planning vault is a separate git repository on a network share. Its path is in the `DTUBER_VAULT` environment variable: resolve it once with `echo "$DTUBER_VAULT"` and pass the absolute path to the file tools. If the variable is unset, ask the user for the path. Obsidian runs as a Flatpak and opens the same folder through a document-portal path under `/run/user/1000/doc/`; edit the files under `$DTUBER_VAULT`. Its `Home.md` documents the folders, statuses and properties. Never open `Engineering/ips and keys.md`; it holds personal credentials.

- **Search:** use `rg --glob '*.md' <pattern> "$DTUBER_VAULT"`. `rg` skips `.git` by default. Do not run `grep -r` or `find` over the vault without excluding `.git`, because walking `.git` over the network share is slow.
- **Git:** the share's files belong to another user ID, so plain `git` in the vault fails with `detected dubious ownership`. Run it as `git -c safe.directory="$DTUBER_VAULT" -C "$DTUBER_VAULT" <command>`. Do not add a global `safe.directory` entry unless the user asks.

## What the vault tracks

- **Reference notes** in `05 Reference/Existing Implementation` describe what the code does. Their frontmatter records `inspected`, `evidence`, `source_revision` and `source_state`.
- **Bugs** (`type: bug`) in `04 Testing/Bugs`: something wrong, including an active workaround.
- **Follow-ups** (`type: follow-up`) in `03 Development/Follow-ups`: a documented next step. `kind` is `decision`, `tuning`, `code`, or `upstream`.
- **`Known Limits.md`**: limitations by design or not built, one table row each, with a "Tracked as" link when a follow-up exists.
- **`Source Evidence.md`**: its frontmatter `source_revision` is the last synced revision.

Tracked notes carry `status` (`inbox`, `open`, `next`, `doing`, `fixed`, `done`, `dropped`), `area`, `source` (`capture` or `repo`), `found_in` and `fixed_in`. Templates are `Templates/Bug.md` and `Templates/Follow-up.md`.

## 1. Find what changed

1. Read `source_revision` from `05 Reference/Existing Implementation/Engineering/Source Evidence.md`. That is the baseline. Compare it with `git rev-parse HEAD` and `git status --short`.
2. Record the HEAD hash now and use it as the end of the range for the whole sync. Write that hash, not a later HEAD, into the notes. Commits that land during the sync belong to the next one.
3. Check the baseline with `git merge-base --is-ancestor <baseline> <HEAD>`. If it is not an ancestor, for example a pre-rebase branch hash, read the range as `git log <baseline>..<HEAD>`, cite only `main` hashes in notes, and say so in the Source Evidence entry.
4. If the baseline equals HEAD, skip to step 2 and only re-check open items.
5. Otherwise collect, for `<baseline>..<HEAD>`:
   - `git log --oneline` and `git diff --stat`.
   - New or changed files in `docs/ai/adr/`, `docs/ai/audits/`, and `docs/ai/context/upstream-watch.md`. Read their open items, consequences and follow-up sections.
   - `.omo/plans/` and `.omo/boulder.json`, including untracked plans. A plan is work, not behavior: confirm in code before treating anything as built.
   - Workaround and debt markers added or removed: `git diff -U0 <baseline>..<HEAD> -- . ':!**/node_modules/**' | grep -E '^[+-].*(NOTICE:|TODO|FIXME)'`.
   - Branches that landed: `git cherry <HEAD> <branch>` for branches named in follow-ups.
   - Commits that changed motion: `git log --format='%h %cs %s' <baseline>..<HEAD> -- <paths>`, with the paths of the Natural or Live2D and MMD rules in `followUpRules` (`scripts/dev-tools/verify-plan.ts`).

## 2. Check open tracked items

List bug and follow-up notes whose `status` is not `done` or `dropped`, with `rg` over the two folders. For each, read its evidence paths and run `git log --oneline <baseline>..<HEAD> -- <paths>`.

- If a commit plausibly fixes it, read the change. Propose `status: fixed` with `fixed_in: <short hash>` only when the code shows the fix. Never propose `done`: that needs an app check or test run.
- If the evidence path no longer exists, find where the code moved and propose an evidence update. If the code was deleted with a retired host or feature, propose `dropped` with the removing commit.
- If an item looks obsolete, propose `dropped` with a reason.

## 3. Map changes to reference notes

For each changed source path, search `05 Reference` with `rg --glob '*.md'` for notes that cite it or its directory. For deleted paths, list them with `git diff --name-status --diff-filter=D <baseline>..<HEAD>` and search every vault folder, not only `05 Reference`. Also consider notes that own the area even if they do not cite the exact file; `Repository Map.md` and `System Map.md` route areas to notes.

## 4. Propose

Show everything before writing anything. Use these tables:

| New item | Type | Area | Kind or severity | Evidence |
| --- | --- | --- | --- | --- |

| Tracked item | Proposed change | Evidence |
| --- | --- | --- |

| Reference note | Why it needs refreshing |
| --- | --- |

When motion changed, propose one motion review note: title `Motion review <baseline short>..<HEAD short>`, `kind: tuning`, `area: avatar`. List each motion commit's hash, date and subject, the changed paths, and the scenarios and seeds to replay, taken from the commits, their plans, or `qa:motion3d affected` output; when none are named, say so. The user judges naturalness from it later, so a complaint can be placed in time and bisected; it blocks nothing. When MMD body motion changed and the tip run exists or can be run, make a scene of it per named scenario with `pnpm lab:motion3d review scene <tip run> --store <motion-review directory>`, adding `--reference <run>` when a captured run of the same scenario on the same model exists. The motion review site reads its store from `AIRI_QA_STORE` and listens at `http://$AIRI_MOTION_REVIEW_HOST:$AIRI_MOTION_REVIEW_PORT/`, with the defaults the [motion-review README](../../../apps/motion-review/README.md#usage) gives. Pass `--store` `AIRI_QA_STORE` itself when it names a `motion-review` directory, and otherwise `.temp/qa/motion-review` once `pnpm qa:setup store` has linked `.temp/qa` into the store. Cite the scene ids, never commit the scenes, and end the note with the site's address, where the user watches them.

Also list Known Limits rows to add, change or remove, and new ADRs for the table in `03 Development/Decision Log.md`. When a change moves an avatar system onto another model type, list the cells to update in `02 Design/Avatar/Natural Coverage by Model Type.md`.

Rules for proposals:

- Code is the authority. ADRs, audits and plans are leads. Before proposing an audit finding as open, check the commits after the audit date.
- Search existing bug and follow-up titles and evidence first. Extend an existing note rather than creating a duplicate.
- Group findings that share one fix into one note. Do not create a note per TODO; keep only markers that affect this fork's companion experience or document a real defect.
- Say whether each item was verified in code or only stated in a document.
- Do not invent severity, priority or acceptance criteria. Use `annoying` and `not sure` when the source says nothing.

## 5. Apply what the user approves

- **New items:** write them with the matching template's sections, `status: inbox`, `source: repo`, `found_in: <short HEAD>`, `fixed_in: ""`, and today's `created`. An `area: avatar` item also gets `system` and `renderer`, using the values in the vault's `Home.md` (Areas section). Bugs go in `04 Testing/Bugs`, follow-ups in `03 Development/Follow-ups`. `/vault-triage` reviews them next.
- **Status changes:** set `status` and `fixed_in`, and add one dated line under the note's fix or evidence section saying what changed.
- **Reference notes:** inspect the source before changing a claim. Update the affected text, then set `inspected` to today, `source_revision` to the full HEAD hash, `source_state` to `working-tree` (or `clean`), and keep `evidence: source-inspection` unless something was run. Leave notes the changes did not touch at their old revision.
- **Known Limits and Decision Log:** apply the approved rows.
- **Source Evidence:** set its `source_revision` to the full HEAD hash and add a short dated entry naming the revision range, the notes re-inspected, and the items created or closed.
- Keep code paths in backticks, relative to the repository root. Use basename wiki links to notes that exist.
- Do not commit or push the vault. Its obsidian-git plugin is set to commit and push every 10 minutes while Obsidian is open, but that plugin may not run under the Flatpak. Before writing, run `git status --short` and `git log -1 --format=%ci` in the vault. If changes are older than a day and uncommitted, tell the user that the vault is not being backed up.

Finish with a short list: items created, items marked fixed or dropped, reference notes refreshed, the new synced revision, and the vault's backup state.
