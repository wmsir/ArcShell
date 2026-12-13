use anyhow::{anyhow, Context, Result};
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

// ZMODEM protocol constants (Chuck Forsberg specification)
pub const ZPAD: u8 = b'*';
pub const ZDLE: u8 = 0x18; // CAN
pub const ZBIN: u8 = b'A';
pub const ZHEX: u8 = b'B';
pub const ZBIN32: u8 = b'C';

pub const ZRQINIT: u8 = 0;
pub const ZRINIT: u8 = 1;
pub const ZFILE: u8 = 4;
pub const ZSKIP: u8 = 5;
pub const ZNAK: u8 = 6;
pub const ZABORT: u8 = 7;
pub const ZFIN: u8 = 8;
pub const ZRPOS: u8 = 9;
pub const ZDATA: u8 = 10;
pub const ZEOF: u8 = 11;

pub const ZCRCE: u8 = b'h';
pub const ZCRCG: u8 = b'i';
pub const ZCRCQ: u8 = b'j';
pub const ZCRCW: u8 = b'k';

/// Standard ZMODEM cancel sequence (5x CAN + 5x BS) to cleanly recover a remote terminal.
pub const ZMODEM_ABORT_SEQ: &[u8] = b"\x18\x18\x18\x18\x18\x08\x08\x08\x08\x08";

/// Triggers detected in raw terminal streams for ZMODEM (`sz`/`rz`) and `trzsz`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TransferStreamTrigger {
    /// Remote invoked `sz <file>` (sent ZRQINIT `**\x18B00`) -> client should receive files.
    ZmodemReceive,
    /// Remote invoked `rz` (sent ZRINIT `**\x18B01`) -> client should prompt user & send files.
    ZmodemSend,
    /// Remote invoked `trzsz` send (`tsz`) -> client should receive.
    TrzszReceive,
    /// Remote invoked `trzsz` receive (`trz`) -> client should send.
    TrzszSend,
}

/// Scans a terminal data chunk for ZMODEM or trzsz initiation signatures.
pub fn detect_transfer_trigger(chunk: &[u8]) -> Option<TransferStreamTrigger> {
    if find_subslice(chunk, b"*\x18B00").is_some() {
        return Some(TransferStreamTrigger::ZmodemReceive);
    }
    if find_subslice(chunk, b"*\x18B01").is_some() {
        return Some(TransferStreamTrigger::ZmodemSend);
    }
    if find_subslice(chunk, b"::TRZSZ:TRANSFER:S:").is_some() {
        return Some(TransferStreamTrigger::TrzszReceive);
    }
    if find_subslice(chunk, b"::TRZSZ:TRANSFER:R:").is_some() {
        return Some(TransferStreamTrigger::TrzszSend);
    }
    None
}

fn find_subslice(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() || haystack.len() < needle.len() {
        return None;
    }
    haystack.windows(needle.len()).position(|w| w == needle)
}

/// XMODEM / CCITT CRC-16 (polynomial 0x1021, initial 0).
pub fn crc16_xmodem(data: &[u8]) -> u16 {
    let mut crc: u16 = 0;
    for &b in data {
        crc ^= (b as u16) << 8;
        for _ in 0..8 {
            if (crc & 0x8000) != 0 {
                crc = (crc << 1) ^ 0x1021;
            } else {
                crc <<= 1;
            }
        }
    }
    crc
}

/// IEEE 802.3 CRC-32 (used by ZMODEM ZBIN32 frames).
pub fn crc32_ieee(data: &[u8]) -> u32 {
    let mut crc: u32 = 0xFFFF_FFFF;
    for &b in data {
        crc ^= b as u32;
        for _ in 0..8 {
            if (crc & 1) != 0 {
                crc = (crc >> 1) ^ 0xEDB8_8320;
            } else {
                crc >>= 1;
            }
        }
    }
    !crc
}

fn needs_zdle_escape(b: u8) -> bool {
    matches!(b, ZDLE | 0x10 | 0x11 | 0x13 | 0x90 | 0x91 | 0x93)
}

pub fn zdle_encode(input: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(input.len() + input.len() / 8 + 8);
    for &b in input {
        if needs_zdle_escape(b) {
            out.push(ZDLE);
            out.push(b ^ 0x40);
        } else {
            out.push(b);
        }
    }
    out
}

pub fn zdle_decode(input: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(input.len());
    let mut i = 0;
    while i < input.len() {
        if input[i] == ZDLE && i + 1 < input.len() {
            let next = input[i + 1];
            if matches!(next, ZCRCE | ZCRCG | ZCRCQ | ZCRCW) {
                break;
            }
            out.push(next ^ 0x40);
            i += 2;
        } else {
            out.push(input[i]);
            i += 1;
        }
    }
    out
}

/// Builds a ZHEX header packet (`**\x18B<type><4-byte flags><crc16>\r\n`).
pub fn build_zhex_header(frame_type: u8, flags: [u8; 4]) -> Vec<u8> {
    let raw = [frame_type, flags[0], flags[1], flags[2], flags[3]];
    let crc = crc16_xmodem(&raw);
    let mut out = Vec::with_capacity(24);
    out.extend_from_slice(&[ZPAD, ZPAD, ZDLE, ZHEX]);
    for b in raw {
        out.extend_from_slice(format!("{b:02x}").as_bytes());
    }
    out.extend_from_slice(format!("{:02x}{:02x}", (crc >> 8) as u8, (crc & 0xff) as u8).as_bytes());
    out.extend_from_slice(b"\r\n");
    if frame_type != ZFIN && frame_type != ZABORT {
        out.push(0x11); // XON
    }
    out
}

/// Builds a ZBIN32 header packet (`*\x18C<zdle(type + flags + crc32)>`).
pub fn build_zbin32_header(frame_type: u8, flags: [u8; 4]) -> Vec<u8> {
    let raw = [frame_type, flags[0], flags[1], flags[2], flags[3]];
    let crc = crc32_ieee(&raw);
    let mut payload = Vec::with_capacity(9);
    payload.extend_from_slice(&raw);
    payload.extend_from_slice(&crc.to_le_bytes());
    let mut out = Vec::with_capacity(20);
    out.extend_from_slice(&[ZPAD, ZDLE, ZBIN32]);
    out.extend_from_slice(&zdle_encode(&payload));
    out
}

/// Builds a ZBIN32 data subpacket (`<zdle(data)><ZDLE><frame_end><zdle(crc32)>`).
pub fn build_zdata_subpacket_crc32(data: &[u8], frame_end: u8) -> Vec<u8> {
    let mut crc_input = Vec::with_capacity(data.len() + 1);
    crc_input.extend_from_slice(data);
    crc_input.push(frame_end);
    let crc = crc32_ieee(&crc_input);
    let mut out = Vec::with_capacity(data.len() + 16);
    out.extend_from_slice(&zdle_encode(data));
    out.push(ZDLE);
    out.push(frame_end);
    out.extend_from_slice(&zdle_encode(&crc.to_le_bytes()));
    out
}

/// Builds a ZHEX `ZRPOS` header telling remote `sz` to start/resume transmitting from `offset`.
pub fn build_zrpos_header(offset: u32) -> Vec<u8> {
    build_zhex_header(ZRPOS, offset.to_le_bytes())
}

/// Builds the complete ZMODEM byte stream to transmit a local file to a remote `rz` receiver.
pub fn build_zmodem_file_stream(local_path: &Path) -> Result<(String, u64, Vec<u8>)> {
    let meta = fs::metadata(local_path)
        .with_context(|| format!("failed reading local file metadata: {}", local_path.display()))?;
    if !meta.is_file() {
        return Err(anyhow!("ZMODEM send requires a regular file: {}", local_path.display()));
    }
    let file_size = meta.len();
    if file_size > u32::MAX as u64 {
        return Err(anyhow!(
            "ZMODEM protocol header offsets are limited to 4 GiB; use SFTP for files over 4 GiB ({file_size} bytes)"
        ));
    }
    let file_name = local_path
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or_else(|| anyhow!("invalid local filename"))?
        .to_string();

    let mut stream = Vec::with_capacity((file_size as usize).min(16 * 1024 * 1024) + 512);

    // 1. ZFILE header + filename/size subpacket
    stream.extend_from_slice(&build_zbin32_header(ZFILE, [0, 0, 0, 0]));
    let file_info = format!("{file_name}\0{file_size} 0 100644 0 1 {file_size}\0");
    stream.extend_from_slice(&build_zdata_subpacket_crc32(file_info.as_bytes(), ZCRCW));

    // 2. ZDATA header + chunked subpackets (4 KiB chunks)
    stream.extend_from_slice(&build_zbin32_header(ZDATA, [0, 0, 0, 0]));
    let mut f = File::open(local_path)
        .with_context(|| format!("failed opening local file: {}", local_path.display()))?;
    let mut buf = [0u8; 4096];
    let mut sent = 0u64;
    loop {
        let n = f.read(&mut buf)?;
        if n == 0 {
            break;
        }
        sent += n as u64;
        let end_marker = if sent >= file_size { ZCRCE } else { ZCRCG };
        stream.extend_from_slice(&build_zdata_subpacket_crc32(&buf[..n], end_marker));
    }
    if file_size == 0 {
        stream.extend_from_slice(&build_zdata_subpacket_crc32(&[], ZCRCE));
    }

    // 3. ZEOF header with final file offset + ZFIN
    let eof_flags = (file_size as u32).to_le_bytes();
    stream.extend_from_slice(&build_zbin32_header(ZEOF, eof_flags));
    stream.extend_from_slice(&build_zhex_header(ZFIN, [0, 0, 0, 0]));

    Ok((file_name, file_size, stream))
}

#[derive(Debug, Clone)]
pub struct ParsedZmodemHeader {
    pub frame_type: u8,
    pub flags: [u8; 4],
    pub is_crc32: bool,
    pub consumed: usize,
}

/// Parses a ZHEX, ZBIN, or ZBIN32 header starting at the beginning of `buf`.
pub fn parse_zmodem_header(buf: &[u8]) -> Option<ParsedZmodemHeader> {
    let start = find_subslice(buf, &[ZPAD, ZDLE])?;
    let kind = *buf.get(start + 2)?;
    match kind {
        ZHEX => {
            // 14 hex chars after *\x18B (5 bytes + 2 byte CRC-16)
            if buf.len() < start + 3 + 14 {
                return None;
            }
            let hex_slice = std::str::from_utf8(&buf[start + 3..start + 17]).ok()?;
            let mut bytes = [0u8; 7];
            for (i, slot) in bytes.iter_mut().enumerate() {
                *slot = u8::from_str_radix(&hex_slice[i * 2..i * 2 + 2], 16).ok()?;
            }
            let expected = crc16_xmodem(&bytes[..5]);
            let actual = ((bytes[5] as u16) << 8) | (bytes[6] as u16);
            if expected != actual {
                return None;
            }
            let mut end = start + 17;
            while end < buf.len() && matches!(buf[end], b'\r' | b'\n' | 0x11) {
                end += 1;
            }
            Some(ParsedZmodemHeader {
                frame_type: bytes[0],
                flags: [bytes[1], bytes[2], bytes[3], bytes[4]],
                is_crc32: false,
                consumed: end,
            })
        }
        ZBIN | ZBIN32 => {
            let need = if kind == ZBIN32 { 9 } else { 7 };
            let mut decoded = Vec::with_capacity(need);
            let mut i = start + 3;
            while decoded.len() < need {
                if i >= buf.len() {
                    return None;
                }
                if buf[i] == ZDLE {
                    if i + 1 >= buf.len() {
                        return None;
                    }
                    decoded.push(buf[i + 1] ^ 0x40);
                    i += 2;
                } else {
                    decoded.push(buf[i]);
                    i += 1;
                }
            }
            if kind == ZBIN32 {
                let expected = crc32_ieee(&decoded[..5]);
                let actual = u32::from_le_bytes([decoded[5], decoded[6], decoded[7], decoded[8]]);
                if expected != actual {
                    return None;
                }
            } else {
                let expected = crc16_xmodem(&decoded[..5]);
                let actual = ((decoded[5] as u16) << 8) | (decoded[6] as u16);
                if expected != actual {
                    return None;
                }
            }
            Some(ParsedZmodemHeader {
                frame_type: decoded[0],
                flags: [decoded[1], decoded[2], decoded[3], decoded[4]],
                is_crc32: kind == ZBIN32,
                consumed: i,
            })
        }
        _ => None,
    }
}

/// Parses one ZDLE-encoded subpacket starting at `buf[0]`, returning `(data, frame_end, consumed)`.
pub fn parse_zdata_subpacket(buf: &[u8], is_crc32: bool) -> Option<(Vec<u8>, u8, usize)> {
    let mut data = Vec::new();
    let mut i = 0;
    let frame_end;
    loop {
        if i >= buf.len() {
            return None;
        }
        if buf[i] == ZDLE {
            if i + 1 >= buf.len() {
                return None;
            }
            let next = buf[i + 1];
            if matches!(next, ZCRCE | ZCRCG | ZCRCQ | ZCRCW) {
                frame_end = next;
                i += 2;
                break;
            }
            data.push(next ^ 0x40);
            i += 2;
        } else {
            data.push(buf[i]);
            i += 1;
        }
    }

    let crc_len = if is_crc32 { 4 } else { 2 };
    let mut crc_bytes = Vec::with_capacity(crc_len);
    while crc_bytes.len() < crc_len {
        if i >= buf.len() {
            return None;
        }
        if buf[i] == ZDLE {
            if i + 1 >= buf.len() {
                return None;
            }
            crc_bytes.push(buf[i + 1] ^ 0x40);
            i += 2;
        } else {
            crc_bytes.push(buf[i]);
            i += 1;
        }
    }

    let mut check_input = Vec::with_capacity(data.len() + 1);
    check_input.extend_from_slice(&data);
    check_input.push(frame_end);
    if is_crc32 {
        let expected = crc32_ieee(&check_input);
        let actual = u32::from_le_bytes([crc_bytes[0], crc_bytes[1], crc_bytes[2], crc_bytes[3]]);
        if expected != actual {
            return None;
        }
    } else {
        let expected = crc16_xmodem(&check_input);
        let actual = ((crc_bytes[0] as u16) << 8) | (crc_bytes[1] as u16);
        if expected != actual {
            return None;
        }
    }

    Some((data, frame_end, i))
}

/// Sanitizes an incoming ZMODEM filename to prevent path traversal into parent directories.
pub fn sanitize_zmodem_filename(raw_info: &[u8]) -> (String, Option<u64>) {
    let nul_pos = raw_info.iter().position(|&b| b == 0).unwrap_or(raw_info.len());
    let name_raw = String::from_utf8_lossy(&raw_info[..nul_pos]).to_string();
    let base = Path::new(&name_raw)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("zmodem_download.bin");
    let clean: String = base
        .chars()
        .map(|c| {
            if matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') || c.is_control() {
                '_'
            } else {
                c
            }
        })
        .collect();
    let final_name = if clean.is_empty() || clean == "." || clean == ".." {
        "zmodem_download.bin".to_string()
    } else {
        clean
    };
    let size = if nul_pos + 1 < raw_info.len() {
        let meta_str = String::from_utf8_lossy(&raw_info[nul_pos + 1..]);
        meta_str
            .split_whitespace()
            .next()
            .and_then(|tok| tok.parse::<u64>().ok())
    } else {
        None
    };
    (final_name, size)
}

/// Extracts a ZMODEM-received file from a captured byte stream into `download_dir`.
/// Returns `(saved_path, bytes_written)` when a complete file is decoded.
pub fn extract_zmodem_file_to_dir(
    stream: &[u8],
    download_dir: &Path,
) -> Result<Vec<(PathBuf, u64)>> {
    fs::create_dir_all(download_dir)?;
    let mut pos = 0usize;
    let mut saved: Vec<(PathBuf, u64)> = Vec::new();
    let mut current_file: Option<(PathBuf, File, u64)> = None;

    while pos < stream.len() {
        let Some(hdr) = parse_zmodem_header(&stream[pos..]) else {
            break;
        };
        pos += hdr.consumed;
        match hdr.frame_type {
            ZFILE => {
                if let Some((info, _, used)) = parse_zdata_subpacket(&stream[pos..], hdr.is_crc32) {
                    pos += used;
                    let (fname, _) = sanitize_zmodem_filename(&info);
                    let target = download_dir.join(&fname);
                    let f = File::create(&target)?;
                    current_file = Some((target, f, 0));
                }
            }
            ZDATA => {
                while pos < stream.len() {
                    let Some((chunk, end_marker, used)) =
                        parse_zdata_subpacket(&stream[pos..], hdr.is_crc32)
                    else {
                        break;
                    };
                    pos += used;
                    if let Some((_, ref mut f, ref mut written)) = current_file {
                        f.write_all(&chunk)?;
                        *written += chunk.len() as u64;
                    }
                    if end_marker == ZCRCE || end_marker == ZCRCW {
                        break;
                    }
                }
            }
            ZEOF => {
                if let Some((path, mut f, written)) = current_file.take() {
                    let _ = f.flush();
                    saved.push((path, written));
                }
            }
            ZFIN => break,
            _ => {}
        }
    }

    Ok(saved)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_zmodem_and_trzsz_triggers() {
        assert_eq!(
            detect_transfer_trigger(b"rz waiting to receive.**\x18B0100000023be50\r\n"),
            Some(TransferStreamTrigger::ZmodemSend)
        );
        assert_eq!(
            detect_transfer_trigger(b"**\x18B00000000000000\r\n"),
            Some(TransferStreamTrigger::ZmodemReceive)
        );
        assert_eq!(
            detect_transfer_trigger(b"\x1b7\x07::TRZSZ:TRANSFER:S:1.1.0:12345\r\n"),
            Some(TransferStreamTrigger::TrzszReceive)
        );
        assert_eq!(
            detect_transfer_trigger(b"\x1b7\x07::TRZSZ:TRANSFER:R:1.1.0:12345\r\n"),
            Some(TransferStreamTrigger::TrzszSend)
        );
        assert_eq!(detect_transfer_trigger(b"normal shell prompt$ "), None);
    }

    #[test]
    fn zhex_header_and_file_stream_round_trip() {
        let zrinit = build_zhex_header(ZRINIT, [0, 0, 0, 0x23]);
        let parsed = parse_zmodem_header(&zrinit).expect("valid ZHEX header");
        assert_eq!(parsed.frame_type, ZRINIT);
        assert_eq!(parsed.flags, [0, 0, 0, 0x23]);

        let tmp = std::env::temp_dir().join(format!("arcshell_zmodem_{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();
        let src = tmp.join("switch-backup.cfg");
        let content = b"sysname CoreSwitch-01\r\n\x18\x11\x13binary-control-bytes!\r\n";
        fs::write(&src, content).unwrap();

        let (name, size, wire) = build_zmodem_file_stream(&src).unwrap();
        assert_eq!(name, "switch-backup.cfg");
        assert_eq!(size, content.len() as u64);

        let out_dir = tmp.join("downloads");
        let extracted = extract_zmodem_file_to_dir(&wire, &out_dir).unwrap();
        assert_eq!(extracted.len(), 1);
        assert_eq!(extracted[0].1, content.len() as u64);
        assert_eq!(fs::read(&extracted[0].0).unwrap(), content);

        let _ = fs::remove_dir_all(tmp);
    }

    #[test]
    fn sanitizes_malicious_zmodem_filename() {
        let (name, size) = sanitize_zmodem_filename(b"../../etc/passwd\x001234 0\0");
        assert_eq!(name, "passwd");
        assert_eq!(size, Some(1234));
    }
}
