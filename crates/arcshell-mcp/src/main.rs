use arcshell_core::mcp::McpEngine;
use arcshell_core::mcp_http::McpRuntimeDiscovery;
use arcshell_core::ArcShellCore;
use anyhow::{anyhow, Result};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpStream;

struct CliOptions {
    standalone: bool,
    endpoint: Option<String>,
    token: Option<String>,
    data_dir: Option<PathBuf>,
    show_help: bool,
    show_version: bool,
}

fn parse_args() -> Result<CliOptions> {
    let mut opts = CliOptions {
        standalone: false,
        endpoint: None,
        token: None,
        data_dir: None,
        show_help: false,
        show_version: false,
    };

    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--standalone" => opts.standalone = true,
            "--help" | "-h" => opts.show_help = true,
            "--version" | "-v" => opts.show_version = true,
            "--endpoint" => {
                let v = args
                    .next()
                    .ok_or_else(|| anyhow!("--endpoint requires a URL"))?;
                opts.endpoint = Some(v);
            }
            "--token" => {
                let v = args
                    .next()
                    .ok_or_else(|| anyhow!("--token requires a Bearer token"))?;
                opts.token = Some(v);
            }
            "--data-dir" => {
                let v = args
                    .next()
                    .ok_or_else(|| anyhow!("--data-dir requires a directory path"))?;
                opts.data_dir = Some(PathBuf::from(v));
            }
            other => return Err(anyhow!("unknown argument: {other}")),
        }
    }

    Ok(opts)
}

fn resolve_default_data_dir() -> PathBuf {
    arcshell_core::storage::resolve_data_dir(None)
}

fn parse_http_url(url: &str) -> Result<(String, String)> {
    let rest = url
        .trim()
        .strip_prefix("http://")
        .ok_or_else(|| anyhow!("only http:// loopback MCP URLs are supported: '{url}'"))?;
    let (host_port, path) = match rest.find('/') {
        Some(idx) => (&rest[..idx], &rest[idx..]),
        None => (rest, "/mcp"),
    };
    if host_port.is_empty() {
        return Err(anyhow!("missing host:port in URL '{url}'"));
    }
    let clean_path = if path.is_empty() { "/mcp" } else { path };
    Ok((host_port.to_string(), clean_path.to_string()))
}

async fn http_health_ok(host_port: &str) -> bool {
    let Ok(Ok(mut stream)) =
        tokio::time::timeout(Duration::from_millis(600), TcpStream::connect(host_port)).await
    else {
        return false;
    };
    let req = format!("GET /health HTTP/1.1\r\nHost: {host_port}\r\nConnection: close\r\n\r\n");
    if stream.write_all(req.as_bytes()).await.is_err() {
        return false;
    }
    let mut buf = [0u8; 512];
    match tokio::time::timeout(Duration::from_millis(600), stream.read(&mut buf)).await {
        Ok(Ok(n)) if n > 0 => {
            let head = String::from_utf8_lossy(&buf[..n]);
            head.starts_with("HTTP/1.1 200")
        }
        _ => false,
    }
}

async fn post_jsonrpc_http(
    host_port: &str,
    path: &str,
    token: &str,
    body_bytes: &[u8],
) -> Result<Option<Vec<u8>>> {
    let mut stream = tokio::time::timeout(Duration::from_secs(5), TcpStream::connect(host_port))
        .await
        .map_err(|_| anyhow!("timed out connecting to ArcShell MCP server at {host_port}"))??;
    let auth_line = if token.is_empty() {
        String::new()
    } else {
        format!("Authorization: Bearer {token}\r\n")
    };
    let header = format!(
        "POST {path} HTTP/1.1\r\nHost: {host_port}\r\n{auth_line}Content-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body_bytes.len()
    );
    tokio::time::timeout(Duration::from_secs(10), async {
        stream.write_all(header.as_bytes()).await?;
        stream.write_all(body_bytes).await?;
        stream.flush().await
    })
    .await
    .map_err(|_| anyhow!("timed out writing JSON-RPC request to ArcShell MCP server"))??;

    const MAX_MCP_HTTP_RESP_BYTES: usize = 32 * 1024 * 1024;
    let mut raw = Vec::new();
    tokio::time::timeout(Duration::from_secs(180), async {
        let mut buf = [0u8; 8192];
        loop {
            let n = stream.read(&mut buf).await?;
            if n == 0 {
                break;
            }
            if raw.len() + n > MAX_MCP_HTTP_RESP_BYTES {
                return Err(anyhow!(
                    "MCP HTTP response exceeded limit of {MAX_MCP_HTTP_RESP_BYTES} bytes"
                ));
            }
            raw.extend_from_slice(&buf[..n]);
        }
        Ok(())
    })
    .await
    .map_err(|_| anyhow!("timed out reading JSON-RPC response from ArcShell MCP server"))??;
    let sep = raw
        .windows(4)
        .position(|w| w == b"\r\n\r\n")
        .ok_or_else(|| anyhow!("malformed HTTP response from ArcShell MCP server"))?;
    let head = String::from_utf8_lossy(&raw[..sep]);
    let status_line = head.lines().next().unwrap_or("");
    if status_line.contains(" 202 ") || status_line.contains(" 204 ") {
        return Ok(None);
    }
    let resp_body = raw[sep + 4..].to_vec();
    if !status_line.contains(" 200 ") {
        let txt = String::from_utf8_lossy(&resp_body);
        return Err(anyhow!("MCP HTTP error ({status_line}): {txt}"));
    }
    Ok(Some(resp_body))
}

async fn run_stdio_proxy(url: String, token: String) -> Result<()> {
    let (host_port, path) = parse_http_url(&url)?;
    let stdin = tokio::io::stdin();
    let mut stdout = tokio::io::stdout();
    let mut reader = BufReader::new(stdin).lines();

    while let Some(line) = reader.next_line().await? {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        match post_jsonrpc_http(&host_port, &path, &token, trimmed.as_bytes()).await {
            Ok(Some(mut resp)) => {
                resp.push(b'\n');
                stdout.write_all(&resp).await?;
                stdout.flush().await?;
            }
            Ok(None) => {}
            Err(err) => {
                let err_json = serde_json::json!({
                    "jsonrpc": "2.0",
                    "id": null,
                    "error": { "code": -32000, "message": format!("{err:#}") }
                });
                let mut payload = serde_json::to_vec(&err_json)?;
                payload.push(b'\n');
                stdout.write_all(&payload).await?;
                stdout.flush().await?;
            }
        }
    }
    Ok(())
}

#[tokio::main]
async fn main() -> Result<()> {
    let opts = parse_args()?;
    if opts.show_version {
        println!("arcshell-mcp {}", env!("CARGO_PKG_VERSION"));
        return Ok(());
    }
    if opts.show_help {
        eprintln!(
            "ArcShell MCP Stdio Bridge / Standalone Server v{}\n\n\
             USAGE:\n  arcshell-mcp [OPTIONS]\n\n\
             OPTIONS:\n  \
               --standalone         Force standalone headless mode without connecting to GUI HTTP server\n  \
               --endpoint <URL>     Explicitly proxy stdio JSON-RPC to a running ArcShell MCP HTTP URL\n  \
               --token <TOKEN>      Bearer token paired with --endpoint\n  \
               --data-dir <PATH>    Override ArcShell data directory (vault & hosts)\n  \
               -h, --help           Print help\n  \
               -v, --version        Print version",
            env!("CARGO_PKG_VERSION")
        );
        return Ok(());
    }

    let data_dir = opts.data_dir.unwrap_or_else(resolve_default_data_dir);

    if let Some(endpoint) = opts.endpoint {
        let token = opts.token.unwrap_or_default();
        return run_stdio_proxy(endpoint, token).await;
    }

    if !opts.standalone {
        let runtime_path = data_dir.join("mcp-runtime.json");
        if let Ok(raw) = std::fs::read_to_string(&runtime_path) {
            if let Ok(disc) = serde_json::from_str::<McpRuntimeDiscovery>(&raw) {
                if let Ok((hp, _)) = parse_http_url(&disc.url) {
                    if http_health_ok(&hp).await {
                        eprintln!("[arcshell-mcp] connected to running ArcShell GUI at {}", disc.url);
                        return run_stdio_proxy(disc.url, disc.token).await;
                    }
                }
            }
        }
    }

    eprintln!(
        "[arcshell-mcp] starting standalone stdio MCP server (data_dir={})",
        data_dir.display()
    );
    let core = Arc::new(ArcShellCore::new(data_dir)?);
    let engine = McpEngine::new(core, None, None, None);
    engine.run_stdio().await
}
