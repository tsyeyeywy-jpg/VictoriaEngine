# VictoriaEngine Launcher: runtimes

The launcher does not start the game itself. A **runtime** does: a build of Leonida or VIctory, or of a compatible
fork. The launcher package contains no runtime. You get one separately, from its own project, under its own licence
(Leonida and VIctory are GPL-3.0; a build you share must come with its source).

## Which runtimes work

| Kind | What you add | Status you can expect |
| --- | --- | --- |
| Leonida package or checkout | the folder that holds `scripts\play-d3d12.ps1` and `d3d12\target\play\leonida.exe` (or `diag`, `release`) | **Supported**: every launcher setting reaches it (graphics, shader preparation, live frame numbers, presets) |
| VIctory executable | the runtime `.exe` (with the `Play-VIctory.cmd` it came with beside it, if any) | **Partially supported**: it starts the game with its own settings; the launcher's Graphics page does not apply |
| VIctory checkout | the folder with `scripts\play.ps1` and `target\diag\victory.exe` (needs PowerShell 7) | **Partially supported** |
| Leonida executable alone | `leonida.exe` without its package | **Partially supported**: built-in defaults only |

Anything else is **Unsupported**, with the reason. A file's name decides nothing: the launcher reads each file (never
runs it) and checks that it is a 64-bit Windows program, that it has the runtime's command line
(`run <game> --console <series-s|series-x> --execute`) and the settings of its family, and that every DLL it needs is
there. A renamed program, a 32-bit build, a test binary or a build of another project is refused.

## Add a runtime

In **Settings → Runtime**:

- **Add folder…** — a Leonida package or checkout, a VIctory checkout, or a folder that holds a runtime `.exe`.
- **Add executable…** — the runtime `.exe` itself.
- **Scan a folder…** — looks in a folder you choose (five levels down).
- **Scan drives** — looks at each fixed drive's top folders whose names say gta, leonida, victory, victora, recomp,
  runtime or vice. It takes up to 45 seconds and only reads files.
- Or put the runtime in the `runtime` folder of the launcher package: it is found at the next start.
- Or start the launcher with `--runtime "D:\path to\the runtime"` (a folder or an `.exe`).

Nothing is looked for without you asking, except the launcher's own `runtime` folder.

## Switch runtimes

Each runtime shows its kind, version, build, commit, SHA-256, where its settings come from, its path, and its
problems or limits. **Use this runtime** makes it the active one; the next start uses it. Several runtimes can be
kept and switched at any time, with no reinstall. **Check again** re-reads one (after you rebuild or update it);
**Check all** re-reads them all; **Forget** removes it from the list (its files are not touched).

The list is kept in `%APPDATA%\Leonida\victora\runtimes.json`. The launcher checks the active runtime again before
every start.

## Common problems

| What the launcher says | What to do |
| --- | --- |
| No runtime is selected | add one as above |
| … does not have the runtime command line the launcher uses | this file is not a runtime (or a build too different): choose the runtime's own `.exe` |
| … is not a 64-bit x64 program | use the 64-bit build |
| DLLs the runtime needs are missing: vcruntime… / msvcp… | install the Microsoft Visual C++ Redistributable (x64) from Microsoft |
| DLLs the runtime needs are missing: (others) | put the DLLs that came with the runtime next to its `.exe` |
| There is no leonida.exe build in d3d12\target\… | use a package that includes its build, or build it as its README says |
| PowerShell 7 (pwsh.exe), which this script needs, is not installed | install PowerShell 7, or add the VIctory `.exe` itself instead of its checkout |
| This launch script is older or newer than the launcher: its settings … are not passed | the runtime works; those settings are left out. Update the runtime or the launcher to use them |

More: [victora_troubleshooting.md](victora_troubleshooting.md).
