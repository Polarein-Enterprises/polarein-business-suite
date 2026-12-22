/** Repo-relative paths, no extension, that belong to 7.8 (the plan's section 6 file lists). */
export const GENERAL: RegExp[] = [
  /^src\/lib\/(setup|invitations)\//,
  /^src\/lib\/general-settings$/, // lib/format and src/i18n are for every screen (phase 19)
  /^src\/server\/general\//,
  /^src\/server\/(setup-actions|invitation-actions|welcome-actions|teamspace-admin-actions|export-actions|general-settings-actions|public-branding|about)$/,
  /^server\/(heartbeat|invitation-expiry|export-jobs|trash-retention)$/,
  /^src\/components\/(setup|welcome)\//,
  /^src\/components\/settings\/(invitations|data|about)\//,
  /^src\/components\/settings\/(org\/TeamspaceAdmin[^/]*|GeneralDefaults|RegionSettings)$/,
  /^src\/app\/(setup|invite|welcome|api\/health|api\/organisation\/exports)(\/|$)/,
  /^src\/app\/\(app\)\/settings\/organisation\/(invitations|data|about)\//,
  /^scripts\/(migrate|migrate-lib|setup-token|emergency-admin|import-workspace|i18n-check|i18n-add|i18n-inventory)$/,
];
export const isGeneral = (relNoExt: string) => GENERAL.some((r) => r.test(relNoExt));

