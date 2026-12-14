# Polarein Business Suite

One workspace for project-based firms: pages, tables, meetings, calendar, Google Workspace, access and clients, alerts and connectors.

- PRD and build plan: [PRD Explorer v2.0](https://claude.ai/artifact/LJyiqopHk2fv2nHgngZpYm)
- Tracked in PBS itself: the **PBS Tasks** table in the PBS teamspace, one row per PRD requirement (161), with a Module per milestone (7.0–7.9), Status, Priority, dates, Reviewer and the description and checklist in each row's page. The teamspace's progress and module bars count this table (Edit details ▸ Progress source). `reckon.tasks.json` is the historical seed it was imported from; Reckon is no longer the tracker.
  - Re-run the import with `pnpm import:pbs-tasks`. It matches rows by Key and updates the seed fields, never duplicates, and leaves each row's Status, Assignee and page body to PBS. `--reckon-status` also copies Reckon's live statuses (read only) over existing rows.
- UI follows Reckon: see `DESIGN.md`.
- Put the task key in commit messages, e.g. `PBS-7.2.4: add column types`.
