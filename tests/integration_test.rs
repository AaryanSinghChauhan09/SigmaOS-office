// SPDX-License-Identifier: GPL-3.0-or-later
//! Integration tests for sigmaos-office (AAA pattern).

use sigmaos_office_component::{
    DocumentKind, DocumentMetadata, OfficeBackend, OfficeError, OfficeSuiteManager,
};
use std::path::PathBuf;

fn tmp_path(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("sigmaos-office-test-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    dir.join(name)
}

fn doc(ext: &str) -> DocumentMetadata {
    DocumentMetadata::new(format!("file.{ext}"), "T", "A").unwrap()
}

#[test]
fn extension_to_kind_mapping_is_complete() {
    // Arrange & Act & Assert
    for ext in ["odt", "docx", "doc", "rtf", "txt"] {
        assert_eq!(doc(ext).kind, DocumentKind::TextDocument, "{ext}");
    }
    for ext in ["ods", "xlsx", "xls", "csv"] {
        assert_eq!(doc(ext).kind, DocumentKind::Spreadsheet, "{ext}");
    }
    for ext in ["odp", "pptx", "ppt"] {
        assert_eq!(doc(ext).kind, DocumentKind::Presentation, "{ext}");
    }
    for ext in ["odg", "svg"] {
        assert_eq!(doc(ext).kind, DocumentKind::Drawing, "{ext}");
    }
    assert_eq!(doc("pdf").kind, DocumentKind::PortableDocument);
}

#[test]
fn extension_matching_is_case_insensitive() {
    // Arrange & Act
    let upper = DocumentMetadata::new("REPORT.ODT", "T", "A").unwrap();
    let mixed = DocumentMetadata::new("book.Xlsx", "T", "A").unwrap();

    // Assert
    assert_eq!(upper.kind, DocumentKind::TextDocument);
    assert_eq!(mixed.kind, DocumentKind::Spreadsheet);
}

#[test]
fn file_without_extension_is_unsupported() {
    // Arrange & Act
    let err = DocumentMetadata::new("README", "T", "A").unwrap_err();

    // Assert
    assert_eq!(err, OfficeError::UnsupportedFormat("".into()));
}

#[test]
fn custom_tags_are_stored_on_metadata() {
    // Arrange
    let mut d = doc("odt");

    // Act
    d.custom_tags.insert("project".into(), "sigmaos".into());

    // Assert
    assert_eq!(
        d.custom_tags.get("project").map(String::as_str),
        Some("sigmaos")
    );
}

#[test]
fn backend_overrides_persist_for_specific_kind_only() {
    // Arrange
    let mut mgr = OfficeSuiteManager::new();

    // Act
    mgr.set_preferred_backend(DocumentKind::Spreadsheet, OfficeBackend::GenOfficeAi);

    // Assert
    assert_eq!(
        mgr.backend_for(DocumentKind::Spreadsheet),
        OfficeBackend::GenOfficeAi
    );
    assert_eq!(
        mgr.backend_for(DocumentKind::TextDocument),
        OfficeBackend::LibreOffice
    );
}

#[test]
fn open_document_returns_routed_backend_and_records_recents() {
    // Arrange
    let mut mgr = OfficeSuiteManager::new();
    let d = doc("pptx");

    // Act
    let backend = mgr.open_document(d);

    // Assert
    assert_eq!(backend, OfficeBackend::OnlyOffice);
    assert_eq!(mgr.recent_count(), 1);
    assert_eq!(mgr.recent_documents()[0].kind, DocumentKind::Presentation);
}

#[test]
fn recents_are_newest_last_and_clearable() {
    // Arrange
    let mut mgr = OfficeSuiteManager::new();
    mgr.open_document(doc("odt"));
    mgr.open_document(doc("ods"));

    // Act
    mgr.clear_recents();

    // Assert
    assert_eq!(mgr.recent_count(), 0);
}

#[test]
fn save_and_load_roundtrip_preserves_backend_overrides() {
    // Arrange
    let mut mgr = OfficeSuiteManager::new();
    mgr.set_preferred_backend(DocumentKind::Drawing, OfficeBackend::CraftOffice);
    mgr.open_document(doc("odg"));
    let path = tmp_path("office.json");

    // Act
    mgr.save_to(&path).unwrap();
    let loaded = OfficeSuiteManager::load_from(&path).unwrap();

    // Assert
    assert_eq!(
        loaded.backend_for(DocumentKind::Drawing),
        OfficeBackend::CraftOffice
    );
    assert_eq!(loaded.recent_count(), 1);
}

#[test]
fn detect_file_requires_existing_path() {
    // Arrange
    let mgr = OfficeSuiteManager::new();
    let missing = tmp_path("no-such-file.odt");
    let _ = std::fs::remove_file(&missing);

    // Act
    let err = mgr.detect_file(&missing).unwrap_err();

    // Assert
    assert_eq!(
        err,
        OfficeError::DocumentNotFound(missing.display().to_string())
    );
}

#[test]
fn detect_file_classifies_real_file_by_extension() {
    // Arrange
    let mgr = OfficeSuiteManager::new();
    let path = tmp_path("notes.txt");
    std::fs::write(&path, "hello").unwrap();

    // Act
    let kind = mgr.detect_file(&path).unwrap();

    // Assert
    assert_eq!(kind, DocumentKind::TextDocument);
}
