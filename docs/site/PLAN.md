# Marketing page: concept and plan

Written 26 Dec 2026. Aman's message for it: PBS is an easy way to run the complete company, to manage and find everything in one place, with automation, and easy to configure and test.

**Words:** professional English only, no Hindi-English lines, no slogans. No other product's name and no comparison. No "tracking": performance, visibility, control. Parts that come from other projects are described by what they do, never by name.

## What stands out (checked in the code and docs)

- One search over pages, records and meetings, within each person's access.
- Workflows with conditions and approvals, tested on a real record before they are published.
- Dashboards and charts from live records.
- Access by person, row and column.
- It runs on the firm's own server. Speech becomes text there too, and the sound is deleted. Only the written transcript goes to Claude, for the notes.
- The PBS notetaker joins the Google Meet.
- A meeting becomes notes, the notes become tasks in a table, and a task that is already there isn't added twice.
- A client sees only the rows and columns picked for them, and "View as client" shows their screen first.
- Formulas in plain words with a one-click fix, Excel headings that find their columns, sign-in without a password.

**Not claimed:** prices, customers, time saved, accuracy. TallyPrime, Slack, GitHub and WhatsApp are built but were never tried with a real account (`docs/automations/PRD-CHECK.md`); try them before the page goes public.

## Resources

- **Type:** Host Grotesk, OFL, one variable file through `next/font`. The app window uses the app's own system type.
- **Colour field:** own WebGL shader at half size, so it is light on phones (`src/components/site/field.ts`). No Three.js.
- **3D:** CSS transforms, moved by one loop (`src/components/site/Show.tsx`). The columns are drawn on a 2D canvas (`Columns.tsx`).
- **Workflow:** SVG; orders run along its lines (`Flow.tsx`, routes and layouts in `workflow.ts`).
- **Logos:** `ServiceLogo` (`docs/BRAND-ASSETS.md`). **Icons:** the app's own.
- **Live demo:** the app's own formula engine (`src/lib/formula`).
- No stock pictures, no generated pictures, no new package.

## Concept: four buttons

1. **Opening.** "Your entire business, working as one." Nine parts of a working day float in 3D around it. Scrolling pulls them together into the PBS window.
2. **Four buttons.** Start recording, Stop recording, Send to tasks, Share: the app's words. A pointer presses each one, and colour spreads like ink from that button over the whole screen. The same three tasks go from the talk to the notes to the table, then the window turns over and shows the client's side.
3. **Running the company**, one full screen each: find anything in one search; automation as a workflow that draws itself, with orders running through it, a limit the visitor moves and a test on one row; performance as a turning landscape of columns; access that changes with who is looking; the server coming apart into its layers.
4. **Simple to set up, simple to manage.** The visitor types in the real formula engine and presses the real one-click fix; Excel headings find their columns; sign-in has no password.
5. **Connections**, a ring in 3D, then the closing line.

## Look (Aman, 26 Dec: "better and premium feel")

- Two grounds take turns: pearl `#f4f6fb` and midnight `#070b1e`. Royal blue `#2350e6` carries the meaning, coral `#ff9a68` marks one thing per screen. No full screens in bright yellow, red or green.
- The four story scenes have a dark or pearl ground with moving light: coral for recording, sand for notes, blue for the table, green for the client.
- Large, light type with tight spacing, thin lines, soft long shadows, glass only on the access table and the top bar.
- One Open PBS button is visible at a time: the bar's own button hides while the opening or the closing one is on screen.

## Rules

- Only true statements; the names in the window are an example.
- "Reduce motion": nothing floats or flies, scenes change in place.
- No new package. All text in `messages/en/site.json`.
- Shown at `/product`. At `/` for people who are not signed in only with `PBS_HOMEPAGE=1` (`src/proxy.ts`). `PBS_DEMO_URL` (https or mailto) adds "Book a demo". There is no sign-up yet (`docs/proposals/sign-up.md`).
