# Icons

The app icon in the repo root (`icon.svg`, `icon-180.png`, `icon-192.png`, `icon-512.png`, `icon-maskable-512.png`) is a copy of **`dark/`**: the blue cart on a near-black tile (`#1f1f1f` to `#0f0f0f`), made to blend in with the iOS dark Home Screen.

- `dark/`: current icon. `icon-maskable.svg` shrinks the cart into the Android safe zone.
- `light/`: previous icon, the blue cart on a white tile.

To switch back to the light icon:

1. Copy `light/icon.svg`, `light/icon-180.png` and `light/icon-512.png` to the root.
2. Bump the `?v=` query on the icon links in `index.html` and `manifest.webmanifest`, and `VERSION` in `sw.js`.
3. On iPhone, remove the app from the Home Screen and add it again from Safari.

PNGs are rendered from the SVGs with Playwright (a screenshot of the SVG at each size).
