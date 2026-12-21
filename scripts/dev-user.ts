/* The person the dev scripts act as: --email=<address> or PBS_DEV_USER_EMAIL. No built-in default (it used to be a personal address). */
export function devUserEmail(): string {
  const flag = process.argv.find((a) => a.startsWith("--email="))?.slice("--email=".length);
  const email = (flag || process.env.PBS_DEV_USER_EMAIL || "").trim().toLowerCase();
  if (!email) {
    console.error("Set PBS_DEV_USER_EMAIL=you@example.com in .env (or pass --email=you@example.com): the person this script acts as.");
    process.exit(1);
  }
  return email;
}
