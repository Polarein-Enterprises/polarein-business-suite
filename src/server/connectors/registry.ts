/*
 * 7.9 AU-5 the connectors there are. Pure apart from process.env: server only by use (the screens get a plain copy from an action).
 * Outside services' own app keys live in .env (docs/spec/7.9-with-decisions.md); a firm's Exotel, Knowlarity and WhatsApp accounts
 * are entered by its admin and sealed. No "server-only" import: the collab process loads this.
 */
export const CONNECTOR_KEYS = ["slack", "tally", "github", "exotel", "knowlarity", "whatsapp"] as const;
export type ConnectorKey = (typeof CONNECTOR_KEYS)[number];

export type ConnectorInfo = {
  key: ConnectorKey;
  /** A product name: the same in every language. */
  name: string;
  /** Message key under "connectors" (messages/en/connectors.json) for the one-line purpose. */
  purposeKey: `purpose.${ConnectorKey}`;
  /** False: this server lacks the app keys, so it can't be connected. */
  configured(): boolean;
  /** What connections.reach lists. */
  reachKind: "channels" | "tables";
  /** Revokes the token at the service. Absent: the service has nothing to revoke. */
  revoke?(connectionId: string): Promise<void>;
};

const has = (...names: string[]) => () => names.every((n) => Boolean(process.env[n]));
/** The server .env names a connector needs; the settings page tells the owner which are missing (never their values). */
export const ENV_KEYS: Partial<Record<ConnectorKey, string[]>> = {
  slack: ["SLACK_CLIENT_ID", "SLACK_CLIENT_SECRET"],
  github: ["GITHUB_APP_ID", "GITHUB_APP_SLUG", "GITHUB_APP_PRIVATE_KEY", "GITHUB_APP_CLIENT_ID", "GITHUB_APP_CLIENT_SECRET", "GITHUB_APP_WEBHOOK_SECRET"],
};
const entry = <K extends ConnectorKey>(key: K, name: string, reachKind: ConnectorInfo["reachKind"], more: Partial<Pick<ConnectorInfo, "configured" | "revoke">> = {}): ConnectorInfo => ({
  key,
  name,
  purposeKey: `purpose.${key}`,
  configured: () => true,
  reachKind,
  ...more,
});

export const CONNECTORS: Record<ConnectorKey, ConnectorInfo> = {
  slack: entry("slack", "Slack", "channels", { configured: has(...ENV_KEYS.slack!), revoke: async (id) => (await import("./slack")).revokeSlack(id) }),
  tally: entry("tally", "TallyPrime", "tables"),
  github: entry("github", "GitHub", "tables", {
    configured: has(...ENV_KEYS.github!),
    revoke: async (id) => (await import("./github-app")).revokeGithub(id),
  }),
  exotel: entry("exotel", "Exotel", "tables"),
  knowlarity: entry("knowlarity", "Knowlarity", "tables"),
  whatsapp: entry("whatsapp", "WhatsApp Business", "tables"),
};
