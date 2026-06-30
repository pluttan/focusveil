fn main() {
    std::env::set_var("FOCUSVEIL_OVERLAY_DAEMON", "1");
    let mut context = tauri::generate_context!();
    context.config_mut().app.windows.clear();
    focusveil_lib::run_overlay_daemon_with_context(context)
}
