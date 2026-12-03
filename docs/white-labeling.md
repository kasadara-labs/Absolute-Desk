# White-labeling guide

The same image serves any organizational brand. Branding is data in PostgreSQL plus images on the data volume; changing it never requires a rebuild, redeploy or restart. One brand is active per installation (this is not multi-tenancy).

## What can be branded

| Area | Settings (Administration, Branding and appearance) |
|---|---|
| Identity | Application name, short name, organization name, tagline, description, copyright, footer text |
| Assets | Primary logo, dark-theme logo, compact logo, favicon, sign-in illustration, email logo, touch icon (PNG, JPEG, WebP or ICO up to 1 MiB; SVG is rejected) |
| Theme | Nine seed colors (primary, secondary, accent, background, surface, success, warning, error, info), corner radius, density, typeface, default light, dark or system mode |
| Shell | Sign-in welcome and help text, footer visibility, "Powered by" line, support link and email |
| Email | Sender display name, header, signature, footer (the sender address is deployment SMTP configuration) |
| Documents | Printed ticket and report header and footer |
| Metadata | Browser title and page description |

Seed colors are expanded by the Absolute UI Theme Designer engine into full light, dark and high-contrast themes. The server runs the same engine's WCAG 2.2 AA compliance assessment and rejects combinations that fail. Users may still choose light, dark or system mode in their profile.

### Product logo

The Absolute Desk logo set ships with the application under `/brand/` (light and dark horizontal logos, compact mark, light and dark favicons, touch icon). It is shown only while the published branding keeps the application name "Absolute Desk" and has no uploaded assets. Uploading any asset, or changing the application name, replaces the whole product set, so the product logo never appears beside an organization's own logo or name. With a dark-theme logo, the header and sign-in page switch logos with the active theme.

Not brandable through the UI (deployment settings): public hostname and URL, TLS, Entra redirect URIs, ticket number prefix, SMTP sender address. The Microsoft sign-in page is branded in Entra ID (Company branding).

## Lifecycle

1. Edit: changes are saved as a private draft. The preview shows desktop light, desktop dark and mobile, rendered with the draft's generated theme.
2. Publish: the draft becomes the published version for everyone. Open browser sessions pick it up within five minutes or when the tab becomes visible again.
3. Roll back: republishes the previous published version.
4. Reset: publishes the neutral defaults (the current version stays in history).
5. Export: downloads a JSON package with the published configuration and embedded images.
6. Import: validates the package (configuration and every image as an untrusted upload) and loads it into the draft atomically. Publish to apply.

Every publish, rollback, reset, import, export, draft save and image upload is recorded in the audit log.

## Precedence and persistence

1. A published version in the database always wins. Restarts and upgrades never overwrite it.
2. At first start of an empty database: the file named by `ABSOLUTE_DESK_BRANDING_FILE` (JSON, same schema as an export's `config`, without assets) if set.
3. Otherwise neutral defaults (Absolute Desk product identity, no organization name).

Branding rows and images are included in database and file backups.

## Rebranding a fresh installation

1. Copy a sample from `dist/branding/` (for example `kasadara.json`), edit names and colors.
2. Set `ABSOLUTE_DESK_BRANDING_FILE=/config/branding/<file>.json` in `dist/.env` before the first start.
3. Start the stack. Upload logos in the administration UI and publish.

## Security

- Branding strings are plain text; angle brackets and control characters are rejected. They are rendered with `textContent` and escaped in emails.
- Colors must be `#RRGGBB`; links must be `https://`; asset references must be IDs of uploaded images.
- Images are content-checked (magic bytes), stored under generated names, and served with `nosniff` and a sandbox CSP.
- Only administrators can change branding. The public branding endpoint returns only non-sensitive fields needed before sign-in.

## Verification evidence

Two stacks from one image (`absolute-desk:0.1.0`) with different brand files were started side by side; screenshots are in `docs/evidence/brand-a-signin.png` and `docs/evidence/brand-b-signin.png`. Automated tests cover publish, rollback, reset, export, import, malicious SVG and spoofed images, unauthorized changes, draft privacy and persistence across restart (see RELEASE_READINESS.md).
