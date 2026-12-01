pub const LOG_FILENAME_PREFIX: &str = "log";
pub const LOG_FILENAME_SUFFIX: &str = ".txt";
pub const DEFAULT_LOG_DIRECTIVE: &str = "vibe=DEBUG";
pub const STORE_FILENAME: &str = "app_config.json";
pub const DOCUMENTS_SUBFOLDER: &str = "Sonatario";

/// Keep existing default projects visible after the product rename without moving user data.
pub fn default_projects_path(documents: &std::path::Path) -> std::path::PathBuf {
    let current = documents.join(DOCUMENTS_SUBFOLDER);
    let legacy = documents.join("Vibe Qwen");
    if current.exists() || !legacy.is_dir() {
        current
    } else {
        legacy
    }
}

#[cfg(test)]
mod tests {
    use super::default_projects_path;

    #[test]
    fn new_installs_save_in_sonatario() {
        let documents = tempfile::tempdir().unwrap();
        assert_eq!(default_projects_path(documents.path()), documents.path().join("Sonatario"));
    }

    #[test]
    fn existing_legacy_projects_remain_in_place() {
        let documents = tempfile::tempdir().unwrap();
        let legacy = documents.path().join("Vibe Qwen");
        std::fs::create_dir(&legacy).unwrap();
        std::fs::write(legacy.join("transcript.vibe.json"), "existing project").unwrap();

        assert_eq!(default_projects_path(documents.path()), legacy);
        assert_eq!(
            std::fs::read_to_string(legacy.join("transcript.vibe.json")).unwrap(),
            "existing project"
        );
        assert!(!documents.path().join("Sonatario").exists());
    }

    #[test]
    fn sonatario_directory_takes_precedence_over_legacy() {
        let documents = tempfile::tempdir().unwrap();
        std::fs::create_dir(documents.path().join("Sonatario")).unwrap();
        std::fs::create_dir(documents.path().join("Vibe Qwen")).unwrap();

        assert_eq!(default_projects_path(documents.path()), documents.path().join("Sonatario"));
    }

    #[test]
    fn legacy_file_does_not_replace_the_projects_directory() {
        let documents = tempfile::tempdir().unwrap();
        std::fs::write(documents.path().join("Vibe Qwen"), "unrelated file").unwrap();

        assert_eq!(default_projects_path(documents.path()), documents.path().join("Sonatario"));
    }
}
