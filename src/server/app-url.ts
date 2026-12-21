import "server-only";
import { headers } from "next/headers";
import { resolveAppOrigin } from "@/lib/app-url";

/** The origin for links in emails (sign-in, share, send): APP_URL, else in development only a local request host. Null: APP_URL must be set. */
export const appOrigin = async () => resolveAppOrigin((await headers()).get("host"));
