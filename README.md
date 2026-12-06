# VictoriaEngine

**Experimental Graphics Runtime & PC Launcher**

VictoriaEngine is an independent experimental project focused on graphics runtime development, GPU performance
optimization, hardware detection and PC game compatibility.

## Core Features

* Custom D3D12 runtime development
* GPU hardware detection
* NVIDIA RTX hardware profiles
* Shader translation and optimization
* Pipeline cache management
* GPU resource and memory management
* Texture streaming optimization
* Advanced graphics configuration
* Performance monitoring and diagnostics
* Automatic hardware-based configuration

## Supported Hardware

Development and testing targets include:

* NVIDIA GeForce RTX 20 Series
* NVIDIA GeForce RTX 30 Series
* NVIDIA GeForce RTX 40 Series
* NVIDIA GeForce RTX 50 Series

Actual compatibility depends on runtime capabilities, drivers and hardware features.

## Development Hardware

Primary development configuration:

* GPU: NVIDIA RTX 3060 12GB
* CPU: AMD Ryzen 7 5700X
* RAM: 32GB DDR4
* Storage: NVMe SSD
* OS: Windows 11

## Project Status

VictoriaEngine is under active development.
Features, hardware compatibility and performance are subject to change.

## Disclaimer

VictoriaEngine is an independent experimental project. It is not affiliated with, endorsed by, or sponsored by
Rockstar Games or Take-Two Interactive.
This repository does not include proprietary game files or game assets.

## Repository contents

This repository holds the PC launcher (VICTORA Engine Launcher): a local web interface served by a small Python
server on `127.0.0.1`. It contains these parts:

- the launcher itself (`launcher/victora`)
- the hardware probe, which reads DXGI, Direct3D 12 feature support, NVML, drives and displays
- the graphics profiles and Auto Detect & Optimize
- the installation and pipeline-cache pages
- monitoring and logs

The interface is in Russian.

The runtime and its start script (`scripts\play-d3d12.ps1`) are developed separately. The launcher starts them from a
runtime checkout given with `--repo`.

## Usage

Requirements: Windows 10/11 x64, Python 3.12 or newer (the standard library only).

```powershell
VictoraLauncher.bat --repo D:\path\to\runtime-checkout
python -I launcher\victora\server.py --no-run --no-window --port 8791   # preview: nothing is started
```

Tests (no game, GPU or network needed; the ones that need the runtime checkout are skipped):

```powershell
python -I tests\test_victora_integration.py
python -I tests\test_victora_<area>.py
```

More: [docs/victora_launcher.md](docs/victora_launcher.md), [launcher/victora/CONTRACT.md](launcher/victora/CONTRACT.md).

## License and credits

GPL-3.0-or-later, see [LICENSE](LICENSE). Builds on Leonida by NotRexed and its contributors. The fonts in
`launcher/native/fonts` are under the SIL Open Font License; each one's licence file is next to it.
