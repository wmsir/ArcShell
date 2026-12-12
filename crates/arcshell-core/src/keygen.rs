use crate::models::{GenerateKeyRequest, SshKeyInfo};
use crate::ssh::SshManager;
use crate::storage::{strip_win_verbatim, write_atomic_bytes};
use anyhow::{anyhow, Context, Result};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use rand::RngCore as _;
use russh::keys::ssh_key::private::{KeypairData, RsaKeypair};
use russh::keys::ssh_key::rand_core::{Infallible, TryCryptoRng, TryRng};
use russh::keys::ssh_key::{Algorithm, EcdsaCurve, HashAlg, LineEnding, PrivateKey, PublicKey};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;
use zeroize::Zeroizing;

struct Rand010OsRng;

impl TryRng for Rand010OsRng {
    type Error = Infallible;

    fn try_next_u32(&mut self) -> std::result::Result<u32, Self::Error> {
        Ok(rand::rngs::OsRng.next_u32())
    }

    fn try_next_u64(&mut self) -> std::result::Result<u64, Self::Error> {
        Ok(rand::rngs::OsRng.next_u64())
    }

    fn try_fill_bytes(&mut self, dst: &mut [u8]) -> std::result::Result<(), Self::Error> {
        rand::rngs::OsRng.fill_bytes(dst);
        Ok(())
    }
}

impl TryCryptoRng for Rand010OsRng {}

fn managed_keys_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("keys")
}

fn user_ssh_dir() -> Option<PathBuf> {
    dirs::home_dir().map(|h| h.join(".ssh"))
}

fn ensure_secure_dir(dir: &Path) -> Result<()> {
    fs::create_dir_all(dir)
        .with_context(|| format!("failed creating SSH key directory {}", dir.display()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(dir, fs::Permissions::from_mode(0o700));
    }
    Ok(())
}

fn pub_path_for(priv_path: &Path) -> PathBuf {
    PathBuf::from(format!("{}.pub", priv_path.display()))
}

fn validate_key_name(raw: &str) -> Result<String> {
    let name = raw.trim();
    if name.is_empty() {
        return Err(anyhow!("key name cannot be empty"));
    }
    if name.len() > 64 {
        return Err(anyhow!("key name must be at most 64 characters"));
    }
    if name == "." || name == ".." || name.contains("..") {
        return Err(anyhow!("invalid key name '{name}'"));
    }
    if !name
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.')
    {
        return Err(anyhow!(
            "key name may only contain ASCII letters, digits, '.', '-', and '_'"
        ));
    }
    let lower = name.to_ascii_lowercase();
    if matches!(
        lower.as_str(),
        "config" | "known_hosts" | "known_hosts.old" | "authorized_keys" | "authorized_keys2"
    ) {
        return Err(anyhow!("reserved SSH filename '{name}' cannot be used"));
    }
    Ok(name.to_string())
}

pub fn list_ssh_keys(data_dir: &Path) -> Result<Vec<SshKeyInfo>> {
    let managed_dir = managed_keys_dir(data_dir);
    let ssh_dir = user_ssh_dir();
    list_ssh_keys_in_dirs(&managed_dir, ssh_dir.as_deref())
}

pub fn list_ssh_keys_in_dirs(managed_dir: &Path, ssh_dir: Option<&Path>) -> Result<Vec<SshKeyInfo>> {
    let mut keys = Vec::new();
    collect_keys_from_dir(managed_dir, true, &mut keys);
    if let Some(ssh) = ssh_dir {
        if ssh != managed_dir {
            collect_keys_from_dir(ssh, false, &mut keys);
        }
    }
    keys.sort_by(|a, b| {
        b.managed
            .cmp(&a.managed)
            .then_with(|| b.created_at.cmp(&a.created_at))
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    Ok(keys)
}

fn should_skip_filename(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.starts_with('.')
        || lower.ends_with(".pub")
        || lower.ends_with(".tmp")
        || lower.ends_with(".bak")
        || lower.ends_with(".old")
        || matches!(
            lower.as_str(),
            "config"
                | "known_hosts"
                | "authorized_keys"
                | "authorized_keys2"
                | "environment"
                | "rc"
        )
}

fn collect_keys_from_dir(dir: &Path, managed: bool, out: &mut Vec<SshKeyInfo>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = entry.metadata() else { continue };
        if !meta.is_file() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        if should_skip_filename(&name) {
            continue;
        }
        if let Some(info) = inspect_key_file(&path, &name, &meta, managed) {
            out.push(info);
        }
    }
}

fn inspect_key_file(
    priv_path: &Path,
    name: &str,
    meta: &fs::Metadata,
    managed: bool,
) -> Option<SshKeyInfo> {
    let raw = Zeroizing::new(fs::read_to_string(priv_path).ok()?);
    if !raw.contains("BEGIN ") || !raw.contains("PRIVATE KEY") {
        return None;
    }

    let pub_path = pub_path_for(priv_path);
    let created_at = meta
        .created()
        .or_else(|_| meta.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);

    let clean_priv = strip_win_verbatim(&priv_path.to_string_lossy());
    let clean_pub = if pub_path.exists() {
        strip_win_verbatim(&pub_path.to_string_lossy())
    } else {
        String::new()
    };

    if let Ok(pk) = PrivateKey::from_openssh(raw.as_bytes()) {
        let encrypted = pk.is_encrypted();
        let algorithm = pk.algorithm().as_str().to_string();
        let fingerprint = pk.fingerprint(HashAlg::Sha256).to_string();
        let public_key = if pub_path.exists() {
            fs::read_to_string(&pub_path)
                .ok()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| pk.public_key().to_openssh().unwrap_or_default())
        } else {
            pk.public_key().to_openssh().unwrap_or_default()
        };
        return Some(SshKeyInfo {
            id: clean_priv.clone(),
            name: name.to_string(),
            path: clean_priv,
            public_key_path: clean_pub,
            algorithm,
            fingerprint,
            public_key,
            encrypted,
            managed,
            created_at,
        });
    }

    // Fallback for legacy PEM keys paired with a `.pub` file
    if pub_path.exists() {
        if let Ok(pub_text) = fs::read_to_string(&pub_path) {
            let trimmed_pub = pub_text.trim();
            if let Ok(pub_key) = PublicKey::from_openssh(trimmed_pub) {
                let encrypted = raw.contains("ENCRYPTED");
                return Some(SshKeyInfo {
                    id: clean_priv.clone(),
                    name: name.to_string(),
                    path: clean_priv,
                    public_key_path: clean_pub,
                    algorithm: pub_key.algorithm().as_str().to_string(),
                    fingerprint: pub_key.fingerprint(HashAlg::Sha256).to_string(),
                    public_key: trimmed_pub.to_string(),
                    encrypted,
                    managed,
                    created_at,
                });
            }
        }
    }

    None
}

pub fn generate_ssh_key(data_dir: &Path, req: GenerateKeyRequest) -> Result<SshKeyInfo> {
    let (target_dir, managed) = if req.save_to_ssh_dir.unwrap_or(false) {
        if let Some(ssh) = user_ssh_dir() {
            (ssh, false)
        } else {
            (managed_keys_dir(data_dir), true)
        }
    } else {
        (managed_keys_dir(data_dir), true)
    };
    generate_ssh_key_in_dir(&target_dir, managed, req)
}

pub fn generate_ssh_key_in_dir(
    target_dir: &Path,
    managed: bool,
    req: GenerateKeyRequest,
) -> Result<SshKeyInfo> {
    let name = validate_key_name(&req.name)?;
    ensure_secure_dir(target_dir)?;

    let priv_path = target_dir.join(&name);
    let pub_path = pub_path_for(&priv_path);
    if priv_path.exists() || pub_path.exists() {
        return Err(anyhow!(
            "key '{}' already exists at {}",
            name,
            priv_path.display()
        ));
    }

    let comment = req
        .comment
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&name)
        .to_string();

    let mut rng = Rand010OsRng;
    let mut private_key = match req.algorithm.trim().to_ascii_lowercase().as_str() {
        "ed25519" => {
            let mut pk = PrivateKey::random(&mut rng, Algorithm::Ed25519)
                .map_err(|e| anyhow!("failed generating Ed25519 key: {e}"))?;
            pk.set_comment(comment);
            pk
        }
        "ecdsa-p256" | "ecdsa256" | "ecdsa" => {
            let mut pk = PrivateKey::random(
                &mut rng,
                Algorithm::Ecdsa {
                    curve: EcdsaCurve::NistP256,
                },
            )
            .map_err(|e| anyhow!("failed generating ECDSA P-256 key: {e}"))?;
            pk.set_comment(comment);
            pk
        }
        "ecdsa-p384" | "ecdsa384" => {
            let mut pk = PrivateKey::random(
                &mut rng,
                Algorithm::Ecdsa {
                    curve: EcdsaCurve::NistP384,
                },
            )
            .map_err(|e| anyhow!("failed generating ECDSA P-384 key: {e}"))?;
            pk.set_comment(comment);
            pk
        }
        "rsa2048" => {
            let rsa = RsaKeypair::random(&mut rng, 2048)
                .map_err(|e| anyhow!("failed generating RSA-2048 key: {e}"))?;
            PrivateKey::new(KeypairData::from(rsa), comment)
                .map_err(|e| anyhow!("failed building RSA-2048 PrivateKey: {e}"))?
        }
        "rsa4096" => {
            let rsa = RsaKeypair::random(&mut rng, 4096)
                .map_err(|e| anyhow!("failed generating RSA-4096 key: {e}"))?;
            PrivateKey::new(KeypairData::from(rsa), comment)
                .map_err(|e| anyhow!("failed building RSA-4096 PrivateKey: {e}"))?
        }
        other => {
            return Err(anyhow!(
                "unsupported key algorithm '{other}': expected ed25519, ecdsa-p256, ecdsa-p384, rsa2048, or rsa4096"
            ))
        }
    };

    if let Some(pass) = req.passphrase.as_deref().filter(|s| !s.is_empty()) {
        private_key = private_key
            .encrypt(&mut rng, pass.as_bytes())
            .map_err(|e| anyhow!("failed encrypting private key: {e}"))?;
    }

    let pem = private_key
        .to_openssh(LineEnding::LF)
        .map_err(|e| anyhow!("failed encoding OpenSSH private key: {e}"))?;
    let pub_line = private_key
        .public_key()
        .to_openssh()
        .map_err(|e| anyhow!("failed encoding OpenSSH public key: {e}"))?;
    let pub_file_content = format!("{pub_line}\n");

    write_atomic_bytes(&priv_path, pem.as_bytes(), true)?;
    if let Err(e) = write_atomic_bytes(&pub_path, pub_file_content.as_bytes(), false) {
        let _ = fs::remove_file(&priv_path);
        return Err(e);
    }

    let clean_priv = strip_win_verbatim(&priv_path.to_string_lossy());
    let clean_pub = strip_win_verbatim(&pub_path.to_string_lossy());
    Ok(SshKeyInfo {
        id: clean_priv.clone(),
        name,
        path: clean_priv,
        public_key_path: clean_pub,
        algorithm: private_key.algorithm().as_str().to_string(),
        fingerprint: private_key.fingerprint(HashAlg::Sha256).to_string(),
        public_key: pub_line,
        encrypted: private_key.is_encrypted(),
        managed,
        created_at: chrono::Utc::now().timestamp(),
    })
}

pub fn delete_ssh_key(data_dir: &Path, path: &str) -> Result<()> {
    let managed_dir = managed_keys_dir(data_dir);
    let ssh_dir = user_ssh_dir();
    let mut allowed_roots = vec![managed_dir];
    if let Some(ssh) = ssh_dir {
        allowed_roots.push(ssh);
    }
    delete_ssh_key_within_roots(path, &allowed_roots)
}

pub fn delete_ssh_key_within_roots(path: &str, allowed_roots: &[PathBuf]) -> Result<()> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err(anyhow!("key path cannot be empty"));
    }
    let target = PathBuf::from(trimmed);
    let canon_target = fs::canonicalize(&target)
        .with_context(|| format!("SSH key not found at {}", target.display()))?;
    let meta = fs::metadata(&canon_target)?;
    if !meta.is_file() {
        return Err(anyhow!("refusing to delete non-file SSH key path"));
    }

    let file_name = canon_target
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if matches!(
        file_name.as_str(),
        "config" | "known_hosts" | "known_hosts.old" | "authorized_keys" | "authorized_keys2"
    ) {
        return Err(anyhow!("refusing to delete protected SSH file '{file_name}'"));
    }

    let matched_root = allowed_roots.iter().find_map(|root| {
        let canon_root = fs::canonicalize(root).ok()?;
        if canon_target != canon_root && canon_target.starts_with(&canon_root) {
            Some(canon_root)
        } else {
            None
        }
    });
    let Some(canon_root) = matched_root else {
        return Err(anyhow!(
            "refusing to delete key outside managed keys or ~/.ssh directory"
        ));
    };

    fs::remove_file(&canon_target)
        .with_context(|| format!("failed deleting SSH key {}", canon_target.display()))?;

    let pub_candidate = pub_path_for(&canon_target);
    if pub_candidate.exists() {
        if let Ok(canon_pub) = fs::canonicalize(&pub_candidate) {
            if canon_pub.starts_with(&canon_root) && canon_pub.is_file() {
                let _ = fs::remove_file(&canon_pub);
            }
        }
    }

    Ok(())
}

pub fn validate_openssh_public_key(public_key: &str) -> Result<String> {
    let trimmed = public_key.trim();
    if trimmed.is_empty() {
        return Err(anyhow!("public key cannot be empty"));
    }
    if trimmed.contains('\n') || trimmed.contains('\r') || trimmed.contains('\0') {
        return Err(anyhow!("public key must be a single line"));
    }
    let has_allowed_prefix = trimmed.starts_with("ssh-ed25519 ")
        || trimmed.starts_with("ssh-rsa ")
        || trimmed.starts_with("ecdsa-sha2-");
    if !has_allowed_prefix {
        return Err(anyhow!(
            "public key must start with 'ssh-ed25519 ', 'ssh-rsa ', or 'ecdsa-sha2-'"
        ));
    }
    PublicKey::from_openssh(trimmed).context("invalid OpenSSH public key format")?;
    Ok(trimmed.to_string())
}

pub fn build_deploy_ssh_key_command(public_key: &str) -> Result<String> {
    let validated = validate_openssh_public_key(public_key)?;
    let b64 = B64.encode(validated.as_bytes());
    Ok(format!(
        "sh -c 'mkdir -p ~/.ssh && chmod 700 ~/.ssh && touch ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys && K=$(printf \"%s\" \"{b64}\" | base64 -d 2>/dev/null || printf \"%s\" \"{b64}\" | base64 -D 2>/dev/null || printf \"%s\" \"{b64}\" | openssl base64 -d -A) && [ -n \"$K\" ] && (grep -qxF \"$K\" ~/.ssh/authorized_keys || {{ [ -s ~/.ssh/authorized_keys ] && [ -n \"$(tail -c 1 ~/.ssh/authorized_keys 2>/dev/null)\" ] && printf \"\\n\" >> ~/.ssh/authorized_keys; printf \"%s\\n\" \"$K\" >> ~/.ssh/authorized_keys; }})'"
    ))
}

pub async fn deploy_ssh_key(ssh: &SshManager, session_id: &str, public_key: &str) -> Result<()> {
    let cmd = build_deploy_ssh_key_command(public_key)?;
    let res = ssh.exec_command(session_id, &cmd).await?;
    if res.exit_code != 0 {
        let detail = res.stderr.trim();
        return Err(anyhow!(
            "failed deploying SSH public key (exit {}): {}",
            res.exit_code,
            if detail.is_empty() {
                "unknown error"
            } else {
                detail
            }
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use uuid::Uuid;

    #[test]
    fn generates_ed25519_and_rsa2048_with_and_without_passphrase() {
        let dir = std::env::temp_dir().join(format!("arcshell_keygen_{}", Uuid::new_v4()));
        let keys_dir = dir.join("keys");

        let ed = generate_ssh_key_in_dir(
            &keys_dir,
            true,
            GenerateKeyRequest {
                name: "prod_ed25519".into(),
                algorithm: "ed25519".into(),
                passphrase: None,
                comment: Some("ops@arcshell".into()),
                save_to_ssh_dir: Some(false),
            },
        )
        .unwrap();
        assert_eq!(ed.algorithm, "ssh-ed25519");
        assert!(!ed.encrypted);
        assert!(ed.managed);
        assert!(ed.fingerprint.starts_with("SHA256:"));
        assert!(ed.public_key.starts_with("ssh-ed25519 "));
        assert!(ed.public_key.ends_with("ops@arcshell"));
        assert!(PathBuf::from(&ed.path).exists());
        assert!(PathBuf::from(&ed.public_key_path).exists());

        let rsa = generate_ssh_key_in_dir(
            &keys_dir,
            true,
            GenerateKeyRequest {
                name: "legacy_rsa".into(),
                algorithm: "rsa2048".into(),
                passphrase: Some("S3cretPass!".into()),
                comment: None,
                save_to_ssh_dir: Some(false),
            },
        )
        .unwrap();
        assert_eq!(rsa.algorithm, "ssh-rsa");
        assert!(rsa.encrypted);
        assert!(rsa.public_key.starts_with("ssh-rsa "));

        let listed = list_ssh_keys_in_dirs(&keys_dir, None).unwrap();
        assert_eq!(listed.len(), 2);
        assert!(listed.iter().any(|k| k.name == "prod_ed25519" && !k.encrypted));
        assert!(listed.iter().any(|k| k.name == "legacy_rsa" && k.encrypted));

        // Verify encrypted key can be decrypted by russh/ssh-key
        let priv_pem = fs::read_to_string(&rsa.path).unwrap();
        let parsed = PrivateKey::from_openssh(priv_pem.as_bytes()).unwrap();
        assert!(parsed.is_encrypted());
        assert!(parsed.decrypt("S3cretPass!").is_ok());

        // Delete removes both private and .pub
        delete_ssh_key_within_roots(&ed.path, std::slice::from_ref(&keys_dir)).unwrap();
        assert!(!PathBuf::from(&ed.path).exists());
        assert!(!PathBuf::from(&ed.public_key_path).exists());

        // ECDSA P-256 & P-384 generation
        let ec256 = generate_ssh_key_in_dir(
            &keys_dir,
            true,
            GenerateKeyRequest {
                name: "prod_ec256".into(),
                algorithm: "ecdsa-p256".into(),
                passphrase: None,
                comment: Some("ec256@arcshell".into()),
                save_to_ssh_dir: Some(false),
            },
        )
        .unwrap();
        assert!(ec256.public_key.starts_with("ecdsa-sha2-nistp256 "));

        let ec384 = generate_ssh_key_in_dir(
            &keys_dir,
            true,
            GenerateKeyRequest {
                name: "prod_ec384".into(),
                algorithm: "ecdsa-p384".into(),
                passphrase: None,
                comment: Some("ec384@arcshell".into()),
                save_to_ssh_dir: Some(false),
            },
        )
        .unwrap();
        assert!(ec384.public_key.starts_with("ecdsa-sha2-nistp384 "));

        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn delete_ssh_key_enforces_directory_sandbox_and_protected_files() {
        let dir = std::env::temp_dir().join(format!("arcshell_keydel_{}", Uuid::new_v4()));
        let keys_dir = dir.join("keys");
        let outside_dir = dir.join("outside");
        fs::create_dir_all(&keys_dir).unwrap();
        fs::create_dir_all(&outside_dir).unwrap();

        let outside_file = outside_dir.join("secret.txt");
        fs::write(&outside_file, "do-not-delete").unwrap();
        assert!(
            delete_ssh_key_within_roots(&outside_file.to_string_lossy(), std::slice::from_ref(&keys_dir))
                .is_err()
        );
        assert!(outside_file.exists());

        let traversal = keys_dir.join("..").join("outside").join("secret.txt");
        assert!(
            delete_ssh_key_within_roots(&traversal.to_string_lossy(), std::slice::from_ref(&keys_dir))
                .is_err()
        );
        assert!(outside_file.exists());

        let known_hosts = keys_dir.join("known_hosts");
        fs::write(&known_hosts, "example.com ssh-ed25519 AAAA").unwrap();
        assert!(
            delete_ssh_key_within_roots(&known_hosts.to_string_lossy(), std::slice::from_ref(&keys_dir))
                .is_err()
        );
        assert!(known_hosts.exists());

        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn validates_pubkey_and_builds_injection_safe_deploy_command() {
        let dir = std::env::temp_dir().join(format!("arcshell_keydep_{}", Uuid::new_v4()));
        let key = generate_ssh_key_in_dir(
            &dir.join("keys"),
            true,
            GenerateKeyRequest {
                name: "deploy_test".into(),
                algorithm: "ed25519".into(),
                passphrase: None,
                comment: Some("user@host".into()),
                save_to_ssh_dir: Some(false),
            },
        )
        .unwrap();

        let cmd = build_deploy_ssh_key_command(&key.public_key).unwrap();
        let expected_b64 = B64.encode(key.public_key.trim().as_bytes());
        assert!(cmd.contains(&expected_b64));
        assert!(cmd.contains("chmod 700 ~/.ssh"));
        assert!(cmd.contains("chmod 600 ~/.ssh/authorized_keys"));
        assert!(cmd.contains("grep -qxF"));

        // Injection / multi-line / wrong prefix must fail
        assert!(validate_openssh_public_key("ssh-ed25519 AAAAC3Nza\nrm -rf /").is_err());
        assert!(validate_openssh_public_key("ssh-dss AAAAB3NzaC1kc3MAAACB").is_err());
        assert!(validate_openssh_public_key("ssh-ed25519 '; rm -rf / #'").is_err());

        let _ = fs::remove_dir_all(dir);
    }
}
