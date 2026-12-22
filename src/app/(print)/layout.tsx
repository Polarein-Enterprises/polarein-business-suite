/* 7.8 GP-14: print, present and export pages sit outside the app shell but use the app's components, so they need its text and formats. */
import { AppProviders } from "@/i18n/AppProviders";

export default function PrintLayout({ children }: { children: React.ReactNode }) {
  return <AppProviders>{children}</AppProviders>;
}
