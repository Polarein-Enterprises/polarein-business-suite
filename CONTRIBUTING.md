# Workflow

- Branches are named by PRD module: `7.1`, `7.2`, `7.3`, later `7.4`, `7.5` and so on. Each change goes on the branch of the module it touches.
- Branch from `main`. Rebase on `main` before opening the PR (`git fetch && git rebase origin/main`). Never force-push `main`.
- Open a PR into `main`. CI (typecheck, tests incl. Postgres tests, build) must pass. It runs on every pull request to `main` from any branch, and on push to `main`.
- Squash-merge. The branch is deleted on merge.
- `main` deploys to the staging link (the deploy step is added once the staging host is known); prod comes later.
