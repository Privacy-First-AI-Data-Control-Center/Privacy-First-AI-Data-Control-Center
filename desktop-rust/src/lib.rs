pub mod native;
use serde_json::{Value, json};

pub fn change(
    current: &Value,
    tool: Option<&str>,
    mode: Option<&str>,
    minutes: Option<u16>,
) -> Option<Value> {
    let revision = current["revision"]
        .as_u64()
        .filter(|n| *n <= 9_007_199_254_740_991)?;
    let rank = |m: &str| {
        ["normal", "moderate", "strict"]
            .iter()
            .position(|s| *s == m)
    };
    let base = rank(current["minimum"].as_str()?)?;
    let minimum = match tool {
        None => base,
        Some(t @ ("codex" | "antigravity" | "gemini-cli" | "cursor" | "claude-code")) => {
            rank(current["floors"][t].as_str()?)?.max(base)
        }
        _ => return None,
    };
    if !matches!(minutes, None | Some(15 | 60 | 480)) || (mode.is_none() && minutes.is_some()) {
        return None;
    }
    if let Some(m) = mode
        && rank(m)? < minimum
    {
        return None;
    }
    Some(json!({"revision":revision,"tool":tool,"mode":mode,"minutes":minutes}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn device_scope_and_minimum() {
        let state = json!({"revision":7,"minimum":"normal","floors":{"codex":"moderate"}});
        assert_eq!(
            change(&state, Some("codex"), Some("strict"), Some(60)),
            Some(json!({"revision":7,"tool":"codex","mode":"strict","minutes":60}))
        );
        assert!(change(&state, Some("codex"), Some("normal"), None).is_none());
        assert!(change(&state, Some("unknown"), Some("strict"), None).is_none());
        assert!(change(&state, None, Some("strict"), Some(30)).is_none());
        assert!(change(&state, None, Some("off"), None).is_none());
        assert!(change(&state, None, None, None).is_some());
        assert!(change(&Value::Null, None, None, None).is_none());
    }
}
