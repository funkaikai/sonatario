use eyre::ContextCompat;
use eyre::Result;
use winreg::enums::*;
use winreg::RegKey;

pub fn register() -> Result<()> {
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    let classes = hkcu.open_subkey_with_flags("Software\\Classes", KEY_ALL_ACCESS)?;

    let program_path = std::env::current_exe()?;
    let command_value = format!("\"{}\" \"%1\"", program_path.to_str().context("tostr")?);

    // New links use Sonatario; previously shared model links must keep opening the same app.
    for scheme in ["sonatario", "vibe-qwen", "vibe"] {
        let app_class = classes.create_subkey(scheme)?;
        app_class.0.set_value("", &"URL:Sonatario Protocol")?;
        app_class.0.set_value("URL Protocol", &"")?;
        let shell = app_class.0.create_subkey("shell")?;
        let open = shell.0.create_subkey("open")?;
        let command = open.0.create_subkey("command")?;
        command.0.set_value("", &command_value)?;
    }

    tracing::debug!("Protocol handler registered successfully.");
    Ok(())
}
