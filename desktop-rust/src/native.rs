#[cfg(target_os = "linux")]
pub mod custody;
pub mod pairing;
use eframe::egui;
use serde_json::Value;
use std::time::Duration;

fn api(origin: &str, route: &str, payload: Option<&str>) -> Option<Value> {
    let url = url::Url::parse(origin).ok()?;
    if url.origin().ascii_serialization() != origin
        || !(url.scheme() == "https"
            || (url.scheme() == "http" && url.host_str() == Some("127.0.0.1")))
    {
        return None;
    }
    let client: ureq::Agent = ureq::Agent::config_builder()
        .proxy(None)
        .max_redirects(0)
        .timeout_global(Some(Duration::from_secs(8)))
        .build()
        .into();
    let endpoint = format!("{origin}/api/v1/{route}");
    let mut response = match payload {
        Some(body) => client
            .post(endpoint)
            .header("Content-Type", "application/json")
            .send(body),
        None => client.get(endpoint).call(),
    }
    .ok()?;
    if !response.status().is_success() {
        return None;
    }
    serde_json::from_slice(
        &response
            .body_mut()
            .with_config()
            .limit(16384)
            .read_to_vec()
            .ok()?,
    )
    .ok()
}
fn ready(origin: &str) -> bool {
    api(origin, "health/ready", None).is_some_and(|v| v["status"] == "ok" && v["database"] == "up")
}
#[derive(Default)]
struct Desktop {
    #[cfg(target_os = "linux")]
    step: Option<pairing::Step>,
    #[cfg(target_os = "linux")]
    worker: Option<std::thread::JoinHandle<pairing::Step>>,
    #[cfg(target_os = "linux")]
    poll: Option<std::time::Instant>,
    diagnostics: bool,
    health: Option<bool>,
    checking: Option<std::thread::JoinHandle<bool>>,
}
const ORIGIN: &str = match option_env!("PFAI_DESKTOP_ORIGIN") {
    Some(s) => s,
    None => "http://127.0.0.1:8080",
};
impl Desktop {
    #[cfg(target_os = "linux")]
    fn setup(&mut self, ui: &mut egui::Ui) {
        use pairing::Step;
        use std::time::Instant;
        if self.worker.as_ref().is_some_and(|j| j.is_finished()) {
            self.step = Some(
                self.worker
                    .take()
                    .unwrap()
                    .join()
                    .unwrap_or(Step::Error("Check Devices before retrying.")),
            );
            self.poll = Some(Instant::now() + Duration::from_secs(3));
        }
        if self.worker.is_some() {
            ui.spinner();
            ui.ctx().request_repaint_after(Duration::from_millis(100));
            return;
        }
        let mut start = false;
        match &self.step {
            Some(Step::Saved(w, d)) => {
                ui.strong(format!("Workspace {w} · Device {d}"));
                ui.label("Identity saved in your keyring. Sync is not active.");
            }
            Some(Step::Waiting(s)) => {
                let Some(link) = s.link() else {
                    self.step = Some(Step::Error("Pairing expired. Connect again."));
                    ui.ctx().request_repaint();
                    return;
                };
                ui.label("Sign in and approve only if both details match:");
                ui.strong(&s.device_name);
                ui.heading(&s.phrase);
                if ui.button("Use this browser").clicked() {
                    ui.ctx().open_url(egui::OpenUrl::new_tab(link))
                }
                if ui.button("Stop waiting").clicked() {
                    self.step = None;
                    return;
                }
                start = self.poll.is_some_and(|next| Instant::now() >= next);
                ui.ctx().request_repaint_after(Duration::from_millis(250));
            }
            other if !self.diagnostics => {
                if let Some(Step::Error(message)) = other {
                    ui.strong(*message);
                }
                ui.label(
                    "Connect checks your login keyring and saves this device there after approval.",
                );
                start = ui
                    .add_enabled(self.health == Some(true), egui::Button::new("Connect"))
                    .clicked();
            }
            _ => {}
        }
        if start {
            let session = match self.step.take() {
                Some(Step::Waiting(s)) => Some(s),
                _ => None,
            };
            self.worker = Some(std::thread::spawn(move || match pairing::now() {
                Some(t) => pairing::connect(ORIGIN, session, t),
                None => Step::Error("Check the system clock."),
            }));
            ui.ctx().request_repaint();
        }
    }
    fn check(&mut self) {
        self.health = None;
        self.checking = Some(std::thread::spawn(|| ready(ORIGIN)));
    }
    fn draw(&mut self, ui: &mut egui::Ui) {
        if self.checking.as_ref().is_some_and(|job| job.is_finished()) {
            self.health = self.checking.take().map(|job| job.join().unwrap_or(false));
        }
        for (key, page) in [(egui::Key::Num1, false), (egui::Key::Num2, true)] {
            if ui.input_mut(|i| i.consume_key(egui::Modifiers::ALT, key)) {
                self.diagnostics = page;
            }
        }
        ui.spacing_mut().item_spacing = egui::vec2(10., 12.);
        ui.spacing_mut().button_padding = egui::vec2(12., 8.);
        egui::ScrollArea::vertical().show(ui, |ui| {
            ui.add_space(10.);
            ui.horizontal_wrapped(|ui| {
                ui.heading("Privacy First");
                egui::widgets::global_theme_preference_buttons(ui);
            });
            ui.horizontal_wrapped(|ui| {
                ui.selectable_value(&mut self.diagnostics, false, "Setup")
                    .on_hover_text("Alt+1");
                ui.selectable_value(&mut self.diagnostics, true, "Diagnostics")
                    .on_hover_text("Alt+2");
            });
            ui.separator();
            ui.label(
                egui::RichText::new(if self.diagnostics {
                    "Device health"
                } else {
                    "Set up this computer"
                })
                .size(24.)
                .strong(),
            );
            if self.diagnostics {
                ui.label(format!(
                    "Native preview {}  /  {}",
                    env!("CARGO_PKG_VERSION"),
                    std::env::consts::OS
                ));
                ui.label("Policy: not applied\nDetector and hooks: inactive");
            } else {
                ui.label("Protection is off. No AI tools have been changed.");
            }
            #[cfg(target_os = "linux")]
            self.setup(ui);
            egui::Frame::group(ui.style())
                .inner_margin(16)
                .show(ui, |ui| {
                    ui.set_min_width(ui.available_width());
                    ui.strong("Workspace server");
                    ui.label(ORIGIN);
                    if self.checking.is_some() {
                        ui.spinner();
                        ui.ctx().request_repaint_after(Duration::from_millis(100));
                    } else {
                        ui.label(match self.health {
                            Some(true) => "Server and database ready",
                            Some(false) => "Unavailable. Check the network and try again.",
                            None => "Not checked",
                        });
                        if ui.button("Check connection").clicked() {
                            self.check();
                        }
                    }
                });
        });
    }
}
impl eframe::App for Desktop {
    fn ui(&mut self, ui: &mut egui::Ui, _: &mut eframe::Frame) {
        egui::CentralPanel::default().show(ui, |ui| self.draw(ui));
    }
}
pub fn run() -> eframe::Result {
    if std::env::args_os().nth(1).is_some_and(|s| s == "--check") {
        if ready(ORIGIN) {
            println!("Server and database ready");
            return Ok(());
        }
        std::process::exit(1);
    }
    let options = eframe::NativeOptions {
        viewport: egui::ViewportBuilder::default()
            .with_inner_size([560., 560.])
            .with_min_inner_size([340., 360.]),
        ..Default::default()
    };
    eframe::run_native(
        "Privacy First",
        options,
        Box::new(|_| {
            let mut app = Desktop::default();
            app.check();
            Ok(Box::new(app))
        }),
    )
}
#[cfg(test)]
mod tests {
    #[cfg(target_os = "linux")]
    #[test]
    fn setup_offers_connect() {
        let mut app = Desktop {
            health: Some(true),
            ..Default::default()
        };
        let ctx = egui::Context::default();
        let mut out = ctx.run_ui(Default::default(), |ui| app.draw(ui));
        out.textures_delta.clear();
        assert!(
            out.shapes
                .iter()
                .any(|s| matches!(&s.shape,egui::Shape::Text(t) if t.galley.text()=="Connect")),
            "missing Connect button"
        );
    }
    #[test]
    fn compact_keyboard_navigation() {
        let ctx = egui::Context::default();
        let mut app = Desktop::default();
        for (key, expected) in [(egui::Key::Num2, true), (egui::Key::Num1, false)] {
            let mut input = egui::RawInput {
                screen_rect: Some(egui::Rect::from_min_size(
                    egui::Pos2::ZERO,
                    egui::vec2(340., 500.),
                )),
                ..Default::default()
            };
            input.events.push(egui::Event::Key {
                key,
                physical_key: None,
                pressed: true,
                repeat: false,
                modifiers: egui::Modifiers::ALT,
            });
            let mut output = ctx.run_ui(input, |ui| app.draw(ui));
            output.textures_delta.clear();
            assert_eq!(app.diagnostics, expected);
            assert!(!output.shapes.is_empty());
        }
    }
    use super::*;
    use std::{
        io::{Read, Write},
        net::TcpListener,
    };
    fn serve(status: u16, body: String) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            let mut data = [0; 4096];
            let n = socket.read(&mut data).unwrap();
            if data[..n].starts_with(b"GET /api/v1/health/ready HTTP/1.1\r\n") {
                write!(socket,"HTTP/1.1 {status} Response\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",body.len()).unwrap();
            }
        });
        format!("http://{address}")
    }
    #[test]
    fn requires_nest_and_database_readiness() {
        let ok = r#"{"status":"ok","database":"up"}"#;
        assert!(ready(&serve(200, ok.into())));
        assert!(!ready(&serve(
            200,
            r#"{"status":"ok","database":"down"}"#.into()
        )));
        assert!(!ready(&serve(302, ok.into())));
        assert!(!ready(&serve(200, format!("{ok}{}", " ".repeat(20000)))));
    }
}
