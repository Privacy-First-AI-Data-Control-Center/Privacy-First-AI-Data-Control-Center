use ring::{
    digest,
    rand::{SecureRandom, SystemRandom},
};
use std::time::{SystemTime, UNIX_EPOCH};
use zeroize::Zeroizing;

pub struct Session {
    pub phrase: String,
    pub device_name: String,
    origin: String,
    reference: String,
    proof: Zeroizing<String>,
    installation: String,
    expires: u64,
}
fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}
fn timestamp(s: &str) -> Option<u64> {
    let dt = s.parse::<toml_datetime::Datetime>().ok()?;
    let (date, t) = (dt.date?, dt.time?);
    if dt.offset? != toml_datetime::Offset::Z || !(1970..=2100).contains(&date.year) {
        return None;
    }
    let leap = |y: u16| y.is_multiple_of(4) && (!y.is_multiple_of(100) || y.is_multiple_of(400));
    let months = [
        31,
        28 + u64::from(leap(date.year)),
        31,
        30,
        31,
        30,
        31,
        31,
        30,
        31,
        30,
        31,
    ];
    let days = (1970..date.year)
        .map(|y| 365 + u64::from(leap(y)))
        .sum::<u64>()
        + months[..date.month as usize - 1].iter().sum::<u64>()
        + date.day as u64
        - 1;
    Some(days * 86400 + t.hour as u64 * 3600 + t.minute as u64 * 60 + t.second? as u64)
}
pub(super) fn now() -> Option<u64> {
    Some(SystemTime::now().duration_since(UNIX_EPOCH).ok()?.as_secs())
}
impl Session {
    pub fn start() -> Option<Self> {
        start_at(super::ORIGIN, std::env::consts::OS, now()?)
    }
    pub fn link(&self) -> Option<String> {
        self.link_at(now()?)
    }
    fn link_at(&self, time: u64) -> Option<String> {
        (time < self.expires).then(|| format!("{}/pair#{}", self.origin, self.reference))
    }
}
fn start_at(origin: &str, platform: &str, time: u64) -> Option<Session> {
    if !matches!(platform, "linux" | "windows") {
        return None;
    }
    let installation = uuid::Uuid::new_v4().to_string();
    let device_name = format!("{platform} PC {}", &installation[..6]);
    let mut bytes = Zeroizing::new([0u8; 32]);
    SystemRandom::new().fill(&mut *bytes).ok()?;
    let proof = Zeroizing::new(hex(&*bytes));
    let hash = hex(digest::digest(&digest::SHA256, proof.as_bytes()).as_ref());
    let body = serde_json::json!({"proofHash":hash,"deviceName":device_name,"platform":platform,"agentVersion":env!("CARGO_PKG_VERSION"),"installationId":installation});
    let reply = super::api(origin, "pairing/start", Some(&body.to_string()))?;
    let reference = reply["reference"].as_str()?;
    let phrase = reply["phrase"].as_str()?;
    let expires = timestamp(reply["expiresAt"].as_str()?)?;
    if !(1..=305).contains(&expires.saturating_sub(time))
        || reference.len() != 64
        || !reference
            .bytes()
            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
        || phrase.len() != 9
        || !phrase.bytes().enumerate().all(|(i, c)| {
            if i == 4 {
                c == b'-'
            } else {
                c.is_ascii_hexdigit() && !c.is_ascii_lowercase()
            }
        })
    {
        return None;
    }
    Some(Session {
        phrase: phrase.into(),
        device_name,
        origin: origin.into(),
        reference: reference.into(),
        proof,
        installation,
        expires,
    })
}
pub enum Outcome {
    Pending(Session),
    Approved(Identity),
    Denied,
    Failed,
}
pub struct Identity {
    pub workspace: u64,
    pub device: u64,
    pub installation: String,
    pub credential: Zeroizing<String>,
}
impl Session {
    pub fn redeem(self) -> Outcome {
        match now() {
            Some(t) => self.redeem_at(t),
            None => Outcome::Failed,
        }
    }
    fn redeem_at(self, time: u64) -> Outcome {
        if time >= self.expires {
            return Outcome::Failed;
        }
        let body = Zeroizing::new(format!(
            r#"{{"reference":"{}","proof":"{}"}}"#,
            self.reference,
            self.proof.as_str()
        ));
        let Some(mut reply) = super::api(&self.origin, "pairing/redeem", Some(&body)) else {
            return Outcome::Failed;
        };
        match reply["status"].as_str() {
            Some("pending") => Outcome::Pending(self),
            Some("denied") => Outcome::Denied,
            Some("approved") if reply["installationId"] == self.installation => {
                let Some(workspace @ 1..=9007199254740991) = reply["workspaceId"].as_u64() else {
                    return Outcome::Failed;
                };
                let Some(device @ 1..) = reply["deviceId"]
                    .as_str()
                    .filter(|s| s.bytes().all(|c| c.is_ascii_digit()))
                    .and_then(|s| s.parse::<u64>().ok())
                else {
                    return Outcome::Failed;
                };
                let serde_json::Value::String(token) = reply["agentCredential"].take() else {
                    return Outcome::Failed;
                };
                let credential = Zeroizing::new(token);
                if !credential.strip_prefix("pfai_dev_").is_some_and(|v| {
                    v.len() == 64
                        && v.bytes()
                            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
                }) {
                    return Outcome::Failed;
                }
                Outcome::Approved(Identity {
                    workspace,
                    device,
                    installation: self.installation,
                    credential,
                })
            }
            _ => Outcome::Failed,
        }
    }
}
#[cfg(target_os = "linux")]
pub(super) enum Step {
    Waiting(Session),
    Saved(u64, u64),
    Error(&'static str),
}
#[cfg(target_os = "linux")]
pub(super) fn connect(origin: &str, session: Option<Session>, time: u64) -> Step {
    use super::custody;
    match custody::load(origin) {
        Err(_) => return Step::Error("Unlock your login keyring, then try again."),
        Ok(Some(id)) => return Step::Saved(id.workspace, id.device),
        Ok(None) => {}
    }
    let Some(session) = session else {
        return start_at(origin, std::env::consts::OS, time)
            .map(Step::Waiting)
            .unwrap_or(Step::Error(
                "Could not start pairing. Check the server and retry later.",
            ));
    };
    if session.origin != origin || time >= session.expires {
        return Step::Error("Pairing expired. Connect again.");
    }
    match session.redeem_at(time) {
        Outcome::Pending(next) => Step::Waiting(next),
        Outcome::Approved(id) => match custody::save(origin, &id) {
            Ok(()) => Step::Saved(id.workspace, id.device),
            Err(_) => Step::Error(
                "Could not verify keyring storage. Revoke the new device in Devices before retrying.",
            ),
        },
        Outcome::Denied => Step::Error("Pairing declined."),
        Outcome::Failed => Step::Error("Pairing not confirmed. Check Devices before retrying."),
    }
}
#[cfg(test)]
mod tests {
    #[cfg(target_os = "linux")]
    #[test]
    #[ignore = "only via tests/keychain.sh"]
    fn isolated_keychain_connect() {
        if std::env::var("PFAI_DISPOSABLE_PHASE").unwrap() != "store" {
            return;
        }
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            let req = exchange(
                &listener,
                "start",
                json!({"reference":"a".repeat(64),"phrase":"123A-4BCD","expiresAt":"2027-01-02T00:04:59.000Z"}),
            );
            exchange(&listener, "redeem", json!({"status":"pending"}));
            exchange(
                &listener,
                "redeem",
                json!({"status":"approved","workspaceId":4,"deviceId":"3","installationId":req["installationId"],"agentCredential":format!("pfai_dev_{}","b".repeat(64))}),
            );
        });
        let Step::Waiting(session) = connect(&origin, None, NOW) else {
            panic!("no browser session")
        };
        let Step::Waiting(session) = connect(&origin, Some(session), NOW + 3) else {
            panic!("lost pending")
        };
        assert!(matches!(
            connect(&origin, Some(session), NOW + 6),
            Step::Saved(4, 3)
        ));
        server.join().unwrap();
        assert!(matches!(connect(&origin, None, NOW + 7), Step::Saved(4, 3)));
    }
    #[test]
    fn redemption_requires_matching_installation() {
        for matching in [true, false] {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let origin = format!("http://{}", listener.local_addr().unwrap());
            let server = std::thread::spawn(move || {
                let req = exchange(
                    &listener,
                    "start",
                    json!({"reference":"a".repeat(64),"phrase":"123A-4BCD","expiresAt":"2027-01-02T00:04:59.000Z"}),
                );
                let first = exchange(&listener, "redeem", json!({"status":"pending"}));
                let second = exchange(
                    &listener,
                    "redeem",
                    json!({"status":"approved","workspaceId":4,"deviceId":"3","installationId":if matching{req["installationId"].clone()}else{Value::Null},"agentCredential":format!("pfai_dev_{}","b".repeat(64))}),
                );
                assert!(first == second && first["reference"] == "a".repeat(64));
                assert!(
                    hex(digest::digest(
                        &digest::SHA256,
                        first["proof"].as_str().unwrap().as_bytes()
                    )
                    .as_ref())
                        == req["proofHash"]
                );
            });
            let session = start_at(&origin, "windows", NOW).unwrap();
            let Outcome::Pending(next) = session.redeem_at(NOW) else {
                panic!("pending session lost")
            };
            match next.redeem_at(NOW + 1) {
                Outcome::Approved(id) if matching => assert!(id.device == 3 && id.workspace == 4),
                Outcome::Failed if !matching => (),
                _ => panic!("incorrect installation binding"),
            }
            server.join().unwrap();
        }
    }
    use super::*;
    use serde_json::{Value, json};
    use std::{
        io::{BufRead, BufReader, Read, Write},
        net::TcpListener,
    };
    fn exchange(listener: &TcpListener, route: &str, reply: Value) -> Value {
        let (mut stream, _) = listener.accept().unwrap();
        let mut input = BufReader::new(&stream);
        let mut lines = input.by_ref().lines().map(Result::unwrap);
        assert!(
            lines
                .next()
                .unwrap()
                .starts_with(&format!("POST /api/v1/pairing/{route} HTTP/"))
        );
        let headers: Vec<_> = lines
            .take_while(|s| !s.is_empty())
            .map(|s| s.to_ascii_lowercase())
            .collect();
        assert!(
            headers
                .iter()
                .any(|s| s == "content-type: application/json")
        );
        let len = headers
            .iter()
            .find_map(|s| s.strip_prefix("content-length: "))
            .unwrap()
            .parse::<usize>()
            .unwrap();
        let mut buf = vec![0; len];
        input.read_exact(&mut buf).unwrap();
        let body = reply.to_string();
        write!(
            stream,
            "HTTP/1.1 201 Created\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        )
        .unwrap();
        serde_json::from_slice(&buf).unwrap()
    }
    const NOW: u64 = 1798848000;
    #[test]
    fn start_only_shares_digest_and_limits_link_lifetime() {
        for (expiry, valid) in [
            ("2027-01-02T00:04:59.000Z", true),
            ("2027-01-02T00:00:00.000Z", false),
            ("2027-01-02T01:00:00.000Z", false),
        ] {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let origin = format!("http://{}", listener.local_addr().unwrap());
            let server = std::thread::spawn(move || {
                exchange(
                    &listener,
                    "start",
                    json!({"reference":"a".repeat(64),"phrase":"123A-4BCD","expiresAt":expiry}),
                )
            });
            let result = start_at(&origin, "linux", NOW);
            assert_eq!(result.is_some(), valid);
            let req = server.join().unwrap();
            assert_eq!(req.as_object().unwrap().len(), 5);
            assert!(req.get("proof").is_none());
            assert_eq!(req["platform"], "linux");
            assert!(uuid::Uuid::parse_str(req["installationId"].as_str().unwrap()).is_ok());
            assert_eq!(req["proofHash"].as_str().unwrap().len(), 64);
            if let Some(session) = result {
                assert!(
                    session.link_at(NOW).unwrap() == format!("{origin}/pair#{}", "a".repeat(64))
                );
                assert!(session.phrase == "123A-4BCD");
                assert!(session.link_at(NOW + 300).is_none());
            }
        }
    }
}
