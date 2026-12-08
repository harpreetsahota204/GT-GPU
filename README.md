# Grand Theft GPU: San Silicon

[![CI](https://github.com/harpreetsahota204/GT-GPU/actions/workflows/ci.yml/badge.svg)](https://github.com/harpreetsahota204/GT-GPU/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/code-MIT-blue.svg)](LICENSE)

A third-person open-world heist game set in a cel-shaded slice of San Francisco, built with
Three.js and Rapier. You are a founder with an idea and no compute. Steal a GPU, keep the
security cruisers off you, and make it to demo day.

![Grand Theft GPU gameplay](docs/media/screenshot.jpg)

**Status:** playable vertical slice, community-ready. The world, driving, crowd, missions,
heat, micromobility, audio and day/night cycle work end to end. The codebase is being
hardened for outside contributors; see the [roadmap](docs/ROADMAP.md), the
[refactor plan](docs/REFACTOR_PLAN.md) and the [open work](docs/GOOD_FIRST_ISSUES.md).

What is in the slice:

- A walkable San Silicon street grid with sidewalks, kerbs, storefronts, parks and landmarks.
- A drivable founder car with suspension, drift, boost and chase cameras.
- Parked bikes and scooters you can ride and dock, with kerb handling.
- A streaming crowd with Rocketbox bodies, a shared texture atlas and a navmesh.
- Traffic, a cable car and a police heat system with cruisers and drones.
- A mission ladder from garage to IPO, including a courier takedown and a timed demo-day run.
- Toon shading, contact shadows, golden hour and night, radio and positional audio.

## Play locally

Requirements: **Node.js 22.12+** and ~1 GB of free disk for assets.

```bash
git clone https://github.com/harpreetsahota204/GT-GPU.git
cd GT-GPU
npm ci
npm run assets:fetch   # downloads the pinned 732 MB asset set once
npm run dev            # http://localhost:5173
```

The assets are not stored in git. `assets:fetch` downloads the exact revision recorded in
`tools/catalog.json` from Hugging Face; `npm run assets:check` reports whether they are present.

## Build with Nexus (Fireworks)

This repository is agent-ready. [Nexus](https://docs.fireworks.ai/nexus) is the Fireworks CLI
that routes Claude Code (and other coding harnesses) through Fireworks models, so you can work
on the game with an open model on the same agent loop. Nexus is optional: the game and its
tests do not depend on it.

Requires **Node.js 22+** (already required for the game).

```bash
curl -fsSL https://nexus.fireworks.ai/install.sh | bash
nexus login                 # sign in to Fireworks
nexus claude                # route Claude Code through Fireworks
nexus claude status         # confirm the provider and model mapping
```

Then open this repository in Claude Code as usual and ask it to read `AGENTS.md` (a
`CLAUDE.md` pointer is included). To choose a model:

```bash
nexus model list            # browse serverless models
nexus claude --model <id>   # add a model to Claude Code's /model picker
nexus auto                  # configure the auto router (optional)
```

Useful commands: `nexus status` (sign-in, key storage, harnesses), `nexus claude usage`
(session cost meter), `nexus update` (upgrade the CLI), and `nexus claude off` (restore your
previous Claude Code settings; Nexus keeps a backup under `~/.nexus/`). Full docs:
<https://docs.fireworks.ai/nexus>.

## Controls

| Key                      | Action                                                                   |
| ------------------------ | ------------------------------------------------------------------------ |
| WASD / arrows            | move (camera-relative) · drive                                           |
| Mouse (click to capture) | look                                                                     |
| Shift                    | sprint on foot · ride faster · boost in a car                            |
| Z / CapsLock             | toggle walk                                                              |
| F (E works too)          | interact: talk · grab · advance dialogue · get in / out of a car or bike |
| Enter                    | get in / out of a car or bike · advance dialogue                         |
| Space                    | jump on foot · handbrake drift in a car                                  |
| C                        | cycle driving cameras                                                    |
| R                        | put a stuck car back onto the nearest lane                               |
| Q                        | switch radio station while driving                                       |
| N                        | toggle night                                                             |
| Esc                      | pause                                                                    |

Movement and car keys can be rebound from the pause menu (Esc), which also has a **Reduced motion**
toggle that removes camera shake and capture hitstop. Both settings persist in `localStorage`
under `gtgpu.settings.v1`. Interact is bound to F by default and can be rebound from the same menu; E is a fixed alias of the interact verb, so remapping F does not remove E.

`?test=1` enables the developer harness: key `0` runs the in-browser self-test, `1`–`4` set up
scenarios, `9` records telemetry and `\`, `-`, `Home` run geometry and animation probes. See
[DONE.md history](docs/history/BUILD_LOG.md) for the full key map and what each probe measures.

## Development

| Command               | What it does                                                                    |
| --------------------- | ------------------------------------------------------------------------------- |
| `npm run dev`         | Vite dev server with hot reload                                                 |
| `npm run build`       | production build into `dist/`                                                   |
| `npm test`            | unit tests (`node:test`, pure modules)                                          |
| `npm run check`       | game invariants: asset refs, street graph, sidewalks, lane paint, navmesh       |
| `npm run smoke`       | builds, serves `dist`, boots in headless Chrome, requires the self-test to pass |
| `npm run verify`      | `test` + `lint` + `typecheck` + `format:check` + `check` + `build`              |
| `npm run attribution` | regenerate `ATTRIBUTION.md` from `tools/catalog.json`                           |

A change is ready to review when `npm run verify` and `npm run smoke` pass. The browser smoke
test uses your installed Google Chrome; no browser download is required.

The smoke run fails when the loading card is still up after the boot budget,
`SMOKE_BOOT_BUDGET_MS` (default 90 s). Other environment overrides:

| Variable                  | Effect                                                                      |
| ------------------------- | --------------------------------------------------------------------------- |
| `SMOKE_NO_BUILD=1`        | reuse an existing `dist/` instead of building                               |
| `SMOKE_URL=<url>`         | run against an already-serving URL instead of starting `vite preview`       |
| `SMOKE_POSES=1`           | capture the scenario pose screenshots; skips the static baseline comparison |
| `SMOKE_UPDATE_BASELINE=1` | rewrite `test/baselines/spawn-city.png` from the current build              |

## Project layout

```
src/
  main.js        entry point only: imports boot/game.js
  boot/          composition root: builds the world and starts the loop
  core/          frame loop, renderer, physics, input, assets, config
  content/       palette and gameplay tuning constants
  world/         city, roads, sidewalks, props, signs, landmarks
  entities/      founder and vehicle simulation
  sim/           pedestrian unit: body, controller, movement
  render/        vehicle model pipeline: geometry, liveries, wheels
  systems/       gameplay: traffic, crowd, missions, heat, riding, audio
  harness/       developer-only self-test, test keys, telemetry
  ui/            HUD, minimap, pause menu
tools/           asset catalog/fetch, static invariants, smoke test, navmesh builder
test/            unit tests and smoke artifacts
docs/            architecture, asset guide, refactor plan, project history
```

Read [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) before changing world or gameplay code.
Deployment and asset hosting are covered in [docs/DEPLOY.md](docs/DEPLOY.md).

## Assets and licensing

- Source code: MIT (see [LICENSE](LICENSE)).
- Third-party assets: each keeps its license. `ATTRIBUTION.md` is generated from
  `tools/catalog.json` and lists every attribution-required asset.
- The map is derived from OpenStreetMap (ODbL 1.0) and USGS elevation; see the ODbL section
  in `ATTRIBUTION.md`.
- See [docs/ASSET_GUIDE.md](docs/ASSET_GUIDE.md) to add an asset.

## Contributing

Bug reports, gameplay ideas, art and performance work are welcome. Start with
[CONTRIBUTING.md](CONTRIBUTING.md), the [good-first issues](docs/GOOD_FIRST_ISSUES.md) and the
[roadmap](docs/ROADMAP.md). By participating you agree to the
[Code of Conduct](CODE_OF_CONDUCT.md).

If you are an AI coding agent, read [AGENTS.md](AGENTS.md) first: it covers the branch rules,
the verification gates and the module boundaries.

## Disclaimer

Grand Theft GPU is a parody. It is not affiliated with, endorsed by, or sponsored by Rockstar
Games or Take-Two Interactive. All third-party trademarks belong to their owners.
