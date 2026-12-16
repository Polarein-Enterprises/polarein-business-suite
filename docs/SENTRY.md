# Sentry

PBS reports errors, traces (sampled) and logs to one Sentry project, `polarein-users/pbs` (platform javascript-nextjs). The web app (browser, server, edge) and the collab process (Hocuspocus, reminders, recurrence, the meetings worker and the realtime audio gateway) use the same DSN. Events carry a `service` tag: `web`, `collab` or `realtime`.

## Set up

1. In Sentry, create the project (Next.js) in the `polarein-users` organisation. Copy its DSN.
2. In `.env` set (see `.env.example`):
   - `SENTRY_DSN` and `NEXT_PUBLIC_SENTRY_DSN` to the DSN (the second one is what the browser reads and is baked in at build time, so rebuild after changing it).
   - `SENTRY_ENVIRONMENT` to `development`, `staging` or `production`.
   - Optional `SENTRY_TRACES_SAMPLE_RATE` (default 1.0 in development, 0.1 otherwise).
3. Restart `next dev` / `next start` and `pnpm collab`.
4. Optional, for readable stack traces: create an auth token in Sentry (Settings > Auth Tokens, scope `project:releases` and `org:read`) and set `SENTRY_AUTH_TOKEN` in the environment of the machine that runs `pnpm build`. Without it the build skips the upload and still succeeds. Never commit it.

With the DSN empty Sentry does not start and makes no network requests.

## What is captured

- Server: Server Components, route handlers, server actions and middleware (`onRequestError` in `src/instrumentation.ts`), plus uncaught errors.
- Browser: uncaught errors, unhandled rejections, React render errors (`src/app/global-error.tsx`, `src/app/(app)/error.tsx`) and route transitions.
- Collab process: uncaught errors and every `console.error` (the servers report caught errors that way), realtime connection failures.
- Session Replay and the feedback widget are off.

## Privacy

`sendDefaultPii` is off. Before anything leaves, `src/lib/sentry-options.ts` removes request bodies, cookies, headers and query strings, reduces the user to an id, and masks email addresses in messages and breadcrumbs. The app attaches no page content, props or salary data. The one thing it cannot filter is the text of an exception message, so keep sensitive values out of `Error` messages.

## Connect Claude to Sentry (MCP)

```
claude mcp add --transport http sentry https://mcp.sentry.dev/mcp
```

Then run `/mcp` in Claude Code and sign in to Sentry once. Claude can then list and read issues of this project.

## Checking it

To verify the setup, temporarily add a route handler that throws (e.g. `src/app/api/sentry-test-error/route.ts` with `throw new Error("Sentry test error")`), open it, and look for the issue with the tag `service:web` in Sentry. Remove the route afterwards.
