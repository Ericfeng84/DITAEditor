---
title: Feature tour
description: Manual workbench and task assignment, dual-mode editing, document outline and reordering, workspace search and safe refactoring, lossless round-trip, CALS tables, keyspaces and conref, DITAVAL projection, map trees, troubleshooting and glossentry, Smart Paste, Bookmap, comments and tracked changes, check-out locks, paired translation and bilingual review, DITA-OT publishing, and AI review.
updated: '2026-12-16'
---

DITAEditor's features follow one chain: **distribute → edit → semantics → organization → collaboration → review → translation → publish → AI assistance**. Every link operates on the same standard DITA XML, and both the UI and the docs ship in Chinese and English.

## Manual workbench and topic assignment

The workbench opens on the **manual list**. Each card shows the manual's topic and map counts, active branch, mounted directory and how many tasks are waiting for you, with actions to attach a local folder, create a manual, archive or restore it.

The **My assignments** rail has two views: work assigned to me, and work I delegated.

- A task binds `(manual, branch, topic, assignee, due date, note)` and moves between pending, in progress and done.
- Overdue tasks turn red and disappear from the queue as soon as they are completed.
- Assigning, reassigning and completing touch SQLite only — no DITA XML is rewritten and no extra Git commit is created.

Manuals and tasks make "who writes which topic, and by when" visible while the documents stay standard XML in your repository.

## Dual-mode editing

- **Visual mode**: a native ProseMirror schema. DITA elements are nodes, not marks, so empty elements, nesting order, and per-element attributes survive.
- **Source mode**: CodeMirror 6 with XML syntax, well-formedness diagnostics, and `@dita/core`-driven completion.
- **Switch guard**: `checkXmlWellFormed()` runs before entering visual mode. On failure the switch is blocked with line, column, offset, and message.
- **Structure guidance**: `DITA_SEQUENCE_MODEL` centralises child ordering and cardinality for genuinely ordered containers; the editor hints instead of blocking, and `conref` / `conkeyref` elements skip required-child checks.

Mixed content is never wrapped in synthetic `<p>` tags: bare text inside `<li>`, `<dd>`, or `<entry>` maps to `xml_text_block` and unwraps on serialization.

## Document outline and structural reordering

A collapsible outline (`DocumentOutlinePanel`) sits beside the editor with two densities — structure skeleton and all blocks — plus instant filtering by text, tag or ID.

- **Bidirectional locating**: clicking an outline entry jumps to the matching block in the visual, split or source view, and the entry highlights as the caret moves.
- **Drag to reorder**: every move is checked against `DITA_SEQUENCE_MODEL`; cross-container moves (a paragraph into another `section`, a list item into another list) are allowed only where the content model permits, and illegal targets explain why.
- **Keyboard and undo**: `Alt+↑/↓` matches dragging; a reorder lands as a single ProseMirror transaction and one undo reverts it.
- **Safety bounds**: read-only roles, files checked out by someone else, and multi-`tgroup` tables stay undraggable; a rejected drag always explains itself instead of blocking the document.
- **Shortcut and layout**: `Cmd/Ctrl+Shift+O` toggles the panel; its width is draggable and remembered (240px default, 180px minimum).

## Lossless round-trip and minimal diffs

The pipeline is `XML → slimdom → ProseMirror Doc → slimdom → XML`. The following must survive byte for byte:

- the XML declaration and `<!DOCTYPE>` (including PUBLIC/SYSTEM and internal subsets);
- comments, processing instructions (`<?xml-model?>`, review markers), and CDATA;
- namespaces plus `xml:*` and `ditaarch:*` attributes;
- attribute order (each node stores `rawAttrs: XmlAttributeEntry[]`).

Serialization is deterministic: `roundTrip(roundTrip(xml)) === roundTrip(xml)`. Editing one text node changes exactly one line.

## OASIS CALS tables

- `<colspec>` stays an explicit child of `cals_tgroup`, so comments and PIs are not moved.
- `namest` / `nameend` / `morerows` become `colspan` / `rowspan` and an occupancy grid, while the original attributes are retained.
- When multiple `tgroup` elements are detected, the UI avoids destructive visual edits and guides you back to source.

## Single sourcing

### Keyspace

Starting from the root map, `keydef` entries (including `keyscope`) are resolved with BFS into a `key → href/text/shortdesc` map. The **Keys** panel supports search, navigation, and inserting `keyref`.

### Conref

`conref` / `conkeyref` / `conrefend` expand read-only in the editor; the underlying XML is untouched. The resolver performs DFS cycle detection and specialization checks, reporting cycles explicitly. Authors can also create `processing-role="resource-only"` warehouse topics with auto-registered `<keydef>` entries, assign semantic IDs in place, extract existing blocks to a warehouse from the block handle or attribute inspector, and jump straight to reuse insertion from the `/` slash menu, `+` block inserters, or the toolbar.

### DITAVAL projection

A `.ditaval` file is parsed into rules and evaluated against profiling attributes, producing `include` / `exclude` / `flag`. The view can show everything, dim exclusions, or hide them; publishing always uses the original XML.

## DITA maps

- A `react-arborist` tree supports `topicref`, `mapref`, `topichead`, `topicgroup`, `keydef` and `<reltable>`.
- Paths use POSIX semantics for cross-platform consistency.
- The tree shares a multi-tab workbench with topic editing, so state is not lost.

## High-frequency authoring and complete DITA 1.3 IA (Phase 25)

- **`troubleshooting` and `glossentry`**: rules, templates and structure guidance for `trouble` / `condition` / `remedy` / `responsible` and `glossterm` / `glossdef` / `glossBody` / `glossAlt` and friends; a glossary semantic index drives hover definition cards and guided insertion.
- **Smart Paste**: HTML / Markdown / plain text / images are normalised, converted to tables or wrapped into ordered containers, then placed at a legal target; supports outside-tag insertion, a gap paste button and tag NodeSelection.
- **Bookmap first-class**: Bookmap content models, templates, a metadata card, guided placement of new keys and one-click lossless `repairBookmapStructure()`; plus New Bookmap, batch mount and header filtering.
- **`.ditaval` and `<reltable>` visual editors**: `.ditaval` gets dual-mode visual + source editing (default action, rule CRUD and ordering, `flag` / `style-conflict`); `<reltable>` is edited as a matrix of rows, columns and cells.

## Workspace search, Where-Used and safe refactoring

The sidebar search panel is organised into four layers — mode, scope, match and filters — so query language, matching strategy and file filtering never share one crowded row:

- **Mode**: text, regex and XPath are an explicit three-way choice. XPath is read-only and queries XML structure directly; element/attribute searches are covered by expressions such as `//note[@type='warning']`, so the web UI no longer exposes a separate `element-attr` mode (the `@dita/core` and API capability remains).
- **Scope**: whole workspace, active map or current file, always visible; an option is disabled when there is no active file or root map.
- **Match**: case-sensitive, whole word and text-only; text-only skips tags and attribute values.
- **Filters**: file kinds, topic types and a path glob are folded into their own panel; every active condition appears as a removable chip and the filter count stays in sync.
- **Results**: grouped by file with matching lines, and the result header echoes the query and scope actually executed. Editing the form marks the old results as stale; replace previews reuse the last executed query so a new condition can never replace against old results.
- **Replace**: `Cmd/Ctrl+Shift+H` opens the replace row, which always previews the full diff before applying; XPath results stay read-only.
- **Where-Used and safe refactoring**: inspect references to files, elements, keys and image assets; safe rename rewrites maps, `xref`, `conref`/`conkeyref`, `keyref` and relative paths, while delete impact analysis lists affected references and requires confirmation.

Shortcuts: `Cmd/Ctrl+Shift+F` focuses search; `Cmd/Ctrl+Shift+H` focuses replace.

## Collaboration and versioning

- **Clean baseline plus a personal draft overlay**: each branch `workDir` stays exactly at Git `HEAD`; uncommitted edits, creates, deletes, renames and draft images live in SQLite `working_drafts` and are visible only to the lock holder. Two authors editing the same map on one branch never pollute each other’s validation, AI context or publish snapshot.
- **Exclusive check-out locks** keyed by `(project, branch, file_path)`; expiry is controlled by `DITA_LOCK_TTL_HOURS` and renewals are judged by `updatedAt`.
- **Explicit target views**: diagnostics, strict DITA-OT validation (defaults to `my_drafts`) and AI context read the baseline plus your own drafts; formal publishing defaults to the clean baseline (`HEAD` / `Tag` / `Commit` snapshot), with an optional preview limited to your drafts.
- **Merges and rollbacks**: `git merge-tree` preflights, isolated merge commits, per-file conflict resolution in MergeView, tags, single-file restore (draft or commit mode) and commit revert, with protected branches refusing deletion.
- **Version audit**: `version_audit_logs` records check-out, handoff, cancel, force-unlock, check-in, branch and tag operations, merges, reverts and publishes — SQLite only, never XML or Git metadata.
- **Admin force-unlock** backs up the draft and current content as patches before releasing the lock.
- **Git panel regrouped by authoring scenario**: My changes / Checked out, no changes / Held by others / History and restore / Release tags, with discard-draft and cancel-checkout confirmations and handoff.

## Comments, tracked changes and SME review

Review no longer requires an exported Word file: SMEs comment on the read-only topic and the author resolves tracked edits on the same XML, then both land together at check-in.

- **Lock-free SME comments**: a `viewer` can select text, write a comment, `@`-mention a colleague and attach a suggested replacement without checking the file out. Threads live in SQLite only — no lock, no draft, no change to the shared worktree.
- **Review sidebar**: the topic inspector gains a Review tab that unifies pending tracked changes, Oxygen XML comments and SME threads, with all / changes / comments / @me / resolved filters. File-tree and tab badges follow the count.
- **Tracked changes**: typing, deleting and replacing text or inline elements records standard Oxygen-compatible processing instructions (`<?oxy_insert_start?>` / `<?oxy_insert_end?>` / `<?oxy_delete?>`). Each change is accepted or rejected individually, and all / final / original previews are read-only.
- **Oxygen compatibility**: `<?oxy_comment_start?>` comments and block-level revisions written by external Oxygen show up in the editor and survive visual ↔ source round-trips byte for byte; any DITA tool can still open the file.
- **Check-in and publish**: check-in summarises pending changes and open comments with a one-click "accept all tracked changes"; publishing defaults to rejecting pending edits (`clean-reject`), and can also accept them (`clean-accept`) or produce a review-highlighted HTML5 / PDF copy.
- **AI on a thread**: request an AI rewrite for a specific review thread; the proposal still goes through diff confirmation, and applying it prompts you to mark the thread resolved instead of closing it silently.

## Paired translation and bilingual review

A target language is not a field in a translation store; it is a **real manual** with its own directory, Git repository, branches, locks and publish theme. The translation center pairs a source manual with a target manual file by file, then scans, incrementally translates, reviews and checks in on that pair.

- **Language lineage**: a target can become the next source (`zh-CN → en-US → ar-SA`), with a non-blocking warning while an upstream edition is unsynced.
- **Incremental sync**: `git diff` finds additions, edits, renames and deletions; a three-way `S0 × S1 × T0` match reuses unchanged segments and sends only genuinely changed ones to the model.
- **Bilingual review**: side-by-side, stacked, focus-reading and XML-diff views; edit each segment as rich text or raw XML, insert missing inline tags, and keep `id`/`href`/`keyref` attributes identical to the source.
- **Terminology and QA**: global or manual glossaries, DNT and forbidden renderings, placeholder and inline-tag conservation, optional independent AI review and strict DITA-OT validation.
- **Nothing lands until check-in**: reviewed output goes to the target draft overlay first and advances the target branch only on check-in; unlinking never deletes translations.

Read the full workflow and its boundaries in [Paired translation and bilingual review](/en/docs/translation).

## Publishing and strict validation

- Strict validation: `dita --validate=yes --processing-mode=strict`, returning DTD/RNG issues with positions.
- Outputs: HTML5 and PDF, the latter using the pure-XML Noto CJK font-mappings plugin.
- Async queue: SQLite plus an in-process concurrency limit, streamed SSE logs, cancellation, and artifact retention.
- Single container: Node 22 + JRE 21 + DITA-OT 4.2.1 + Noto CJK.

## AI assistance

AI only proposes fragments:

1. The client sends a target scope (the whole topic by default) plus context.
2. The server calls an OpenAI-compatible model and asks for XML.
3. The candidate goes through `normalizeCandidateXml`.
4. `spliceAndVerifyAiXml` performs a lossless splice and verification.
5. The client reviews a diff and chooses apply, check out then apply, or preview only.
6. Applying is a single ProseMirror transaction (or one CodeMirror replacement), so `Cmd/Ctrl+Z` undoes the entire AI edit.

The AI assistant panel is rebuilt on `@assistant-ui/react`: streaming Markdown layout with inline DITA tags preserved, code-block and message copy, regenerate and edit-and-resend, inline proposal and error cards, `Enter` to send / `Shift+Enter` for a newline, per-file sessions, and a palette matched to the editor and review sidebar.

## Bilingual UI

- The `zh-CN` and `en` dictionaries share one structure: `en` is typed against `zh`, so a missing key fails `pnpm -r typecheck`.
- The locale preference persists in local storage and applies instantly without a reload; dates, durations and relative times are formatted with `Intl`.
- The marketing site, docs and workbench follow the same convention, with fully mirrored `/` and `/en` content.
- Publishing is locale-aware too: PDF titles, font mappings and build logs follow the interface language.

## Try it now

[Open the online workbench](https://www.cemplatformcvs.cloud/dita) to browse the demo map tree, edit topics, test single sourcing, and validate or publish directly. For model configuration, read [AI setup and security boundaries](/en/docs/ai-setup).
