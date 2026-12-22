# Access and clients (7.6): owner steps

## 1. Apply the migrations to the live database

Not done yet. Do this only after Aman says yes.

1. Take a backup of the live database first.
2. Apply the two migrations, in this order:
   ```bash
   docker exec -i pbs-db-1 psql -U pbs -d pbs < docs/migrations/7.6-access.sql
   docker exec -i pbs-db-1 psql -U pbs -d pbs < docs/migrations/7.6-notifications-teamspace.sql
   ```
3. Rebuild the image from committed code and restart `web` and `collab`. The collab restart loads the recheck and sweep loops. See `docs/HANDOFF.md` §8.

## 2. Settings

- **Settings ▸ Security:** who can invite, who can create teamspaces, whether guests are allowed, public links, public forms, export, the client maximum, and whether members can share with clients.
- **People ▸ Guests and companies:** add a client (name, email, company, optional pages and level), and manage client companies.
- **Settings ▸ Organisation ▸ Roles:** the read-only matrix of what each role may do, and custom roles that add the six listed powers to Members.
- **Settings ▸ Organisation ▸ Audit log:** owners and admins see every access change. Filter it, or export a CSV (the export is itself logged).

Removing a person takes effect on their next request and closes their open connections within a minute. Their Google connection is disconnected.
