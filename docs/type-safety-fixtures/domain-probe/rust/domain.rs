pub struct Revision(String);
impl Revision {
    pub fn parse(raw: &str) -> Result<Self, &'static str> {
        if raw.as_bytes().first().is_some_and(|c| matches!(c, b'1'..=b'9')) &&
            raw.bytes().all(|b| b.is_ascii_digit()) {
            Ok(Self(raw.to_owned()))
        } else {
            Err("bad revision")
        }
    }
}
pub struct CatalogLabel(String);
impl CatalogLabel {
    pub fn parse(raw: &str) -> Result<Self, &'static str> {
        if raw.split('.').count() == 4 &&
            raw.split('.').all(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit())) {
            Ok(Self(raw.to_owned()))
        } else {
            Err("bad label")
        }
    }
    pub fn label(&self) -> &str { &self.0 }
}
pub struct Managed(&'static str);
pub struct Observed;
impl Managed {
    pub fn snapshot() -> Self { Self("snapshot") }
}
pub fn locate(revision: Revision, capability: Managed) -> String {
    format!("{}:{}", capability.0, revision.0)
}

pub enum Provider { Snapshot, System }
pub fn describe(provider: Provider) -> &'static str {
    match provider {
        Provider::Snapshot => "managed",
        Provider::System => "observed",
    }
}
