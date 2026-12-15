# Organisation settings: build spec

Written 15 Dec 2026. Covers Settings (Account and Organisation), the workspace switcher and the account menu.

**Words.** In code, an organisation is a `workspace` (one `workspaces` row). In the UI it is always "organisation". A teamspace is a group of pages inside one organisation. A "team" is a department (`teams`) and gives no page access by itself.

**Builds on.** The Organisation settings work in progress on 15 Dec, described in `docs/organisation.md`: `users.role`, `users.removed_at`, `teams`/`team_members`, `workspaces.settings.org` and `["org.billing"]` (`src/lib/org.ts`), `/settings/organisation/*`. This spec keeps its storage, URLs and rules. Where the two differ, this spec says so and gives the change.

**Sources.** Notion help centre pages *Workspace settings*, *Add members, admins, guests and groups*, *Intro to teamspaces*, *Create, delete and switch workspaces* and *Account settings*. Linear docs *Workspaces* and *Members and roles*. Slack *Permissions by role*. ClickUp help on transferring ownership and deleting a workspace. All read on 15 Dec 2026 and summarised in my own words. Items marked (k) come from memory and were not confirmed on the live docs.

---

## 1. Patterns every app shares

| Pattern | Notion | Linear | Slack | ClickUp | PBS takes |
|---|---|---|---|---|---|
| One settings surface, split into **personal** and **organisation** parts | Account / Workspace groups in one modal | Account / Administration, where Administration is admin-only | Profile vs the admin site | Personal vs Workspace settings | Yes: a left nav with two groups |
| The org menu sits on the **org name** at the top of the sidebar | Yes; it lists every workspace for the login | Yes, with "Switch workspace" | Yes | Yes (avatar) | Already built (`WorkspaceMenu.tsx`) |
| A number shortcut jumps to the nth org | Cmd/Ctrl+Shift+1–9 | `O` then `W` opens the switcher | Cmd+1–9 | – | Already built |
| Four roles: **owner > admin > member > guest** | Owner, Membership admin, Member, Guest (plus Restricted and Temporary members on higher plans) | Owner (Enterprise), Admin, Member, Guest | Primary owner, Owners, Admins, Members, Guests | Owner (only one), Admin, Member, Guest | owner / admin / member / guest |
| At least one owner always; only owners touch owners | Owners only | Owner only | Only the primary owner can transfer | Only the owner can transfer; the old owner becomes admin | Yes. Several owners are allowed; the last one can't leave or be demoted |
| **General** page holds name, icon, URL/domain, export, and a **danger zone** at the bottom | Name, icon, trusted domains, export, analytics; danger zone has Leave and Delete | Logo, name, URL key, fiscal year start month, region | – | – | Name, logo, company details; danger zone at the bottom |
| Deleting an org: owner only, typed or emailed confirmation | Type the workspace name | Emailed code, 48-hour grace, any admin can cancel | Primary owner only | Owner only | Type the name, then a 7-day grace any owner can cancel |
| **People** page with tabs for members and guests, a role dropdown per row, and a ⋯ menu to remove | Members / Guests / Groups | Members, with Change role… and Suspend user… | Members, User groups | People, Teams | Members / Guests / Teams tabs |
| **Groups** of people (teams, departments) that you can add to spaces in one go | Groups | Teams *are* the spaces | User groups | Teams (user groups) | Teams (departments), addable to a teamspace |
| Suspending is different from removing: suspend keeps the history and frees the seat | Remove (re-adding within 30 days restores access) | Suspend | Deactivate | – | Deactivate (reversible) vs Remove (hidden, memberships dropped) |
| Admin **Security** toggles: who can invite, guests, export, public publishing | Yes (several are Enterprise-only) | Yes | Yes | Yes | Yes, all free (self-hosted) |
| Fiscal year and region settings | Language & time are personal | Fiscal year start month | Workspace language | – | FY start month (April), time zone, currency, Indian number format |

---

## 2. PBS target

### 2.1 Shape

- **Decision: a full page, not a modal.** Settings is the route `/settings/[[...section]]`. It can be linked to and refreshed, and the server renders each section. Esc or the ← in the top bar goes back to the page you came from (`router.back()`, or `/` when there is no history). Notion uses a modal; the behaviour is the same apart from the URL.
- **Layout.** A left nav 220 px wide, then the section page, max 720 px wide. On screens under 768 px the nav is the first screen; tapping an item pushes the page, and ← returns to the nav.
- **Nav, top to bottom:**
  - The signed-in person (avatar, name, email). Clicking it opens My account.
  - A "Search settings" input (P2). It filters the nav labels and the setting titles in `PERSON_DEFS`/`WORKSPACE_DEFS`.
  - **Account:** My account · Preferences · Notifications
  - **Organisation** (heading shows the organisation's icon and name): General · Company details · Billing details · People · Teamspaces · Security · Defaults · Email · Audit log
  - **Developer** (only when `viewAsAllowed()`): View as
- **Who sees which items.** Guests see only the Account group. Members see General, Company details, People and Teamspaces, all read-only, and not the rest. Owners and admins see everything. A hidden page opened by URL returns 404.
- **Controls.** Text fields save on blur and on Enter. Toggles and selects save on change. A quiet "Saved" appears next to the field for 1.5 s; a refusal shows inline in `text-danger-ink`. No page-level Save button, except in Defaults, which keeps the editor it has today.
- **URLs.** `/settings` → `/settings/account`. Organisation pages live at `/settings/organisation/<page>`, as in the work in progress. `/settings#profile` and `/settings#notifications` (account menu links) redirect to `/settings/account` and `/settings/notifications`.

### 2.2 Role matrix

O = owner, A = admin, M = member, G = guest. ✎ = can edit, 👁 = view only, – = hidden.

| Capability | O | A | M | G |
|---|---|---|---|---|
| Account pages (own) | ✎ | ✎ | ✎ | ✎ |
| General: name, icon/logo | ✎ | ✎ | 👁 | – |
| Company details | ✎ | ✎ | 👁 | – |
| Billing details | ✎ | ✎ | – | – |
| People: see members, roles and teams | ✎ | ✎ | 👁 (no emails of deactivated people) | – |
| Invite members | ✓ | ✓ | per Security "Who can invite" (default: off) | – |
| Change role member↔admin↔guest | ✓ | ✓ | – | – |
| Make owner, demote an owner, transfer ownership | ✓ | – | – | – |
| Deactivate, reactivate, remove | ✓ (anyone except the last owner) | ✓ (not owners) | – | – |
| Teams: create, edit, delete, set members | ✓ | ✓ | – | – |
| Teamspaces page: every teamspace, archived ones included | ✓ | ✓ | open ones and their own | – |
| Set default teamspaces; restore archived | ✓ | ✓ | – | – |
| Create a teamspace | ✓ | ✓ | per Security "Who can create teamspaces" (default: everyone) | – |
| Security | ✎ | 👁 | – | – |
| Defaults (theme, formats, time zone, history, embeds) | ✎ | ✎ | – | – |
| Email (SMTP setup, organisation outbox) | ✎ | ✎ | – | – |
| Audit log | 👁 | 👁 | – | – |
| Export all content | ✓ | ✓ | – | – |
| Leave organisation | ✓ unless last owner | ✓ | ✓ | ✓ |
| Delete organisation / cancel deletion | ✓ | – | – | – |

Every check runs on the server (`src/server/org-actions.ts`). The UI only hides things.

### 2.3 Account pages

**My account** (`/settings/account`)
| Control | Default | Notes |
|---|---|---|
| Photo | initials | Upload a PNG, JPEG or WebP up to 2 MB, or remove it. Stored as `users.settings["avatarUrl"]`, a `/api/files/<id>` URL, per organisation (the users row is per organisation). |
| Preferred name | from the invite | 1–80 characters (`updateProfile`, exists) |
| Job title | blank | Up to 80 characters (exists) |
| Email | – | Read-only. One email is one login across every organisation. Helper text: "To use another email, ask an admin to invite it." |
| Log out of all devices | – | Button with a confirm dialog: "Log out everywhere? You'll need a new sign-in link on every device, including this one." It deletes every `sessions` row for this email, then redirects to `/login`. |

**Preferences** (`/settings/preferences`): the existing `SettingsEditor` with the "For me" scope only (theme, density, typography, pages, tables & formats, advanced). The scope tabs move away; workspace defaults go to Organisation ▸ Defaults. Add a **Language** select with English (India) only, disabled, with the hint "More languages later". **Start week on** (Monday by default) is a P2 item.

**Notifications** (`/settings/notifications`): the existing `notifications` section of `PERSON_DEFS`, moved to its own page.

### 2.4 Organisation pages

**General** (`/settings/organisation/general`)
| Control | Default | Rules |
|---|---|---|
| Name | as created | 1–80 characters, `workspaces.name`. Shown in the switcher and the browser title. |
| Icon / logo | initial on grey | An emoji or icon (`org.icon`), or an uploaded image (`org.logoUrl`, checked by `checkIconFile`). The logo wins. Also shown in the switcher and the sidebar header in place of `LogoMark`. |
| Description, website, email, phone | blank | As in `orgDetailsSchema` |
| Time zone | Asia/Kolkata | `workspace.timezone` (exists) |
| Currency | INR | `tables.currency` (exists) |
| Financial year starts | April | `org.fyStartMonth` (1–12) |
| Working days / hours | Mon–Fri, 09:30–18:30 | `org.workingDays`, `org.workStart`, `org.workEnd` |
| **Danger zone** (bottom, red outline) | | **Leave organisation** for everyone. **Delete organisation** for owners only (see 2.6). |

**Company details** (`/settings/organisation/company`). §4 lists the fields. **Change from the work in progress:** move legal name, the address and the identifiers off General and onto this page. General stays short, as in Notion; company details are what an accountant edits.

**Billing details** (`/settings/organisation/billing`). Details printed on the documents the company issues, or used for PBS's own invoices. There are no plans, payments or seats; PBS is self-hosted.
| Control | Default |
|---|---|
| Billing name | the legal name (shown as a placeholder) |
| Billing email | blank |
| Same as registered address | **on** (hides the address fields) |
| Billing address | the §4 address fields |
| GSTIN for billing | the company GSTIN (placeholder). A different GSTIN is allowed, for a branch in another state, and is checked the same way. |

Empty state: none. The placeholders show the company values, so a blank page still reads correctly.

**People** (`/settings/organisation/people`) has three tabs. The header holds a "Search people" input and an **Invite members** button (primary), shown only to people allowed to invite.

- **Members:** people with role owner, admin or member, not removed. Columns: person (avatar, name, email), teams (chips), role (a dropdown with `ORG_ROLE_HINT` lines; read-only for those who can't change it), status ("Deactivated" badge), and ⋯. The ⋯ menu offers Make owner (owners only), Deactivate / Reactivate, and Remove from organisation. A "Show deactivated" toggle is off by default. Sorted by name.
- **Guests:** people with role guest. Columns: person, teamspaces they're in, and ⋯ (Make member, Remove). Empty state: "No guests. Guests see only the teamspaces they're added to; nothing else in the organisation."
- **Teams:** the departments. Each row shows emoji, name, colour, lead and member count; ⋯ offers Edit and Delete. A **New team** button sits at the top. Empty state: "No teams yet. Group people by department, like Sales or Design, and add a whole team to a teamspace at once." with a [New team] button.
- **Invite dialog:** one textarea for emails, separated by commas, spaces or new lines, up to 50. Role select: Member by default (Admin, and Guest, also offered). Optional teams. Optional teamspaces (the default teamspaces are pre-ticked and locked on). Button: "Invite N people".
  - Each email gets a `users` row. An existing removed row is restored instead: `removed_at` and `active` reset.
  - The sign-in link goes out through the existing mailer.
  - The result lists each email as "invited", "already a member" or "not a valid email".

**Teamspaces** (`/settings/organisation/teamspaces`)
- **Table columns:** icon and name, owners, members, access (Open / Closed / Private), **Default** (a toggle; owners and admins only), created, and ⋯ (Open, Archive / Restore).
- An **Archived** section, collapsed, sits below the table. It is hidden when empty.
- **Default teamspaces:** `teamspaces.is_default boolean not null default false`. New and reactivated members join every default teamspace as `member`. Turning Default on asks first: "Add all N members to {teamspace}?" [Add everyone]. It never removes anyone. A default teamspace must be Open; turning Default on makes it Open, and the dialog says so.
- **Empty state** (no teamspaces): "No teamspaces yet." with a [New teamspace] button, if the person may create one.

**Security** (`/settings/organisation/security`). Owners can edit; admins see it read-only. The values live under `workspaces.settings["org.security"]`.
| Toggle | Default | Enforced in |
|---|---|---|
| Who can invite members | Owners and admins (other choice: everyone except guests) | the invite action |
| Who can create teamspaces | Everyone except guests (other choice: owners and admins) | `createTeamspace` |
| Allow guests | on. When off, the Guest role can't be chosen and existing guests keep access; the hint says so. | invite and role actions |
| Allow public share links | on. When off, new links are refused and existing `share_links` stop resolving (they are not deleted, so turning it back on restores them). | `public-share.ts` |
| Allow public forms | on. Same rule as share links. | `form-actions.ts`, the forms route |
| Allow page export | on. When off, only owners and admins can export (`/api/pages/[id]/export`, CSV export). | export routes |

Each change writes an `audit_log` row, `action: "org.security"`.

**Defaults** (`/settings/organisation/defaults`): the existing `SettingsEditor` with the workspace scope (theme, formats, "Workspace only": time zone, history days, embed hosts). Owners and admins only. `saveWorkspaceSettings` must check `canManageOrg`; this removes the `ponytail:` note there.

**Email** (`/settings/organisation/email`): the existing `EmailSettings` and the outbox. Its gate changes from "owns any teamspace" (`canManageEmail`) to `canManageOrg(user.role)`.

**Audit log** (`/settings/organisation/audit`): a read-only table of `audit_log` for this workspace, newest first, 50 per page with "Load more". Columns: when (relative, with the exact time on hover), who, action (a readable label), and detail (JSON, folded). Filters: by person, by action. Empty state: "Nothing recorded yet."

### 2.5 People rules

- **Deactivate:** sets `active = false`. The person can't open this organisation and drops out of mentions and pickers. Teamspace and team memberships stay. Reactivate restores everything.
- **Remove:** sets `active = false` and `removed_at = now()`, and deletes their team rows and teamspace memberships, except where they are a teamspace's only owner (the work in progress already does this). Pages are never deleted or reassigned. Their My pages stay, reachable only by owners through search or a direct link (later).
- **Refusals** (`orgMemberError`, exists):
  - you can't deactivate or remove yourself; use Leave;
  - admins can't touch owners;
  - the last owner can't be demoted, deactivated or removed.

### 2.6 Destructive actions

Every one of these writes an `audit_log` row and then revalidates the layout.

| Action | Who | Dialog | On confirm |
|---|---|---|---|
| **Remove member** | O, A | "Remove {name} from {org}? They lose access straight away. Their pages stay, and you can invite them back later." [Cancel] [Remove] (danger) | As in 2.5 |
| **Demote yourself** (owner→admin, admin→member) | self | "You'll lose access to {what the role loses}. Only an owner can undo this." [Cancel] [Change my role] | Role saved |
| **Transfer ownership** | O | Opened from General ▸ Danger zone ▸ "Transfer ownership", or from ⋯ ▸ "Make owner" on a member. Body: a picker of active members and admins (no guests). A checkbox "Keep me as an owner" is **off** by default. Text: "{name} becomes an owner. You become an admin." [Cancel] [Transfer] | One transaction: target → owner; self → admin unless kept. With the box ticked it is simply "Make owner". |
| **Leave organisation** | everyone except the last owner | "Leave {org}? You lose access to its teamspaces and pages. Your private pages stay in the organisation. An admin can invite you back." [Cancel] [Leave] (danger). For the last owner the button is disabled, with the hint "Make someone else an owner first." | Sets `active = false` on your own row and drops your teamspace memberships, the same rule as Remove but without `removed_at`. Then: if you have another organisation, switch to the oldest and go to `/`; otherwise sign out to `/login` with "You've left {org}." |
| **Delete organisation** | O | **Step 1:** "Delete {org}?" It lists N teamspaces, N pages and N members, says "Everyone loses access. Export first if you need a copy.", and has an [Export all content] link (when built). **Step 2**, in the same dialog: an input labelled "Type **{org name}** to confirm". The match is exact after trimming and case-sensitive. [Delete organisation] (danger) stays disabled until it matches. If this is your only organisation, an extra line says "This is your only organisation, so you'll be signed out." | Sets `workspaces.deleted_at = now()`. `memberships()` hides deleted organisations from members at once. Owners still see it in the switcher, greyed with "Deletes on {date}". Opening it shows a single screen: "{org} will be deleted on {date}." [Cancel deletion]. That restores it, sets `deleted_at = null`, and is audited. After 7 days, `scripts/purge-workspaces.ts` (run by hand or by cron) deletes the rows. Until that script exists, nothing is ever hard-deleted. |
| **Archive teamspace** | teamspace owners, O, A | Existing flow | Existing |

---

## 3. Workspace switcher and account menu

### 3.1 Switcher (sidebar header, `WorkspaceMenu.tsx`)

- **Trigger:** the organisation's mark (logo, icon or initial, 20 px, radius xs) in place of the PBS `LogoMark`, then the name and a chevron. When the sidebar is collapsed to the rail, only the mark shows, with the name as a tooltip.
- **Menu**, 288 px wide, top to bottom:
  1. **Header card:** the mark (32 px), the name, and "N members" (owners and admins also see the role, "Owner · 12 members"). Two small buttons: **Settings** (`/settings/organisation/general`, or `/settings/account` for guests) and **Invite members** (opens the invite dialog; hidden if not allowed). This matches Notion's header.
  2. A separator, then the signed-in email (ink-3, xs).
  3. **Organisations:** each row shows the mark, the name and the member count. The current one has a check; the others show `⌘⇧1`…`⌘⇧9` (exists). An organisation pending deletion is greyed, with "Deletes {date}" under its name.
  4. A separator, then **Create organisation** (exists; the label changes from "workspace"; capped at 20, exists) and **Log out** (exists).
- **Behaviour:**
  - Switching sets `pbs_ws`, clears View as, and opens that organisation's Home (exists).
  - Radix gives arrow-key movement and type-ahead (typing letters jumps to a matching organisation).
  - Esc closes the menu and puts focus back on the trigger.
- **Shortcuts:**
  - Cmd/Ctrl+Shift+1–9 switches to the nth organisation (exists).
  - Cmd/Ctrl+, opens Settings (exists; it opens the last settings page used, kept in `sessionStorage`).
  - Notion's `[`/`]` for previous and next workspace is **not** copied, because Cmd+Shift+[ and ] switch browser tabs.
- **Create organisation** creates the new `users` row with `role: 'owner'`. **This is a bug in the work in progress:** `createWorkspace` in `auth-actions.ts` inserts without a role, so the creator becomes a member of their own organisation.
- **Not built, and why:**
  - "Add another account": one login is one email, by design.
  - "Join organisation": there is no open sign-up. Allowed email domains are a P2 item (§5).

### 3.2 Account menu (sidebar footer, `AccountMenu.tsx`)

It is built and stays. Four changes:
- "Profile" links to `/settings/account`, and "Notifications" to `/settings/notifications`.
- "Invite teammates" opens the invite dialog through an event, as Create workspace does today. It is hidden for people who may not invite.
- The "Switch workspace" submenu is renamed **Switch organisation**. It shows the organisation marks, and its create item is renamed to match.
- Guests don't see Templates or Invite.

---

## 4. Company details for an Indian company

These are company identifiers only. **Never** store a person's PAN, Aadhaar, bank details or salary in organisation settings. Those belong in restricted tables, under D8 in `docs/workspace-plan.md`.

The values are stored in `workspaces.settings.org`, extending `orgDetailsSchema`. The validators live in `src/lib/org.ts`, with one test file, `src/lib/org.test.ts`.

| Field | Key | Default | Validation (uppercase before checking) |
|---|---|---|---|
| Legal name | `legalName` | blank (placeholder: the organisation name) | 1–200 characters |
| Trade name | `tradeName` | blank | Up to 200 characters. The name on the GST certificate, if different. |
| Entity type | `entityType` | blank | One of: Private Limited, Public Limited, One Person Company, LLP, Partnership firm, Sole proprietorship, Other. "Polarein Enterprises" may be a firm or a proprietorship rather than a company, so this field decides which identifiers apply. |
| GSTIN | `taxId` (keep the key) | blank | `^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$`, plus the check character (mod-36 weighted sum over the first 14 characters). The first two digits must be a valid GST state code, and the "State" field must match it (warning, not block). Characters 3–12 must equal the company PAN when both are set (block: "GSTIN doesn't contain this PAN."). Shown with spaces stripped. |
| Company PAN | `pan` | blank | `^[A-Z]{5}[0-9]{4}[A-Z]$`. The 4th character gives the holder type. Warn when it doesn't fit the entity type (C for companies, F for LLPs and firms, P for proprietorships). |
| TAN | `tan` | blank | `^[A-Z]{4}[0-9]{5}[A-Z]$` |
| CIN | `cin` (keep the key) | blank | `^[LU][0-9]{5}[A-Z]{2}[0-9]{4}(PLC\|PTC\|OPC\|FLC\|FTC\|GOI\|SGC\|NPL\|ULL\|ULT\|GAP\|GAT)[0-9]{6}$`. Shown only for the company entity types. |
| LLPIN | `llpin` | blank | `^[A-Z]{3}-[0-9]{4}$`. Shown only for LLP. |
| Udyam (MSME) number | `udyam` | blank | `^UDYAM-[A-Z]{2}-[0-9]{2}-[0-9]{7}$` |
| Date of incorporation | `incorporatedOn` | blank | An ISO date, not in the future. Replaces `foundedYear`; keep reading the old key. |
| Registered address | `address.line1`, `line2`, `city`, `state`, `postalCode`, `country` | country "India" | State is a select of the 36 states and union territories, each with its GST code (e.g. 29 Karnataka, 27 Maharashtra, 07 Delhi). PIN code `^[1-9][0-9]{5}$` when the country is India; otherwise the current loose rule. |
| Financial year | `fyStartMonth` | **4 (April)**, so the year runs April–March | Labelled as "FY 2026–27" wherever an FY is shown |
| Currency | `tables.currency` | **INR** | exists |
| Time zone | `workspace.timezone` | **Asia/Kolkata** | exists |
| Number format | `tables.numberFormat` (new, in Defaults) | **Indian (12,34,567.89)** | Indian or International (1,234,567.89). Applies to `Intl.NumberFormat("en-IN")` or `"en-US"` in table formatting. |
| Date format | existing format setting | DD/MM/YYYY | – |

- **Visibility.** Members see the identifiers read-only. GSTIN, PAN and CIN appear on invoices anyway, so they aren't secret.
- **Who can edit:** owners and admins.
- **Audit.** Each save writes `action: "org.company"` with the changed keys only, not their values.

---

## 5. Gap list (what's missing, in build order)

"WIP" means the uncommitted Organisation work seen on 15 Dec: role column, teams, General, Billing, Members, Teamspaces list. Each line is meant to be one commit.

| # | Item | Today | Pri |
|---|---|---|---|
| 1 | `createWorkspace` inserts the creator with `role: 'owner'`. Back-fill: in every workspace with no owner, the oldest active user becomes owner. Today the SQL only sets `PBS_DEV_USER_EMAIL`. | bug in WIP | P0 |
| 2 | `saveWorkspaceSettings` and the email settings check `canManageOrg`; `canManageEmail` ("owns any teamspace") is dropped | anyone can save | P0 |
| 3 | Settings shell: `/settings/[[...section]]` with the left nav (Account / Organisation / Developer), the mobile push, Esc to go back, and old `#profile`/`#notifications` links redirected | one long page | P0 |
| 4 | Split the existing sections into My account, Preferences ("For me" editor), Notifications, Organisation ▸ Defaults and Organisation ▸ Email | mixed on one page | P0 |
| 5 | Company details page, plus moving legal and address fields off General | WIP has them on General | P1 |
| 6 | Indian validators: GSTIN (with check character), PAN, TAN, CIN, LLPIN, Udyam, PIN, the state list with GST codes, GSTIN↔PAN and state cross-checks, plus `org.test.ts` | WIP regex is loose | P1 |
| 7 | Entity type field; CIN/LLPIN shown or hidden by it | missing | P1 |
| 8 | Leave organisation (danger zone, last-owner block, switch or sign out) | missing | P1 |
| 9 | Transfer ownership dialog and Make owner (one transaction, demote unless kept) | WIP has role changes only | P1 |
| 10 | Delete organisation: `workspaces.deleted_at`, type-the-name dialog, `memberships()` filter, owner-only cancel screen | missing | P1 |
| 11 | Organisation mark (logo, icon or initial) in the switcher trigger, the menu rows and the rail | PBS logo everywhere | P1 |
| 12 | Switcher header card with Settings and Invite members buttons; "workspace" → "organisation" in the switcher and account menu labels | partial | P1 |
| 13 | Guest enforcement in `access.ts` and the sidebar: guests don't see open teamspaces they're not in, People, other members' emails, or Organisation settings | WIP: "limits nothing yet" | P1 |
| 14 | Guests tab on People | missing | P1 |
| 15 | Default teamspaces: `teamspaces.is_default`, the toggle with its confirm, auto-join on invite and reactivate | missing | P1 |
| 16 | Security page and `org.security` storage, with "Who can invite" enforced in the invite action | missing | P1 |
| 17 | Security: "Who can create teamspaces", enforced in `createTeamspace` | anyone can create | P1 |
| 18 | Security: "Allow public share links" and "Allow public forms", enforced at resolve time | missing | P2 |
| 19 | Security: "Allow page export", enforced in the export routes | missing | P2 |
| 20 | Security: "Allow guests" | missing | P2 |
| 21 | Teamspace owner rights in `updateTeamspace` and member actions; the `ponytail:` notes in `actions.ts` say "any member can edit" | missing | P1 |
| 22 | Add a whole team to a teamspace (team picker in the teamspace's Add people) | missing | P2 |
| 23 | Log out of all devices (My account) | missing | P2 |
| 24 | Profile photo upload (`users.settings.avatarUrl`), shown in the footer, People and mentions | initials only | P2 |
| 25 | Audit log page | table exists, no UI | P2 |
| 26 | Indian number format setting (`tables.numberFormat`, default en-IN) | missing | P2 |
| 27 | Export all content (a zip of each page's HTML/Markdown plus CSVs of the tables), owners and admins | single-page export only | P2 |
| 28 | Purge script for organisations deleted more than 7 days ago | missing | P2 |
| 29 | Settings search box in the nav | the editor has its own search | P2 |
| 30 | Invite link (a secret token, with reset) and allowed email domains (Google sign-in auto-joins as member) | missing | P2 |
| 31 | Personal language and start-of-week in Preferences | missing | P2 |

**Not planned:** plans, seats and payments (self-hosted); SAML and SCIM (they wait on sign-in, D9); Notion's restricted and temporary members (owner, admin, member and guest are enough for a small company).
