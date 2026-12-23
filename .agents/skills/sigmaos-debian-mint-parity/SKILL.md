---
name: sigmaos-debian-mint-parity
description: Debian trixie and Linux Mint parity rules for SigmaOS-office (system, Rust).
---

# SigmaOS-office — Debian & Linux Mint Parity Skill

Apply this skill when aligning `SigmaOS-office` (`Offline-First Web Suite (Office, BI, Craft, Data, Apps)`) with Debian `trixie` and Linux Mint (`LMDE`/`Wilma`) engineering quality while preserving strict SigmaOS identity.

## 1. Domain Parity Benchmarks (Internal Reference Only)

- **Debian Benchmark:** Debian DFSG-free offline packaging (`reproducible-builds`) and strict local MIME/CSP handling
- **Linux Mint Benchmark:** Linux Mint `webapp-manager` isolated web-app sandboxing and consistent desktop launcher integration
- **Contract:** `provides`: none · `depends_on`: `SigmaOS-system`

## 2. Packaging, FHS & Identity Rules

- Ship 100% offline-first HTML/CSS/JS/WASM with `manifest.webmanifest`, `sw.js`, and zero external CDN fetches.
- Follow Debian Policy / `usrmerge` FHS paths (`/usr/bin`, `/usr/lib`, `/etc/sigmaos`) and support `SOURCE_DATE_EPOCH` for reproducible builds.
- Use `deb822` `.sources` with `signed-by=` keyrings (never `apt-key`) and pin `trixie` (never floating `stable`).
- **SigmaOS Identity Only:** Never emit external distro or upstream project names in shipped code, CLI `--help`/`--version`, UI, `README.md`, `STATUS.md`, or `wiki/Home.md`.
- Keep `COMPONENT.toml` and `tools-sigmaos.sh` synchronized with `SigmaOS/COMPONENTS.toml`.
