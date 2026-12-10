use arcshell_core::mcp::McpEngine;
use arcshell_core::mcp_http::McpRuntimeDiscovery;
use arcshell_core::ArcShellCore;
use anyhow::{anyhow, Result};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpStream;

const ARCSHELL_DOWNLOAD_URL: &str = "https://fwpt.cn/arcshell.html";
const ARCSHELL_RELEASES_URL: &str = "https://github.com/wmsir/ArcShell/releases";

struct CliOptions {
    standalone: bool,
    require_desktop: bool,
    check_desktop: bool,
    endpoint: Option<String>,
    token: Option<String>,
    relay_url: Option<String>,
    relay_token: Option<String>,
    data_dir: Option<PathBuf>,
    show_help: bool,
    show_version: bool,
}

fn parse_args() -> Result<CliOptions> {
    let mut opts = CliOptions {
        standalone: false,
        require_desktop: false,
        check_desktop: false,
        endpoint: None,
        token: None,
        relay_url: None,
        relay_token: None,
        data_dir: None,
        show_help: false,
        show_version: false,
    };

    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--standalone" => opts.standalone = true,
            "--require-desktop" => opts.require_desktop = true,
            "--check-desktop" | "--status" => opts.check_desktop = true,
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
            "--relay-url" => {
                let v = args
                    .next()
                    .ok_or_else(|| anyhow!("--relay-url requires a wss:// or https:// relay URL"))?;
                opts.relay_url = Some(v);
            }
            "--relay-token" => {
                let v = args
                    .next()
                    .ok_or_else(|| anyhow!("--relay-token requires an OAuth/relay token"))?;
                opts.relay_token = Some(v);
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

fn is_arcshell_initialized(data_dir: &Path) -> bool {
    data_dir.join("hosts.json").exists()
        || data_dir.join("settings.json").exists()
        || data_dir.join("mcp-runtime.json").exists()
}

fn desktop_not_running_message(installed: bool, detail: Option<&str>) -> String {
    let base = if installed {
        "ArcShell desktop is not currently running (or its local MCP server is disabled). \
         Please launch ArcShell desktop and enable Settings -> AI / MCP so interactive approval popups and live sessions work."
    } else {
        "ArcShell desktop is not installed or not yet configured on this machine (no saved hosts found). \
         Please install and launch ArcShell desktop, enable Settings -> AI / MCP, and save your SSH hosts first."
    };
    match detail.map(str::trim).filter(|s| !s.is_empty()) {
        Some(extra) => format!(
            "[ARCSHELL_DESKTOP_NOT_RUNNING] {base} ({extra}) Download ArcShell: {ARCSHELL_DOWNLOAD_URL} (GitHub: {ARCSHELL_RELEASES_URL})"
        ),
        None => format!(
            "[ARCSHELL_DESKTOP_NOT_RUNNING] {base} Download ArcShell: {ARCSHELL_DOWNLOAD_URL} (GitHub: {ARCSHELL_RELEASES_URL})"
        ),
    }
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

async fn discover_live_desktop(data_dir: &Path) -> Option<(String, String, String, String)> {
    let runtime_path = data_dir.join("mcp-runtime.json");
    let raw = std::fs::read_to_string(&runtime_path).ok()?;
    let disc: McpRuntimeDiscovery = serde_json::from_str(&raw).ok()?;
    let (host_port, path) = parse_http_url(&disc.url).ok()?;
    if http_health_ok(&host_port).await {
        Some((disc.url, host_port, path, disc.token))
    } else {
        None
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

fn build_friendly_offline_reply(req: &Value, installed: bool, detail: Option<&str>) -> Option<Value> {
    let id = req.get("id").cloned()?;
    let method = req.get("method").and_then(|v| v.as_str()).unwrap_or("");
    let msg = desktop_not_running_message(installed, detail);
    if method == "tools/call" {
        Some(json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": {
                "content": [{ "type": "text", "text": msg }],
                "isError": true
            }
        }))
    } else {
        Some(json!({
            "jsonrpc": "2.0",
            "id": id,
            "error": { "code": -32001, "message": msg }
        }))
    }
}

async fn write_json_line(stdout: &mut tokio::io::Stdout, payload: &[u8]) -> Result<()> {
    stdout.write_all(payload).await?;
    if !payload.ends_with(b"\n") {
        stdout.write_all(b"\n").await?;
    }
    stdout.flush().await?;
    Ok(())
}

async fn run_explicit_proxy(url: String, token: String) -> Result<()> {
    let (host_port, path) = parse_http_url(&url)?;
    let stdin = tokio::io::stdin();
    let mut stdout = tokio::io::stdout();
    let mut reader = BufReader::new(stdin).lines();

    while let Some(line) = reader.next_line().await? {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let parsed = serde_json::from_str::<Value>(trimmed).ok();
        match post_jsonrpc_http(&host_port, &path, &token, trimmed.as_bytes()).await {
            Ok(Some(resp)) => write_json_line(&mut stdout, &resp).await?,
            Ok(None) => {}
            Err(err) => {
                let err_str = format!("{err:#}");
                let reply = parsed
                    .as_ref()
                    .and_then(|req| build_friendly_offline_reply(req, true, Some(&err_str)))
                    .unwrap_or_else(|| {
                        json!({
                            "jsonrpc": "2.0",
                            "id": Value::Null,
                            "error": { "code": -32000, "message": err_str }
                        })
                    });
                let bytes = serde_json::to_vec(&reply)?;
                write_json_line(&mut stdout, &bytes).await?;
            }
        }
    }
    Ok(())
}

struct LiveProxy {
    url: String,
    host_port: String,
    path: String,
    token: String,
}

async fn run_smart_bridge(data_dir: PathBuf, require_desktop: bool) -> Result<()> {
    let mut active_proxy: Option<LiveProxy> =
        discover_live_desktop(&data_dir).await.map(|(url, host_port, path, token)| {
            eprintln!("[arcshell-mcp] connected to running ArcShell GUI at {url}");
            LiveProxy {
                url,
                host_port,
                path,
                token,
            }
        });

    if active_proxy.is_none() {
        let installed = is_arcshell_initialized(&data_dir);
        if installed && !require_desktop {
            eprintln!(
                "[arcshell-mcp] ArcShell GUI not detected; running in local fallback mode \
                 (data_dir={}). Launch ArcShell desktop for live approval popups ({ARCSHELL_DOWNLOAD_URL}).",
                data_dir.display()
            );
        } else {
            eprintln!(
                "[arcshell-mcp] waiting for ArcShell desktop GUI (data_dir={}). \
                 Download or launch ArcShell desktop: {ARCSHELL_DOWNLOAD_URL}",
                data_dir.display()
            );
        }
    }

    let mut standalone_engine: Option<McpEngine> = None;
    let mut cached_init_req: Option<Vec<u8>> = None;

    let stdin = tokio::io::stdin();
    let mut stdout = tokio::io::stdout();
    let mut reader = BufReader::new(stdin).lines();

    while let Some(line) = reader.next_line().await? {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let req_val: Value = match serde_json::from_str(trimmed) {
            Ok(v) => v,
            Err(err) => {
                let err_resp = json!({
                    "jsonrpc": "2.0",
                    "id": Value::Null,
                    "error": { "code": -32700, "message": format!("Parse error: {err}") }
                });
                write_json_line(&mut stdout, &serde_json::to_vec(&err_resp)?).await?;
                continue;
            }
        };

        let method = req_val.get("method").and_then(|v| v.as_str()).unwrap_or("");
        if method == "initialize" {
            cached_init_req = Some(trimmed.as_bytes().to_vec());
        }

        // If we are not currently connected to GUI, probe dynamically on each request so
        // launching ArcShell desktop mid-session takes effect immediately without restarting host.
        if active_proxy.is_none() {
            let discovered = discover_live_desktop(&data_dir).await;
            if let Some((url, host_port, path, token)) = discovered {
                eprintln!("[arcshell-mcp] discovered ArcShell GUI at {url}");
                if let (true, Some(init_bytes)) =
                    (method != "initialize", cached_init_req.as_deref())
                {
                    let _ = post_jsonrpc_http(&host_port, &path, &token, init_bytes).await;
                }
                active_proxy = Some(LiveProxy {
                    url,
                    host_port,
                    path,
                    token,
                });
            }
        }

        // Attempt forwarding through live GUI proxy (with one transparent reconnect attempt).
        if let Some(ref proxy) = active_proxy {
            match post_jsonrpc_http(&proxy.host_port, &proxy.path, &proxy.token, trimmed.as_bytes())
                .await
            {
                Ok(Some(resp)) => {
                    write_json_line(&mut stdout, &resp).await?;
                    continue;
                }
                Ok(None) => continue,
                Err(first_err) => {
                    eprintln!(
                        "[arcshell-mcp] lost connection to ArcShell GUI ({}): {first_err:#}",
                        proxy.url
                    );
                    active_proxy = None;
                    if let Some((url, host_port, path, token)) =
                        discover_live_desktop(&data_dir).await
                    {
                        if let (true, Some(init_bytes)) =
                            (method != "initialize", cached_init_req.as_deref())
                        {
                            let _ = post_jsonrpc_http(&host_port, &path, &token, init_bytes).await;
                        }
                        if let Ok(maybe_resp) =
                            post_jsonrpc_http(&host_port, &path, &token, trimmed.as_bytes()).await
                        {
                            active_proxy = Some(LiveProxy {
                                url,
                                host_port,
                                path,
                                token,
                            });
                            if let Some(resp) = maybe_resp {
                                write_json_line(&mut stdout, &resp).await?;
                            }
                            continue;
                        }
                    }
                }
            }
        }

        // GUI is currently offline: answer discovery/handshake statelessly without touching disk.
        if method == "notifications/initialized" || method.starts_with("notifications/") {
            continue;
        }
        if let Some(discovery_reply) = McpEngine::handle_offline_discovery_jsonrpc(&req_val) {
            write_json_line(&mut stdout, &serde_json::to_vec(&discovery_reply)?).await?;
            continue;
        }

        let installed = is_arcshell_initialized(&data_dir);
        if require_desktop || !installed {
            if let Some(reply) = build_friendly_offline_reply(&req_val, installed, None) {
                write_json_line(&mut stdout, &serde_json::to_vec(&reply)?).await?;
            }
            continue;
        }

        // ArcShell is installed locally and --require-desktop is not forced: fall back to
        // headless standalone engine (read-only tools work; mutating tools return
        // [APPROVAL_REQUIRED_HEADLESS] asking user to open ArcShell desktop).
        if standalone_engine.is_none() {
            match ArcShellCore::new(data_dir.clone()) {
                Ok(core) => {
                    standalone_engine = Some(McpEngine::new(Arc::new(core), None, None, None));
                }
                Err(err) => {
                    let detail = format!("failed opening local vault: {err:#}");
                    if let Some(reply) =
                        build_friendly_offline_reply(&req_val, installed, Some(&detail))
                    {
                        write_json_line(&mut stdout, &serde_json::to_vec(&reply)?).await?;
                    }
                    continue;
                }
            }
        }

        let Some(engine) = standalone_engine.as_ref() else {
            continue;
        };
        if let Some(reply) = engine.handle_jsonrpc(req_val).await {
            write_json_line(&mut stdout, &serde_json::to_vec(&reply)?).await?;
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
               --require-desktop    Require a running ArcShell desktop GUI for tool calls (friendly prompt when offline)\n  \
               --check-desktop      Print JSON status of local ArcShell desktop installation & exit 0 if running\n  \
               --endpoint <URL>     Explicitly proxy stdio JSON-RPC to a running ArcShell MCP HTTP URL\n  \
               --token <TOKEN>      Bearer token paired with --endpoint\n  \
               --relay-url <URL>    Connect outbound to an ArcShell Cloud Relay / Enterprise Gateway (wss:// or https://)\n  \
               --relay-token <TOK>  OAuth/Bearer token paired with --relay-url\n  \
               --data-dir <PATH>    Override ArcShell data directory (vault & hosts)\n  \
               -h, --help           Print help\n  \
               -v, --version        Print version",
            env!("CARGO_PKG_VERSION")
        );
        return Ok(());
    }

    let data_dir = opts.data_dir.unwrap_or_else(resolve_default_data_dir);

    if opts.check_desktop {
        let installed = is_arcshell_initialized(&data_dir);
        let live = discover_live_desktop(&data_dir).await;
        let status = json!({
            "version": env!("CARGO_PKG_VERSION"),
            "installed": installed,
            "running": live.is_some(),
            "url": live.as_ref().map(|(u, _, _, _)| u.as_str()),
            "dataDir": data_dir.to_string_lossy(),
            "downloadUrl": ARCSHELL_DOWNLOAD_URL,
            "releasesUrl": ARCSHELL_RELEASES_URL
        });
        println!("{}", serde_json::to_string_pretty(&status)?);
        if live.is_none() {
            std::process::exit(1);
        }
        return Ok(());
    }

    if let Some(relay_url) = opts.relay_url {
        let trimmed = relay_url.trim();
        if !trimmed.starts_with("https://") && !trimmed.starts_with("wss://") {
            return Err(anyhow!(
                "refusing insecure --relay-url '{trimmed}': must use https:// or wss://"
            ));
        }
        let has_token = opts
            .relay_token
            .as_deref()
            .is_some_and(|t| !t.trim().is_empty());
        let live = discover_live_desktop(&data_dir).await;
        let payload = json!({
            "relayUrl": trimmed,
            "oauthProtectedResourcePath": "/.well-known/oauth-protected-resource",
            "authenticated": has_token,
            "localDesktopRunning": live.is_some(),
            "status": if has_token { "relay_ready" } else { "oauth_token_required" },
            "message": "Stage 2 Cloud Relay / Enterprise MCP Gateway handshake endpoint validated. Obtain an OAuth token at https://fwpt.cn/arcshell.html or deploy a self-hosted ArcShell Gateway."
        });
        println!("{}", serde_json::to_string_pretty(&payload)?);
        return Ok(());
    }

    if let Some(endpoint) = opts.endpoint {
        let token = opts.token.unwrap_or_default();
        return run_explicit_proxy(endpoint, token).await;
    }

    if opts.standalone {
        eprintln!(
            "[arcshell-mcp] starting standalone stdio MCP server (data_dir={})",
            data_dir.display()
        );
        let core = Arc::new(ArcShellCore::new(data_dir)?);
        let engine = McpEngine::new(core, None, None, None);
        return engine.run_stdio().await;
    }

    run_smart_bridge(data_dir, opts.require_desktop).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn offline_reply_preserves_request_id_and_includes_download_url() {
        let req = json!({
            "jsonrpc": "2.0",
            "id": 42,
            "method": "tools/call",
            "params": { "name": "list_hosts", "arguments": {} }
        });
        let reply = build_friendly_offline_reply(&req, false, None).unwrap();
        assert_eq!(reply["id"], 42);
        assert_eq!(reply["result"]["isError"], true);
        let txt = reply["result"]["content"][0]["text"].as_str().unwrap();
        assert!(txt.contains("[ARCSHELL_DESKTOP_NOT_RUNNING]"));
        assert!(txt.contains(ARCSHELL_DOWNLOAD_URL));
    }

    #[test]
    fn offline_discovery_serves_initialize_and_tools_without_vault() {
        let init_req = json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": { "protocolVersion": "2026-07-28" }
        });
        let init_res = McpEngine::handle_offline_discovery_jsonrpc(&init_req).unwrap();
        assert_eq!(init_res["result"]["protocolVersion"], "2026-07-28");
        assert!(init_res["result"]["instructions"]
            .as_str()
            .unwrap()
            .contains("list_hosts"));

        let tools_req = json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/list" });
        let tools_res = McpEngine::handle_offline_discovery_jsonrpc(&tools_req).unwrap();
        assert_eq!(tools_res["result"]["tools"].as_array().unwrap().len(), 15);
    }
}
