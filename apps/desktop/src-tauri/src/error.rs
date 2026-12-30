use regex::Regex;
use serde::{Serialize, Serializer};
use std::sync::LazyLock;

pub fn redact_secrets(input: &str) -> String {
    static BEARER: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)\bbearer\s+\S+").unwrap());
    static TOKEN: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)[a-f0-9]{64}").unwrap());
    TOKEN
        .replace_all(
            &BEARER.replace_all(input, "Bearer [REDACTED]"),
            "[REDACTED]",
        )
        .into_owned()
}

#[derive(Debug, Clone, thiserror::Error)]
#[error("{code}: {message}")]
pub struct DesktopError {
    pub code: &'static str,
    message: String,
    pub retryable: bool,
    details: Option<String>,
}

#[derive(Serialize)]
pub struct DesktopErrorPayload {
    code: String,
    message: String,
    retryable: bool,
    details: Option<String>,
}

impl Serialize for DesktopError {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        DesktopErrorPayload {
            code: redact_secrets(self.code),
            message: redact_secrets(&self.message),
            retryable: self.retryable,
            details: self.details.as_deref().map(redact_secrets),
        }
        .serialize(s)
    }
}

macro_rules! codes {
    ($($name:ident => $retry:literal),* $(,)?) => {$(
        pub fn $name(message: impl AsRef<str>) -> Self {
            Self {
                code: concat!("desktop.", stringify!($name)),
                message: redact_secrets(message.as_ref()),
                retryable: $retry,
                details: None,
            }
        }
    )*}
}

impl DesktopError {
    codes! {
        team_enforced => false,
        invalid_service_config => false,
        local_workbench_disabled => false,
        non_loopback_config => false,
        sidecar_missing => false,
        discovery_invalid => false,
        discovery_oversized => false,
        sidecar_start_timeout => true,
        sidecar_exited => true,
        invalid_request => false,
        io => true,
        unavailable => true,
        busy => true,
        cancelled => false,
    }

    pub fn details(mut self, value: impl AsRef<str>) -> Self {
        self.details = Some(redact_secrets(value.as_ref()));
        self
    }
}

impl From<std::io::Error> for DesktopError {
    fn from(err: std::io::Error) -> Self {
        Self::io(err.to_string())
    }
}
pub type DesktopResult<T> = Result<T, DesktopError>;

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn secrets() {
        let token = "aC".repeat(32);
        let text = format!("ws_9f86d081884c7d65 git 1234567 bEaReR ab.cd-1\n{token}");
        assert_eq!(
            redact_secrets(&text),
            "ws_9f86d081884c7d65 git 1234567 Bearer [REDACTED]\n[REDACTED]"
        );
        let err =
            DesktopError::invalid_request(format!("Bearer secret {token}")).details(token.clone());
        let v = serde_json::to_value(&err).unwrap();
        assert_eq!(
            v,
            serde_json::json!({
                "code": "desktop.invalid_request",
                "message": "Bearer [REDACTED] [REDACTED]",
                "retryable": false,
                "details": "[REDACTED]"
            })
        );
        assert!(!format!("{err:?}").contains(&token));
    }
    #[test]
    fn codes() {
        macro_rules! check {
            ($($name:ident),*) => {$(
                assert_eq!(DesktopError::$name("msg").code, concat!("desktop.", stringify!($name)));
            )*};
        }
        check!(
            team_enforced,
            invalid_service_config,
            local_workbench_disabled,
            non_loopback_config,
            sidecar_missing,
            discovery_invalid,
            discovery_oversized,
            sidecar_start_timeout,
            sidecar_exited,
            invalid_request
        );
    }
}
