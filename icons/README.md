# Icons

The app icon in the repo root (`icon.svg`, `icon-180.png`, `icon-192.png`, `icon-512.png`, `icon-maskable-512.png`) is a copy of **`dark/`**: a vivid blue cart with a soft glow on a near-black tile (`#1f1f1f` to `#0f0f0f`), made to blend in with the iOS dark Home Screen.

- `dark/`: current icon. `icon-maskable.svg` shrinks the cart into the Android safe zone.
- `dark-flat/`: the same tile with a plainer cart (no glow).
- `light/`: the first icon, the blue cart on a white tile.

To switch to another icon:

1. Copy its files (`icon.svg` and the PNGs) from its folder to the root. `light/` has no 192 or maskable PNG: keep the root's or drop them from `manifest.webmanifest`.
2. Bump the `?v=` query on the icon links in `index.html` and `manifest.webmanifest`, and `VERSION` in `sw.js`.
3. On iPhone, remove the app from the Home Screen and add it again from Safari.

PNGs are rendered from the SVGs with Playwright (a screenshot of the SVG at each size).
