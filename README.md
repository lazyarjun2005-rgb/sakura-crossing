# Sakura Crossing

> Explore a beautiful Japanese town, experience its surroundings, and discover a world inspired by the atmosphere of Japanese anime.

Sakura Crossing is a browser-based 3D Japanese town exploration game built with Three.js and JavaScript. It combines anime-inspired cel shading with detailed streets, cherry blossoms, railway scenery, interactive objects, E-bike exploration, flying, Planet View, and changing environmental conditions.

<p align="center">
  <img src="docs/hero-1-crossing.jpg" alt="Sakura Crossing level crossing" width="820">
</p>

<p align="center">
  <strong>Three.js · JavaScript · WebGL · Vite</strong>
</p>

## 🎬 Gameplay Demo

Experience Sakura Crossing in this full gameplay showcase.

The video showcases the Japanese town, character exploration, cherry blossom scenery, railway crossings, E-bike, flying, Planet View, and environmental features. A downloadable copy is preserved at [`docs/media/sakura-crossing-demo.mp4`](docs/media/sakura-crossing-demo.mp4).

The original recording is 1600×900 and approximately 3 minutes 38 seconds. The repository copy is a lightweight 854×480 H.264/AAC version prepared for public sharing. The original recording remains outside the repository at `~/Videos/sakura-crossing.mp4`.

## Screenshots

<p align="center">
  <img src="docs/hero-1-crossing.jpg" alt="Level crossing" width="48%">
  <img src="docs/hero-2-shotengai.jpg" alt="Japanese shopping street" width="48%">
</p>
<p align="center">
  <img src="docs/hero-3-onsen.jpg" alt="Onsen street" width="48%">
  <img src="docs/hero-4-shrine.jpg" alt="Sakura shrine" width="48%">
</p>

<p align="center">
  <img src="docs/world-map.png" alt="World map and districts" width="820">
</p>

## Features

### Environment

- A walkable Japanese suburban town with anime-inspired cel shading.
- Cherry blossom trees, traditional architecture, shops, shopping streets, and residential districts.
- Schools, libraries, shrines, an onsen street, public buildings, and local landmarks.
- A railway, level crossing, railway tunnels, hills, a lake, and surrounding paths.

### Character and exploration

- Playable character with walking and running.
- Mouse camera control.
- First-person and third-person camera modes.
- Interactive world objects and contextual interaction prompts.

### E-Bike

- Summon and park the E-bike with `V`.
- Mount and dismount with `E`.
- Ride through the town and surrounding exploration areas.

### Flying

- Toggle flying mode, ascend, descend, and land again.
- Flying movement follows the existing camera and movement controls.

### Planet View

- Leave the street view and explore a spherical view of the world.
- Orbit around the planet-scale setting with `P`.

### Environment controls

- Day and Night switching.
- Graphics quality presets.
- Background music.
- Coordinate and performance information.

### Interactive Help

- In-game Help guide opened with `H`.
- Responsive control HUD with keyboard badges.
- Help overlay with dedicated movement, world, environment, flying, and general-control sections.

## Keyboard Controls

| Key / Input | Action |
|---|---|
| `W A S D` | Move / Walk |
| `SHIFT` | Run |
| `MOUSE` | Look around / Rotate camera |
| `B` | Switch First-Person / Third-Person camera |
| `E` | Interact with nearby objects |
| `V` | E-bike |
| `P` | Enter / Exit Planet View |
| `M` | Toggle background music |
| `C` | Show coordinates / Performance information |
| `R` | Reset / Return to opening view |
| `F` | Change graphics quality |
| `N` | Switch between Day and Night |
| `L` | Toggle Flying / Land |
| `SPACE` | Fly upward |
| `Q` | Fly downward |
| `H` | Open / Close Help |
| `ESC` | Release mouse pointer / Exit pointer lock |

#### Flying Instructions

1. Press `L` to start flying.
2. Press `SPACE` to ascend.
3. Press `Q` to descend.
4. Press `L` again to land.

#### Camera Instructions

Press `B` to switch between first-person and third-person camera modes.

#### Help Instructions

Press `H` to open the Help guide. Press `H` again to close it. `ESC` can also close the guide while leaving the pointer unlocked.

## Technology Stack

- **JavaScript** — game and interaction logic.
- **Three.js** — 3D scene, cameras, materials, animation, and WebGL rendering.
- **WebGL** — browser rendering backend used by Three.js.
- **Vite** — local development server and production bundler.
- **HTML5 and CSS3** — page shell, HUD, Help overlay, responsive layout, and visual presentation.
- **Canvas2D** — procedural signs, labels, and other generated visual details.

## Installation and Local Development

Requirements: Node.js 18 or newer and a modern browser with WebGL support.

```bash
git clone https://github.com/lazyarjun2005-rgb/sakura-crossing.git
cd sakura-crossing
npm install
npm run dev
```

The Vite configuration uses `http://127.0.0.1:5178` for the development server. Open that address in a browser after Vite starts. The game must be served over HTTP; opening `index.html` directly with `file://` is not supported.

## Production Build

```bash
npm run build
```

Vite writes the reproducible production output to `dist/`, which is ignored by Git. A local production preview is also available through the existing script:

```bash
npm run preview
```

## Project Structure

```text
.
├── docs/                 # README screenshots and demo media
├── public/               # Runtime audio, character animations, and model assets
│   ├── animations/
│   ├── audio/
│   └── models/
├── src/
│   ├── core/             # Rendering, materials, input, HUD, audio, and systems
│   └── world/            # Town districts, terrain, railway, lake, and world objects
├── index.html            # Application shell and UI styles
├── package.json          # Scripts and dependencies
├── package-lock.json     # Locked dependency versions
├── vite.config.js        # Vite server and build configuration
└── LICENSE               # MIT license for this project
```

## Performance

The project uses several optimizations appropriate for a large browser scene:

- Instanced rendering for repeated vegetation and props.
- Baked and merged static geometry where appropriate.
- Frustum culling for baked scene meshes.
- Spatial visibility limits for distant props and outlines.
- Cached and selectively updated shadow maps.
- Quality presets that adjust render scale, shadow-map settings, post-processing, and visibility ranges.

Performance depends on the browser, GPU, display resolution, and selected quality preset. No universal frame-rate guarantee is made.

## Browser Compatibility

Sakura Crossing requires a modern browser with WebGL support and pointer-lock support for the desktop control scheme. Desktop Chromium-based browsers are recommended, along with other current WebGL-compatible browsers. Mobile and touch layouts exist, but device performance and browser input behavior may vary.

## Copyright and License

Copyright (c) 2026 Arjun Shiva.

Sakura Crossing is released under the MIT License. See the [`LICENSE`](LICENSE) file for the complete license terms. The MIT License permits use, modification, and distribution subject to its conditions, including retention of the applicable copyright and license notice.

The existing LICENSE file contains an earlier copyright notice for Kenton Wang, which has been preserved. This README attribution does not replace that notice or claim ownership of third-party material.

## Credits and Licenses

This repository includes the project [`LICENSE`](LICENSE), which is an MIT license. The bundled character animation directory also includes its own attribution and license information at [`public/animations/character/LICENSE-CC0.txt`](public/animations/character/LICENSE-CC0.txt).

Bundled audio, models, animation files, and other third-party material may have separate licenses or attribution requirements. Check the original files and their accompanying notices before redistributing or replacing them. Do not assume that every bundled asset is covered by the project MIT license.

## Author

Arjun Shiva

GitHub: [lazyarjun2005-rgb](https://github.com/lazyarjun2005-rgb)

## Future Hosting

The project is built with Vite and can be deployed to compatible static hosting after running `npm run build`. The current Vite configuration uses relative asset paths, which is suitable for static hosting, but any future GitHub Pages deployment should still be tested under its repository subpath before publishing.
