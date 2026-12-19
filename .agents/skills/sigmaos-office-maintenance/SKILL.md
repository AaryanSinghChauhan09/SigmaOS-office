---
name: sigmaos-office-maintenance
description: "Maintain SigmaOS-office (system): Offline-first productivity workspace with documents, spreadsheets, presentations, drawing, databases, CRM, calendar, and tasks"
---

# SigmaOS-office Maintenance & Parity Skill

Use this skill whenever modifying `SigmaOS-office` code, manifests, tests, or documentation.

## 1. Current Component Status (Observed)

- **Component:** `SigmaOS-office` · **Version:** `0.1.0` · **Category:** `system` · **Maturity:** `Implemented`
- **Primary Language:** `Rust` · **Source Files:** 2 (432 non-empty LOC) · **Dedicated Test Files:** 15
- **Rust Safety Guard (`#![forbid(unsafe_code)]`):** Yes
- **Provides:** None declared
- **Depends On:** None declared
- **Test Evidence:** 6 unit tests passing with cargo test --offline
- **Next Milestone:** Interoperable workspace exchange and optional multi-device synchronization

## 2. Source of Truth

- `COMPONENT.toml`: component contract (`provides`, `depends_on`), version, and maturity.
- `STATUS.md` & `wiki/`: current working status, connections, and dated roadmap.
- `tools-sigmaos.sh`: fleet interconnect hook.
- Key source files: `src/__init__.py`, `src/__pycache__/web_exporter.cpython-312.pyc`, `src/bibliography_toc_engine.py`, `src/collab_security.py`, `src/core.py`, `src/craft_bridge.py`, `src/database_engine.py`, `src/document_engine.py`, `src/genoffice_ai.py`, `src/lib.rs`, `src/main.rs`, `src/math_engine.py`

## 3. Domain Rules & Open-Source OS Parity (Offline-First Web Suite (Office, BI, Craft, Data, Apps))

- **Competitor Parity Benchmarks (Internal Reference Only):** Offline-first PWAs (LibreOffice/OnlyOffice/Diagrams/Grafana/DuckDB/Blender/Wine/Bottles parity).
- **SigmaOS Core Mandates:**
  - **No Demo & No Stub:** ship real, tested code; never leave `todo!()` or dummy outputs.
  - **SigmaOS Identity Only:** never leak upstream/external project names into shipped code, comments, or UI. Maintain `GPL-3.0-or-later`.
  - **SOLID, GRASP & Systems Discipline:** Single Responsibility, Interface Segregation, Separation of Mechanism & Policy, Fail-Fast, Secure Defaults, DRY/KISS/YAGNI.
  - **Git & Security Hygiene:** single `main` branch (feature branches only for isolated tests, merged after passing), zero hardcoded secrets, no stale tags/releases.
- **Domain-Specific Rules:**
  - 100% offline-first and zero-CDN: embed all HTML/CSS/JS/SVG/WASM assets locally; never fetch external CDNs or fonts.
  - Include `manifest.webmanifest`, cache-first `sw.js`, debounced local persistence, and JSON backup/restore.
  - Never use unsafe `innerHTML` with untrusted input; enforce `X-Content-Type-Options: nosniff` and strict CSP.
  - Provide unified Command Palette (`Ctrl+K`), Light/Dark theme, and print-to-PDF stylesheets.

## 4. Known Gaps & Competitor Parity Checklist

- [ ] Verify offline asset bundling and zero external URL references in shipped UI.
- [ ] Add automated tests for state persistence, export/import, and server/API validation.

## 5. Mandatory Verification Gate

Run these checks before committing or marking any change done (never report a check as passing unless run on the final tree):

```sh
cargo fmt --all -- --check
cargo clippy --all-targets --all-features -- -D warnings
cargo build
cargo test
```

When `[contract]` (`provides` or `depends_on`) changes, also run `make verify` in `SigmaOS`.
