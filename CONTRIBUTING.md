# Workflow

- Branch from `main`. Name it `<module>/<what>`, e.g. `7.4/calendar-sync`, `fix/share-picker`.
- Rebase on `main` before opening the PR (`git fetch && git rebase origin/main`). Never force-push `main`.
- Open a PR into `main`. CI (typecheck, tests incl. Postgres tests, build) must pass.
- Squash-merge. The branch is deleted on merge.
- `main` auto-deploys to staging (the deploy step is added once the staging host is known); prod comes later.
