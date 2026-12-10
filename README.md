# MeteoLab

MeteoLab is a browser-based laboratory for experimenting with thunderstorms. Its StormLab model simulates idealized deep convection from atmospheric soundings and surface conditions. Follow a storm in 3D, inspect its structure with meteorological diagnostics, or compare runs with different environments.

**[Open MeteoLab](https://bandananor.github.io/MeteoLAB/)** · [English site](https://bandananor.github.io/MeteoLAB/en/) · [Русская версия сайта](https://bandananor.github.io/MeteoLAB/ru/) · [Русская документация](README.ru.md)

## Start an experiment

1. Open the [simulator](https://bandananor.github.io/MeteoLAB/en/simulator/) in a browser with WebGL 2.
2. Choose a scenario, such as the Weisman–Klemp supercell. Explore the sounding, 3D cloud, radar, and surface analysis as the storm evolves.
3. Change a setting and compare the result. Save an experiment link or export data for analysis.

A standard run is a good starting point. Finer grids need more time and memory. The web app labels the fine-grid mode as beta.

## Read about the model

| Material | Where to start |
| --- | --- |
| Getting started, controls, and experiments | [User guide](https://bandananor.github.io/MeteoLAB/en/guide/) |
| Meteorology, model assumptions, and limitations | [Meteorology guide](https://bandananor.github.io/MeteoLAB/en/guide/meteo/) · [About the model](https://bandananor.github.io/MeteoLAB/en/about/) |
| Scientific benchmarks and measured results | [Validation report](docs/validation.md) |
| Release highlights and the next major version | [Release history](https://bandananor.github.io/MeteoLAB/en/about/#changelog) · [What's new in 3.0](https://bandananor.github.io/MeteoLAB/en/whats-new/) |
| Detailed development notes and historical release entries in Russian | [Development log](README.ru.md#журнал-изменений) · [Release changelog](CHANGELOG.md) |

MeteoLab is intended for teaching and research experiments. Its settings and diagnostics describe a simulated atmosphere. Use official meteorological products for operational weather decisions.

## Run locally

Use Node.js 24, the version used by the project's cloud checks.

```sh
git clone https://github.com/Bandananor/MeteoLAB.git
cd MeteoLAB
npm ci
npm run dev
```

Open [localhost:5173](http://localhost:5173). Run `npm test` for the standard test suite and `npm run build` to build the site into `dist/`. The [validation report](docs/validation.md) documents the benchmark cases.

## Community and license

Share experiments and ask questions on [Discord](https://discord.com/invite/hzdXHWzCMt). Russian-language project news is on [Telegram](https://t.me/MeteoLabBnor).

MeteoLab is distributed under the [MIT License](LICENSE).
