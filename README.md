# SigmaOS Office

An offline-first productivity workspace with document, spreadsheet, presentation, drawing, database, CRM, calendar, and task tools. Workspace records and preferences are stored in the browser; the installable web app shell is cached for offline use. Full-workspace backup and restore is available from the workspace menu, including password-encrypted backups.

## Included tools

- Writer for rich text and Markdown, with `.odt` and `.docx` import/export for common text, headings, lists, links, and tables.
- Calc for multi-sheet spreadsheets, CSV, `.ods`, and `.xlsx` import/export with values and common formulas, including cross-sheet cell references and aggregate ranges, nested function calls, spreadsheet operator precedence, dependency-aware recalculation, comparison and wildcard criteria for `COUNTIF`/`SUMIF`/`COUNTIFS`/`SUMIFS`, and explicit circular-reference and divide-by-zero errors.
- Impress for slide decks, HTML slideshow export, and `.odp`/`.pptx` import/export for editable text and solid backgrounds.
- Draw for vector drawings; Data for local relational tables with SELECT, INSERT, UPDATE, and DELETE SQL, including combined AND/OR filters, plus bounded CSV import/export; it restores the latest saved database at startup. CRM and Tasks also support CSV exchange, calendar supports `.ics`, and CRM follow-ups can be created as tracked tasks.

Office interchange is a best-effort conversion: advanced page layout, images, charts, macros, comments, animations, and other unsupported features may be omitted. Keep the native workspace format when those details matter.

CSV exports escape formula-like text so values imported from external files are not executed as spreadsheet formulas when opened in common spreadsheet applications.

Workspace backups include saved documents, snapshots, application preferences, and Math formula history. Restore replaces the current local workspace atomically.

## Build & Test

```sh
cargo build
cargo test
```

Part of the SigmaOS component ecosystem.

## What's next

- Declared next milestone: Interoperable workspace exchange and optional multi-device synchronization
- Harden edge cases, extend differential tests against the reference behavior, and wire the component into the ISO image / dependent suites.
- Agent entry points: `AGENTS.md` (rules), `STATUS.md` (current state + fleet connections), `COMPONENT.toml` (contract), `wiki/` (full docs).

## See Also

- [SigmaOS](https://github.com/AaryanSinghChauhan09/SigmaOS) — fleet connector & registry
- [SigmaOS-meta](https://github.com/AaryanSinghChauhan09/SigmaOS-meta) — fleet status & agent guide
- [SigmaOS-ISO](https://github.com/AaryanSinghChauhan09/SigmaOS-ISO) — bootable images + installers

## Depends on

- [SigmaOS-system](https://github.com/AaryanSinghChauhan09/SigmaOS-system) — Base system orchestration, process supervision, and resource management
