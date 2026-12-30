//! sbot 后端生命周期管理：
//! 启动时探测/拉起本地 sbot 服务，状态通过事件 + 快照双通道提供给前端，退出时优雅回收。

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

/// 与 packages/shared/shared/src/settings.ts 的 DEFAULT_PORT 保持一致
const DEFAULT_PORT: u16 = 5500;
const READY_TIMEOUT: Duration = Duration::from_secs(60);
const PROBE_INTERVAL: Duration = Duration::from_millis(500);

// 启动、探活、替换和退出串行执行，避免同时拉起两个后端。
static INSTANCE: Mutex<Option<Backend>> = Mutex::new(None);
static STOPPING: AtomicBool = AtomicBool::new(false);

struct Backend {
    port: u16,
    child: Option<Child>,
    #[cfg(windows)]
    _job: Option<win32job::Job>,
}

/// 后端状态快照：事件推送（sbot://status）与查询（get_backend_info）双保险的数据源
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackendState {
    pub phase: String,
    pub port: Option<u16>,
    pub owned: bool,
    pub base_url: String,
    pub message: String,
    pub log: Option<String>,
}

impl BackendState {
    pub fn starting() -> Self {
        Self {
            phase: "starting".into(),
            port: None,
            owned: false,
            base_url: String::new(),
            message: "正在启动…".into(),
            log: None,
        }
    }
}

/// 更新状态快照并广播事件（前端先订阅再查询，无论谁先到达都不丢状态）
fn update_state(
    app: &AppHandle,
    phase: &str,
    port: Option<u16>,
    owned: bool,
    message: &str,
    log: Option<String>,
) {
    let state = BackendState {
        phase: phase.into(),
        port,
        owned,
        base_url: port.map(|p| format!("http://127.0.0.1:{p}")).unwrap_or_default(),
        message: message.into(),
        log,
    };
    if let Some(mutex) = app.try_state::<Mutex<BackendState>>() {
        *mutex.lock().unwrap() = state.clone();
    }
    let _ = app.emit("sbot://status", &state);
}

/// get_backend_info 命令：返回当前状态快照
pub fn get_backend_info(app: &AppHandle) -> BackendState {
    app.try_state::<Mutex<BackendState>>()
        .map(|m| m.lock().unwrap().clone())
        .unwrap_or_else(BackendState::starting)
}

pub fn start_async(app: AppHandle) {
    std::thread::spawn(move || {
        let _ = ensure_ready(&app);
        while !STOPPING.load(Ordering::Acquire) {
            std::thread::sleep(Duration::from_secs(1));
            let mut current = INSTANCE.lock().unwrap();
            if STOPPING.load(Ordering::Acquire) {
                break;
            }
            if current.as_mut().is_some_and(Backend::exited) {
                let _ = replace_backend(&app, &mut current);
            }
        }
    });
}

fn healthy(port: u16) -> bool {
    http_request(port, "GET", "/api/about", &HashMap::new(), None)
        .is_some_and(|resp| is_sbot_response(&resp))
}

pub fn ensure_ready(app: &AppHandle) -> Result<u16, String> {
    let mut current = INSTANCE.lock().unwrap();
    if STOPPING.load(Ordering::Acquire) {
        return Err("Desktop 正在退出".into());
    }
    if let Some(backend) = current.as_mut() {
        if backend.responsive() {
            return Ok(backend.port);
        }
    }
    replace_backend(app, &mut current)
}

fn replace_backend(app: &AppHandle, current: &mut Option<Backend>) -> Result<u16, String> {
    if let Some(old) = current.take() {
        update_state(app, "starting", None, false, "正在恢复 sbot 服务…", None);
        old.shutdown_blocking();
    }
    if STOPPING.load(Ordering::Acquire) {
        return Err("Desktop 正在退出".into());
    }
    match start_backend(app) {
        Ok(backend) => {
            let port = backend.port;
            let owned = backend.child.is_some();
            *current = Some(backend);
            let message = if owned {
                format!("已启动 sbot 服务（端口 {port}）")
            } else {
                format!("已连接本机 sbot 服务（端口 {port}）")
            };
            tauri_plugin_log::log::info!("{message}");
            update_state(app, "ready", Some(port), owned, &message, None);
            Ok(port)
        }
        Err(message) => {
            tauri_plugin_log::log::error!("后端启动失败：{message}");
            update_state(app, "failed", None, false, &message, None);
            Err(message)
        }
    }
}

pub fn shutdown_all() {
    STOPPING.store(true, Ordering::Release);
    if let Some(backend) = INSTANCE.lock().unwrap().take() {
        backend.shutdown_blocking();
    }
}

fn start_backend(app: &AppHandle) -> Result<Backend, String> {
    let no_reuse = std::env::var("SBOT_DESKTOP_NO_REUSE").ok().is_some_and(|v| v != "0");
    if !no_reuse {
        update_state(app, "starting", None, false, "正在探测本机 sbot 服务…", None);
        if let Some(port) = detect_existing() {
            update_state(
                app,
                "reusing",
                Some(port),
                false,
                &format!("已连接本机 sbot 服务（端口 {port}）"),
                None,
            );
            return Ok(Backend {
                port,
                child: None,
                #[cfg(windows)]
                _job: None,
            });
        }
    }

    let port = free_port().map_err(|e| format!("分配空闲端口失败：{e}"))?;
    update_state(
        app,
        "starting",
        None,
        false,
        &format!("正在启动 sbot 服务（端口 {port}）…"),
        None,
    );

    let (mut child, stderr_tail) = spawn_backend(app, port)?;
    #[cfg(windows)]
    let job = assign_job_object(&mut child);
    let result = wait_ready(port, &mut child, &stderr_tail);
    let backend = Backend {
        port,
        child: Some(child),
        #[cfg(windows)]
        _job: job,
    };
    if let Err(e) = result {
        backend.shutdown_blocking();
        return Err(e);
    }
    Ok(backend)
}

/// 探测候选端口上是否已有 sbot 在跑（用户 CLI 装的服务），命中则直接复用
fn detect_existing() -> Option<u16> {
    for port in candidate_ports() {
        if healthy(port) {
            return Some(port);
        }
    }
    None
}

/// 候选端口：settings.json 里配置的 httpPort（可能被用户改过）+ 默认 5500
fn candidate_ports() -> Vec<u16> {
    let mut ports = Vec::new();
    if let Some(p) = read_settings_http_port() {
        ports.push(p);
    }
    ports.push(DEFAULT_PORT);
    ports.dedup();
    ports
}

/// 与后端共用 ~/.sbot 配置目录。
pub fn sbot_config_dir() -> Option<PathBuf> {
    home_dir().map(|home| home.join(".sbot"))
}

fn home_dir() -> Option<PathBuf> {
    #[cfg(windows)]
    {
        std::env::var("USERPROFILE").ok().map(PathBuf::from)
    }
    #[cfg(not(windows))]
    {
        std::env::var("HOME").ok().map(PathBuf::from)
    }
}

fn read_settings_http_port() -> Option<u16> {
    let path = sbot_config_dir()?.join("settings.json");
    let text = std::fs::read_to_string(path).ok()?;
    let value: serde_json::Value = serde_json::from_str(&text).ok()?;
    value.get("httpPort")?.as_u64().map(|p| p as u16)
}

fn free_port() -> std::io::Result<u16> {
    let listener = TcpListener::bind(("127.0.0.1", 0))?;
    let port = listener.local_addr()?.port();
    drop(listener);
    Ok(port)
}

fn spawn_backend(app: &AppHandle, port: u16) -> Result<(Child, Arc<Mutex<Vec<String>>>), String> {
    let stderr_tail: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));

    let (mut cmd, cwd) = if cfg!(debug_assertions) {
        // dev：系统 node + monorepo debug 产物（tsconfig.debug.json 直接映射 src → debug/index.js）
        let debug_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../../../packages/backend/sbot/debug");
        if !debug_dir.join("index.js").is_file() {
            return Err("未找到 sbot debug 产物，请先运行 pnpm run debug:sbot".into());
        }
        #[cfg(windows)]
        let mut cmd = {
            // Windows 和 Cargo 都可能优先搜索主程序同目录，跳过打包用的 Node sidecar。
            let sidecar = node_sidecar_path()
                .ok()
                .and_then(|node| node.canonicalize().ok());
            let path = std::env::var_os("PATH").unwrap_or_default();
            let node = std::env::split_paths(&path)
                .filter(|dir| dir.is_absolute())
                .filter_map(|dir| dir.join("node.exe").canonicalize().ok())
                .find(|node| node.is_file() && Some(node) != sidecar.as_ref())
                .ok_or("未在 PATH 中找到开发环境的 node.exe")?;
            Command::new(node)
        };
        #[cfg(not(windows))]
        let mut cmd = Command::new("node");
        cmd.arg("index.js");
        (cmd, debug_dir)
    } else {
        // release：捆绑的 node sidecar + resources/sbot
        // （资源树 = sbot 发布根：tsc 产物在 dist/，webui/skills 在根下，与 Dockerfile 同构）
        let resource_dir = sbot_resource_dir(app)?;
        let mut cmd = Command::new(node_sidecar_path()?);
        cmd.arg("dist/index.js");
        (cmd, resource_dir)
    };

    cmd.current_dir(&cwd)
        .env("SBOT_HTTP_PORT", port.to_string())
        .env("SBOT_HTTP_HOST", "127.0.0.1")
        .env("SBOT_DESKTOP", "1")
        .stdout(Stdio::null())
        .stderr(Stdio::piped());

    if cfg!(debug_assertions) {
        cmd.env("NODE_ENV", "development");
    }

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        // 独立进程组：硬杀时可 killpg 整组回收（含 node-pty 派生的 shell）
        cmd.process_group(0);
    }

    let mut child = cmd.spawn().map_err(|e| format!("启动 sbot 进程失败：{e}"))?;

    // 收集 stderr 最近 50 行，失败时展示给用户
    if let Some(stderr) = child.stderr.take() {
        let pid = child.id();
        let tail = stderr_tail.clone();
        std::thread::spawn(move || {
            for line in BufReader::new(stderr).lines().map_while(Result::ok) {
                tauri_plugin_log::log::warn!("[sbot pid={pid} stderr] {line}");
                let mut buf = tail.lock().unwrap();
                buf.push(line);
                let len = buf.len();
                if len > 50 {
                    buf.drain(..len - 50);
                }
            }
        });
    }

    Ok((child, stderr_tail))
}

/// release 模式下 resources/sbot 的位置：与 tauri.conf.json bundle.resources 的映射一致
fn sbot_resource_dir(app: &AppHandle) -> Result<PathBuf, String> {
    if let Ok(dir) = std::env::var("SBOT_DESKTOP_RESOURCE_DIR") {
        return Ok(PathBuf::from(dir));
    }
    app.path()
        .resource_dir()
        .map(|dir| dir.join("sbot"))
        .map_err(|_| "无法定位资源目录".to_string())
}

/// externalBin 打包后位于主程序同目录，Tauri 会移除构建输入文件名中的 -<triple> 后缀。
fn node_sidecar_path() -> Result<PathBuf, String> {
    let exe = std::env::current_exe().map_err(|e| format!("无法定位主程序：{e}"))?;
    let name = if cfg!(windows) { "node.exe" } else { "node" };
    let path = exe.parent().ok_or("无法定位主程序目录")?.join(name);
    if !path.is_file() {
        return Err(format!("未找到捆绑的 Node 运行时：{}", path.display()));
    }
    Ok(path)
}

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// 实例退出时关闭 Job，回收其派生进程。
#[cfg(windows)]
fn assign_job_object(child: &mut Child) -> Option<win32job::Job> {
    use std::os::windows::io::AsRawHandle;
    let mut info = win32job::ExtendedLimitInfo::new();
    info.limit_kill_on_job_close();
    let job = win32job::Job::create_with_limit_info(&info).ok()?;
    job.assign_process(child.as_raw_handle() as _).ok()?;
    Some(job)
}

fn wait_ready(
    port: u16,
    child: &mut Child,
    stderr_tail: &Arc<Mutex<Vec<String>>>,
) -> Result<(), String> {
    let deadline = Instant::now() + READY_TIMEOUT;
    while Instant::now() < deadline {
        if STOPPING.load(Ordering::Acquire) {
            return Err("Desktop 正在退出".into());
        }
        if healthy(port) {
            return Ok(());
        }
        if let Ok(Some(status)) = child.try_wait() {
            let log = stderr_tail.lock().unwrap().join("\n");
            return Err(format!("sbot 进程提前退出（{status}）\n{log}"));
        }
        std::thread::sleep(PROBE_INTERVAL);
    }
    let log = stderr_tail.lock().unwrap().join("\n");
    Err(format!("sbot 服务启动超时\n{log}"))
}

/// 最小 HTTP 客户端（避免引入 reqwest）：仅用于探活/身份校验/优雅关停，返回原始响应文本
fn http_request(
    port: u16,
    method: &str,
    path: &str,
    headers: &HashMap<&str, &str>,
    body: Option<&str>,
) -> Option<String> {
    let mut stream = TcpStream::connect_timeout(
        &std::net::SocketAddr::from(([127, 0, 0, 1], port)),
        Duration::from_millis(800),
    )
    .ok()?;
    stream
        .set_read_timeout(Some(Duration::from_secs(3)))
        .ok()?;

    let mut req = format!("{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n");
    let body = body.unwrap_or("");
    if !body.is_empty() {
        req.push_str(&format!("Content-Length: {}\r\n", body.len()));
    }
    for (k, v) in headers {
        req.push_str(&format!("{k}: {v}\r\n"));
    }
    req.push_str("\r\n");
    req.push_str(body);

    stream.write_all(req.as_bytes()).ok()?;
    let mut resp = String::new();
    stream.read_to_string(&mut resp).ok()?;
    Some(resp)
}

/// 身份校验：/api/about 返回 200 且 name 含 sbot（避免误复用占用端口的其他服务）
fn is_sbot_response(resp: &str) -> bool {
    let status_ok = resp.lines().next().is_some_and(|line| line.contains(" 200 "));
    status_ok && resp.contains("sbot")
}


impl Backend {
    fn responsive(&mut self) -> bool {
        if self.exited() {
            return false;
        }
        if healthy(self.port) {
            return true;
        }
        std::thread::sleep(PROBE_INTERVAL);
        if healthy(self.port) {
            return true;
        }
        tauri_plugin_log::log::warn!("sbot 探活失败，准备恢复（端口 {}）", self.port);
        false
    }

    fn exited(&mut self) -> bool {
        let Some(child) = self.child.as_mut() else {
            return false;
        };
        if let Ok(Some(status)) = child.try_wait() {
            tauri_plugin_log::log::warn!("sbot 后端已退出 pid={} port={} {status}", child.id(), self.port);
            self.child = None;
            return true;
        }
        false
    }

    fn shutdown_blocking(mut self) {
        if self.exited() {
            return;
        }
        let Some(mut child) = self.child.take() else {
            return;
        };

        let headers = HashMap::from([("X-Sbot-Shutdown-Source", "desktop")]);
        let _ = http_request(self.port, "POST", "/api/shutdown", &headers, None);

        let deadline = Instant::now() + Duration::from_secs(8);
        while Instant::now() < deadline {
            if let Ok(Some(status)) = child.try_wait() {
                tauri_plugin_log::log::info!("sbot 已停止 pid={} {status}", child.id());
                return;
            }
            std::thread::sleep(Duration::from_millis(100));
        }

        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            let _ = Command::new("taskkill")
                .args(["/PID", &child.id().to_string(), "/T", "/F"])
                .creation_flags(CREATE_NO_WINDOW)
                .status();
        }
        #[cfg(unix)]
        unsafe {
            libc::killpg(child.id() as libc::pid_t, libc::SIGTERM);
        }

        let deadline = Instant::now() + Duration::from_secs(3);
        while Instant::now() < deadline {
            if let Ok(Some(status)) = child.try_wait() {
                tauri_plugin_log::log::info!("sbot 已停止 pid={} {status}", child.id());
                return;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        let _ = child.kill();
        if let Ok(status) = child.wait() {
            tauri_plugin_log::log::info!("sbot 已停止 pid={} {status}", child.id());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn external(port: u16) -> Backend {
        Backend {
            port,
            child: None,
            #[cfg(windows)]
            _job: None,
        }
    }

    #[test]
    fn unexpected_exit_is_detected_once() {
        let mut child = Command::new(std::env::current_exe().unwrap())
            .arg("--invalid-test-flag")
            .stderr(Stdio::null())
            .stdout(Stdio::null())
            .spawn()
            .unwrap();
        assert!(!child.wait().unwrap().success());
        let mut backend = external(0);
        backend.child = Some(child);
        assert!(backend.exited());
        assert!(!backend.exited());
    }

    #[test]
    fn transient_failure_reuses_service() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let mut backend = external(listener.local_addr().unwrap().port());
        let server = std::thread::spawn(move || {
            for response in ["503 Busy", "200 OK"] {
                let (mut socket, _) = listener.accept().unwrap();
                let mut request = String::new();
                BufReader::new(&socket).read_line(&mut request).unwrap();
                assert!(request.starts_with("GET /api/about "));
                write!(socket, "HTTP/1.1 {response}\r\nContent-Length: 4\r\n\r\nsbot").unwrap();
            }
        });
        assert!(backend.responsive());
        server.join().unwrap();
    }

    #[test]
    fn failed_probe_does_not_stop_external_service() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let mut backend = external(listener.local_addr().unwrap().port());
        let server = std::thread::spawn(move || {
            for _ in 0..2 {
                drop(listener.accept().unwrap());
            }
            listener
        });
        assert!(!backend.responsive());
        backend.shutdown_blocking();
        let listener = server.join().unwrap();
        listener.set_nonblocking(true).unwrap();
        assert_eq!(listener.accept().unwrap_err().kind(), std::io::ErrorKind::WouldBlock);
    }
}
