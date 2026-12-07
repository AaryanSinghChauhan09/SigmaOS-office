//! SigmaOS-office — office suite coordinator CLI.
//!
//! State: $XDG_DATA_HOME/sigmaos/office.json (or --file PATH)
//!
//!   backends                      list kind -> backend routing
//!   backend <kind> <backend>      set preferred backend
//!   open <file> [--title T] [--author A]   detect kind, route, record recent
//!   recents | clear                recent documents
//!   detect <file>                  just detect document kind
//!   kinds                         list supported extensions

use sigmaos_office_component::{DocumentKind, DocumentMetadata, OfficeBackend, OfficeSuiteManager};
use std::path::PathBuf;
use std::process::ExitCode;

fn state_path() -> PathBuf {
    std::env::var("XDG_DATA_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|_| {
            PathBuf::from(std::env::var("HOME").unwrap_or_default()).join(".local/share")
        })
        .join("sigmaos/office.json")
}

fn kind_from(s: &str) -> Option<DocumentKind> {
    Some(match s.to_lowercase().as_str() {
        "text" | "textdocument" | "document" => DocumentKind::TextDocument,
        "sheet" | "spreadsheet" => DocumentKind::Spreadsheet,
        "slides" | "presentation" => DocumentKind::Presentation,
        "drawing" => DocumentKind::Drawing,
        "pdf" | "portable" => DocumentKind::PortableDocument,
        _ => return None,
    })
}

fn backend_from(s: &str) -> Option<OfficeBackend> {
    Some(match s.to_lowercase().as_str() {
        "libreoffice" | "lo" => OfficeBackend::LibreOffice,
        "onlyoffice" => OfficeBackend::OnlyOffice,
        "craft" => OfficeBackend::CraftOffice,
        "genoffice" | "ai" => OfficeBackend::GenOfficeAi,
        _ => return None,
    })
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let mut path = state_path();
    let mut rest = Vec::new();
    let mut i = 0;
    while i < args.len() {
        if args[i] == "--file" && i + 1 < args.len() {
            path = PathBuf::from(&args[i + 1]);
            i += 2;
        } else {
            rest.push(args[i].clone());
            i += 1;
        }
    }
    if rest.is_empty() {
        eprintln!("usage: office backends|backend|open|recents|clear|detect|kinds ...");
        return ExitCode::from(2);
    }
    let fail = |e: String| {
        eprintln!("error: {e}");
        ExitCode::FAILURE
    };
    let mut mgr = match std::fs::read_to_string(&path)
        .ok()
        .and_then(|_| OfficeSuiteManager::load_from(&path).ok())
    {
        Some(m) => m,
        None => OfficeSuiteManager::new(),
    };
    let persist = |m: &OfficeSuiteManager| -> Result<(), String> {
        if let Some(p) = path.parent() {
            std::fs::create_dir_all(p).map_err(|e| e.to_string())?;
        }
        m.save_to(&path).map_err(|e| e.to_string())
    };
    let code = match rest[0].as_str() {
        "kinds" => {
            println!("text:    odt docx doc rtf txt");
            println!("sheet:   ods xlsx xls csv");
            println!("slides:  odp pptx ppt");
            println!("drawing: odg svg");
            println!("pdf:     pdf");
            ExitCode::SUCCESS
        }
        "backends" => {
            for kind in [
                DocumentKind::TextDocument,
                DocumentKind::Spreadsheet,
                DocumentKind::Presentation,
                DocumentKind::Drawing,
                DocumentKind::PortableDocument,
            ] {
                println!("{kind:?} -> {:?}", mgr.backend_for(kind));
            }
            ExitCode::SUCCESS
        }
        "backend" => {
            let (Some(k), Some(b)) = (
                rest.get(1).and_then(|s| kind_from(s)),
                rest.get(2).and_then(|s| backend_from(s)),
            ) else {
                return ExitCode::from(2);
            };
            mgr.set_preferred_backend(k, b);
            match persist(&mgr) {
                Ok(()) => {
                    println!("{k:?} -> {b:?}");
                    ExitCode::SUCCESS
                }
                Err(e) => fail(e),
            }
        }
        "detect" => {
            let Some(f) = rest.get(1) else {
                return ExitCode::from(2);
            };
            match mgr.detect_file(f) {
                Ok(k) => {
                    println!("{f}: {:?}", k);
                    ExitCode::SUCCESS
                }
                Err(e) => fail(e.to_string()),
            }
        }
        "open" => {
            let Some(f) = rest.get(1) else {
                return ExitCode::from(2);
            };
            let title = rest
                .iter()
                .position(|a| a == "--title")
                .and_then(|p| rest.get(p + 1))
                .cloned()
                .unwrap_or_else(|| {
                    PathBuf::from(f)
                        .file_name()
                        .map(|n| n.to_string_lossy().into_owned())
                        .unwrap_or_default()
                });
            let author = rest
                .iter()
                .position(|a| a == "--author")
                .and_then(|p| rest.get(p + 1))
                .cloned()
                .unwrap_or_default();
            match DocumentMetadata::new(f, title, author) {
                Ok(doc) => {
                    let backend = mgr.open_document(doc);
                    match persist(&mgr) {
                        Ok(()) => {
                            println!("opened via {backend:?} ({} recent)", mgr.recent_count());
                            ExitCode::SUCCESS
                        }
                        Err(e) => fail(e),
                    }
                }
                Err(e) => fail(e.to_string()),
            }
        }
        "recents" => {
            for d in mgr.recent_documents() {
                println!(
                    "{} [{:?}] {} by {} ({} page/sheet)",
                    d.path.display(),
                    d.kind,
                    d.title,
                    d.author,
                    d.page_or_sheet_count
                );
            }
            println!("-- {} recent", mgr.recent_count());
            ExitCode::SUCCESS
        }
        "clear" => {
            mgr.clear_recents();
            match persist(&mgr) {
                Ok(()) => {
                    println!("cleared");
                    ExitCode::SUCCESS
                }
                Err(e) => fail(e),
            }
        }
        _ => {
            eprintln!("unknown command: {}", rest[0]);
            ExitCode::from(2)
        }
    };
    code
}
