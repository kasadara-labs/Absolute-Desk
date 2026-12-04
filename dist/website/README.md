# Absolute Desk marketing website

A static, single-page marketing site for Absolute Desk. It is plain HTML and CSS with a small inline script. It has no build step and no runtime dependencies, and it makes no third-party requests: fonts and images are bundled.

## Contents

| Path | Purpose |
|---|---|
| `index.html` | The complete page (markup, styles, script) |
| `assets/logo-horizontal.png` | Horizontal logo for light backgrounds, from the Absolute Desk logo pack |
| `assets/logo-mark.png` | AD icon mark, from the logo pack |
| `assets/favicon.ico` | Light favicon, from the logo pack |
| `assets/fonts/*.woff2` | Noto Sans (Latin, weights 400/500/600/700), from @fontsource/noto-sans 5.3.0 |
| `assets/fonts/OFL.txt` | SIL Open Font License 1.1 for Noto Sans |

The GitHub mark is the official `mark-github` icon from @primer/octicons 19.43.0 (MIT), inlined as an SVG symbol in `index.html`. Use it only to link to GitHub, as GitHub's logo guidelines require.

## Preview locally

Serve the folder over HTTP. If you open `index.html` straight from disk, browsers block the bundled fonts and the page falls back to system fonts.

```bash
cd dist/website
python3 -m http.server 8080
# open http://localhost:8080
```

## Host with NGINX (Docker)

```bash
docker run -d --name absolute-desk-site -p 8080:80 \
  -v "$PWD/dist/website:/usr/share/nginx/html:ro" nginx:stable-alpine
```

Put TLS termination in front of it, as you do for the application proxy. Any static host works: no server-side code is needed.

## Notes

- Light theme, using the brand palette: Absolute Blue `#1E40AF`, Resolution Teal `#0D9488`, Canvas `#F8FAFC`.
- All animation is CSS. The script only adds scroll-reveal classes, the sticky-header state, the mobile menu and positions the hub animation.
- Visitors with `prefers-reduced-motion` turned on see the page without animation.
- Content comes from `AbsoluteDesk.md` and the 0.1.0 deployment kit. SLA and priority values are the documented, configurable defaults.
- The sample ticket in the hero is for illustration only.
