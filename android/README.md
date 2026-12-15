# ThreeRT for Android

This experimental ARM64 host runs three.js r187 on JavaScriptCore and presents a [native raster renderer](../raster/README.md) on Vulkan. The PocketJS library offers the offline Orbit Foundry sample, a local project picker and titles from Meshy Land, the default source (set in [`catalog/sources.json`](catalog/sources.json)).

- [Build, sign and install](SETUP.md), including the [development key](SETUP.md#development-signing) and [JavaScriptCore build](JSC.md).
- [Try a local project](examples/README.md) or learn the [library controls](ui/README.md). Only run code you trust.
- [Catalog selection, controls and limitations](catalog/README.md). Six single-player projects load from the publisher. Neon Air Hockey opens the official multiplayer lobby and has no native gameplay measurement.
- [Use the game menu](MENU.md): on the second screen of a dual-screen handheld or as a side sheet on one screen, with touchpad, keys, controls, stats and console, and the library's sources and covers. Games need no changes.
- [Input capabilities](INPUT.md): what each title needs, what the device has, controller and touch modes, and the matrix of which titles run where before anything is installed.
- [Run the benchmark](bench/USAGE.md). The publisher comparison is a development feature. Treat adaptive resolution and fixed resolution as separate experiments.
- [Adaptive rendering and handheld profiles](HANDHELD.md) covers Auto, Quality and Performance, optional tuning for a verified game revision and HUD updates independent of gameplay.

Frame rates depend on scene complexity and the device. Inspect the actual display cadence and visual changes on the handheld before shipping.
