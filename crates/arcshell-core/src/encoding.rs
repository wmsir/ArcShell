use encoding_rs::{Encoding, BIG5, GB18030, GBK, UTF_8};

/// Resolves a user-facing encoding label into an `encoding_rs::Encoding`.
pub fn resolve_encoding(label: Option<&str>) -> &'static Encoding {
    let norm = label
        .map(str::trim)
        .unwrap_or("")
        .to_ascii_lowercase();
    match norm.as_str() {
        "gbk" | "cp936" | "gb2312" => GBK,
        "gb18030" => GB18030,
        "big5" | "cp950" | "big5-hkscs" => BIG5,
        "" | "utf-8" | "utf8" => UTF_8,
        other => Encoding::for_label(other.as_bytes()).unwrap_or(UTF_8),
    }
}

/// Encodes UTF-8 terminal input text into raw bytes for the target session encoding.
pub fn encode_text_for_terminal(text: &str, encoding: Option<&str>) -> Vec<u8> {
    let enc = resolve_encoding(encoding);
    if std::ptr::eq(enc, UTF_8) {
        return text.as_bytes().to_vec();
    }
    let (cow, _, _) = enc.encode(text);
    cow.into_owned()
}

/// Decodes raw bytes using the requested encoding (with UTF-8 fallback when unspecified).
pub fn decode_bytes_with_encoding(bytes: &[u8], encoding: Option<&str>) -> String {
    let enc = resolve_encoding(encoding);
    if std::ptr::eq(enc, UTF_8) {
        return String::from_utf8_lossy(bytes).into_owned();
    }
    let (cow, _, _) = enc.decode(bytes);
    cow.into_owned()
}

/// Smart text decoding for SFTP remote text files: tries strict UTF-8 first,
/// then falls back to the specified host encoding (or GB18030 when invalid UTF-8 is detected).
pub fn decode_remote_text(bytes: &[u8], preferred_encoding: Option<&str>) -> String {
    if let Some(label) = preferred_encoding.map(str::trim).filter(|s| !s.is_empty()) {
        let enc = resolve_encoding(Some(label));
        if !std::ptr::eq(enc, UTF_8) {
            let (cow, _, _) = enc.decode(bytes);
            return cow.into_owned();
        }
    }
    if let Ok(s) = std::str::from_utf8(bytes) {
        return s.to_string();
    }
    let (cow, _, _) = GB18030.decode(bytes);
    cow.into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gbk_gb18030_big5_round_trip() {
        let sample = "华为交换机配置 display current-configuration";
        let gbk_bytes = encode_text_for_terminal(sample, Some("gbk"));
        assert_ne!(gbk_bytes, sample.as_bytes());
        assert_eq!(decode_bytes_with_encoding(&gbk_bytes, Some("gbk")), sample);
        assert_eq!(decode_remote_text(&gbk_bytes, None), sample);

        let trad = "繁體中文測試";
        let big5_bytes = encode_text_for_terminal(trad, Some("big5"));
        assert_eq!(decode_bytes_with_encoding(&big5_bytes, Some("big5")), trad);
    }
}
