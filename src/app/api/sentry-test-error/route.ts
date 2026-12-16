// TEMPORARY: verifies Sentry end to end. Remove once the first event has been seen in the Sentry project.
export function GET() {
  throw new Error(`Sentry test error ${new Date().toISOString()}`);
}
