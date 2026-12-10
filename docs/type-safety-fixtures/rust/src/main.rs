use serde::de::{self, Deserialize, Deserializer, MapAccess, SeqAccess, Visitor};
use serde_json::{Map, Value};
use std::{fmt,fs};

struct Unique(Value);
struct UniqueVisitor;
impl<'de> Deserialize<'de> for Unique {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> { d.deserialize_any(UniqueVisitor).map(Unique) }
}
impl<'de> Visitor<'de> for UniqueVisitor {
    type Value = Value;
    fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result { write!(f, "JSON with unique member names") }
    fn visit_map<A: MapAccess<'de>>(self, mut a: A) -> Result<Value, A::Error> {
        let mut m = Map::new();
        while let Some(key) = a.next_key::<String>()? {
            if m.contains_key(&key) { return Err(de::Error::custom("duplicate-member")); }
            m.insert(key, a.next_value::<Unique>()?.0);
        }
        Ok(Value::Object(m))
    }
    fn visit_seq<A: SeqAccess<'de>>(self, mut a: A) -> Result<Value, A::Error> {
        let mut v = Vec::new();
        while let Some(item) = a.next_element::<Unique>()? { v.push(item.0); }
        Ok(Value::Array(v))
    }
    fn visit_bool<E: de::Error>(self, v: bool) -> Result<Value,E> { Ok(v.into()) }
    fn visit_i64<E: de::Error>(self, v: i64) -> Result<Value,E> { Ok(v.into()) }
    fn visit_u64<E: de::Error>(self, v: u64) -> Result<Value,E> { Ok(v.into()) }
    fn visit_f64<E: de::Error>(self, v: f64) -> Result<Value,E> { Ok(v.into()) }
    fn visit_str<E: de::Error>(self, v: &str) -> Result<Value,E> { Ok(v.into()) }
    fn visit_unit<E: de::Error>(self) -> Result<Value,E> { Ok(Value::Null) }
}
fn checked(raw:&str) -> (String,String) {
    let doc: Unique = match serde_json::from_str(raw) {
        Ok(x) => x, Err(e) => return ("invalid-registry".into(),if e.to_string().contains("duplicate-member") {"duplicate-member"} else {"malformed-json"}.into()),
    };
    let Some(row) = doc.0["108.0.5306.0"].as_object() else { return ("invalid-registry".into(), "missing-record".into()); };
    if row.keys().any(|k| k!="revision" && k.eq_ignore_ascii_case("revision")) {
        return ("invalid-registry".into(),"required-field-spelling".into());
    }
    match row.get("revision").and_then(Value::as_str) {
        Some(v) if !v.is_empty() => ("exact".into(),v.into()),
        _ => ("invalid-registry".into(),"required-field-spelling".into()),
    }
}
fn main() {
    let suite:Value=serde_json::from_str(&fs::read_to_string("../registry-parser-parity.json").unwrap()).unwrap();
    for c in suite["fixtures"].as_array().unwrap() {
        let raw=c["registry"].as_str().unwrap();
        let normal:Value=serde_json::from_str(raw).unwrap();
        let (kind,detail)=checked(raw);
        let expected=&c["want"];
        println!("{}: generic={} checked={}/{}", c["id"], normal["108.0.5306.0"]["revision"],kind,detail);
        assert_eq!(kind,expected["kind"].as_str().unwrap());
        let field=if kind=="exact" {"revision"} else {"reason"};
        assert_eq!(detail,expected[field].as_str().unwrap());
    }
}
