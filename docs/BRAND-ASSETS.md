# Brand assets

Every third-party service PBS shows is drawn by `ServiceLogo` (`src/components/ui/ServiceLogo.tsx`) from the inline SVGs in `src/components/ui/serviceLogos.ts`. Rules for all of them: use the mark as published (no stretching, recolouring or cropping beyond the tight viewBox), keep clear space around it (the buttons around each logo give at least 6 px), never place one so it suggests the vendor endorses PBS, and always give it an accessible name (the service name) unless the name is written beside it. Sizes: 16, 20 and 24 px high (the word-shaped Zoom mark is drawn at 60 % of that height so they don't outweigh the symbols). Marks that are black or near-black in the vendor's palette (Webex, Sentry, Anthropic, OpenAI, Zoom) take the text colour, so they are black on light and white on dark, which each vendor's guidelines allow. Coloured marks keep their official colours on both themes.

Trademarks belong to their owners. The licence below is the licence of the *file* where one exists; it does not grant trademark rights.

| Logo id | Shown for | Source | Licence / brand guideline |
|---|---|---|---|
| google_meet | Google Meet | SVG Logos `google-meet` (https://github.com/gilbarbara/logos) | CC0-1.0 files; Google brand: https://about.google/brand-resource-center/ |
| google | Google (OAuth, connection) | SVG Logos `google-icon` | CC0-1.0; https://developers.google.com/identity/branding-guidelines |
| google_calendar | Google Calendar | SVG Logos `google-calendar` | CC0-1.0; https://about.google/brand-resource-center/ |
| gmail | Gmail (Connected apps) | SVG Logos `gmail-icon` | CC0-1.0; https://about.google/brand-resource-center/ |
| google_drive | Google Drive | SVG Logos `google-drive` | CC0-1.0; https://about.google/brand-resource-center/ |
| teams | Microsoft Teams | SVG Logos `microsoft-teams` (Simple Icons dropped Microsoft marks) | CC0-1.0; https://www.microsoft.com/legal/intellectualproperty/trademarks |
| microsoft | Microsoft (Entra, Outlook, connection) | Drawn from the published four-square geometry and official colours F25022 / 7FBA00 / 00A4EF / FFB900 | https://www.microsoft.com/legal/intellectualproperty/trademarks (do not alter proportions or colours) |
| zoom | Zoom | Simple Icons `zoom` (v16.41.0), brand colour 0B5CFF | CC0-1.0; https://brand.zoom.us/usage-legal/ |
| webex | Webex | Simple Icons `webex` | CC0-1.0; https://resources.webex.com/webex/brand-exchange-collection and https://www.cisco.com/c/en/us/about/legal/trademarks.html |
| jitsi | Jitsi | Simple Icons `jitsi`, colour 97979A | CC0-1.0; https://jitsi.org/ (Apache-2.0 project, logo is a trademark of 8x8) |
| sentry | Sentry | Simple Icons `sentry` | CC0-1.0; https://sentry.io/branding/ |
| anthropic | Anthropic (AI notes key) | Simple Icons `anthropic` | CC0-1.0; https://www.anthropic.com/brand |
| claude | Claude | SVG Logos `claude-icon`, colour D97757 | CC0-1.0; https://www.anthropic.com/brand |
| openai | Local Whisper (OpenAI model) | SVG Logos `openai-icon` | CC0-1.0; https://openai.com/brand/ (shown only to name the Whisper model, not as a partnership) |
| slack | Slack (alerts, connector) | Slack's published four-colour mark (E01E5A / 36C5F0 / 2EB67D / ECB22E), viewBox 0 0 122.8 122.8; Simple Icons dropped it | https://slack.com/media-kit (do not alter proportions or colours) |
| github | GitHub (connector) | Simple Icons `github`, text colour | CC0-1.0; https://github.com/logos |
| whatsapp | WhatsApp (connector) | Simple Icons `whatsapp`, colour 25D366 | CC0-1.0; https://about.meta.com/brand/resources/whatsapp/whatsapp-brand/ |
| link | Other link | `IconLink` from the app icon set | Own |
| phone | Dial-in | Own 20 px handset on the app icon grid | Own |

TallyPrime, Exotel and Knowlarity have no freely licensed mark there, so their names are written. Notion is not shown anywhere in PBS.

Simple Icons: https://github.com/simple-icons/simple-icons (CC0-1.0, package `simple-icons`). SVG Logos: https://github.com/gilbarbara/logos (CC0-1.0 files). To refresh, replace the entry in `serviceLogos.ts` with the new SVG body and viewBox.
