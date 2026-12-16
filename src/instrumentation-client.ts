import * as Sentry from "@sentry/nextjs";
import { sentryOptions } from "@/lib/sentry-options";
import { installUuidPolyfill } from "@/lib/uuid";

installUuidPolyfill();

// Browser errors, route transitions and traces. Session Replay and the feedback widget stay off (client and salary data).
const dsn = process.env.NEXT_PUBLIC_SENTRY_DSN;
if (dsn) Sentry.init({ ...sentryOptions("web", dsn), integrations: [] });

export const onRouterTransitionStart = Sentry.captureRouterTransitionStart;
