# Update the diagnostic CLI with the desktop bundle

Status: accepted design. Implementation is pending.

The installer supplies a small wrapper for the [standalone diagnostic CLI](2026-12-28-standalone-diagnostic-cli.md). It uses Electron's embedded Node runtime to run the CLI without opening or focusing AIRI. The command supports human-readable output and JSON. It requires no source checkout, package manager or separate Node installation.

The CLI implementation ships in the application bundle. A downloaded update can still be waiting for activation, and a failed update can roll back. The wrapper follows AIRI's verified bundle selection, including rollback. Reading history while AIRI is closed must leave pending updates and launch health checks untouched.

Version the live inspection protocol and the recording format independently. A recording can outlive the release that wrote it. If a command encounters an unsupported version, identify the incompatible protocol or format and report the encountered and supported versions.
