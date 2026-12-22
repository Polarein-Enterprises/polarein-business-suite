/* 7.8 GP-1: what the limited role may do with the installation-wide tables (manifest scope "global"). Every other one is closed to it. */
export const GLOBAL_GRANTS: Record<string, string> = {
  form_rate_limits: "select, insert, update, delete", // public forms and sign-in throttles count requests
  meeting_jobs: "select, insert", // requests queue jobs; the worker (owner) runs them
  mcp_oauth_clients: "select, insert, update", // app registration and the connections list
  service_heartbeats: "select", // the server checks
};
