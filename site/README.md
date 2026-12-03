# Absolute Desk product site

Static product website: one HTML page, one stylesheet and images. No build step, no JavaScript, no external fonts, scripts or trackers.

| Path | Contents |
|---|---|
| `index.html` | Page content |
| `styles.css` | Styles; light and dark follow the visitor's system setting |
| `assets/` | Logos, favicons, touch icon, social preview card |
| `assets/screens/` | Product screenshots (WebP, 1600 px wide; phone 585 px) |

## Preview

Open `index.html` in a browser, or serve the folder:

```sh
cd site && python3 -m http.server 8080
```

## Publish

Copy the contents of `site/` to any static web host. Recommended response headers:

```
Content-Security-Policy: default-src 'none'; style-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'
Strict-Transport-Security: max-age=31536000; includeSubDomains
X-Content-Type-Options: nosniff
Referrer-Policy: strict-origin-when-cross-origin
```

Social previews need an absolute image URL: when the host name is final, change the `og:image` value in `index.html` to `https://<host>/assets/social-card.png`.

Serve the site from its own host name, separate from the application, so the two never share cookies or security policies.

## Updating screenshots

Screenshots come from a local evaluation stack with demo data (`compose.local.yaml` and `tests/support/seed-demo.mjs`, see `docs/testing.md`), captured at 1280 x 800 with 2x pixel density and converted to WebP. Keep file names and dimensions so the page layout does not shift.

## Checks

`tests/unit/site.test.ts` verifies that every local link and image exists, every image has alternative text, the page has one `h1`, nothing is loaded from other hosts and all files are plain ASCII.
