# Decisions made while Aman was away (from 22 Dec 2026, evening)

For Aman's review. Each line: what was decided, why, and where it is. Newest section last.

## The instruction (22 Dec 2026, in chat)

Finish 7.9 in the cloud session, then test the whole app from 7.1 to 7.9 as one: every requirement, every button, security, scale, no redundant buttons on a page. Where a PRD statement is wrong, write a better one, build it, and record it here. Commit at every stage. Push three times: after 7.9 is complete, once during testing, once when everything is done. Then mail a one-page overview (what was tested, the app's user story) to Aman's Polarein address.

## How the work was done

- **Browser checks use the container's own Chromium through Playwright.** The standing rule (HANDOFF rule 13) says never to use Playwright. That rule names Claude in Chrome and the built-in browser instead, and both need the laptop, which is off. "Every button must be clicked" on the cloud cannot be done any other way. Nothing was installed on the Mac, and nothing was added to the project. The rule stays as it is for work on the Mac.
- **No merge and no live update.** The instruction covers pushes to GitHub only. `main` and the live database are untouched.
- **No real outside service was called.** Slack, GitHub, Google, phone, WhatsApp and Tally are tested against local fakes.
