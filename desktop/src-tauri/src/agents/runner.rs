//! Bounded pipes, independent process groups, and cancellation including queued work.
use super::types::AgentError;
use std::{
    collections::HashMap,
    path::Path,
    process::{ExitStatus, Stdio},
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};
use tokio::{
    io::{AsyncBufReadExt, AsyncRead, AsyncWriteExt, BufReader},
    process::{Child, Command},
    sync::{mpsc, Semaphore},
};

const MAX_LINE: usize = 1_048_576;
const MAX_OUTPUT: usize = 8_388_608;

#[derive(Clone, Default)]
pub struct Cancellation(Arc<AtomicBool>);

impl Cancellation {
    pub fn cancel(&self) {
        self.0.store(true, Ordering::SeqCst);
    }
    pub fn check(&self) -> Result<(), AgentError> {
        if self.0.load(Ordering::SeqCst) {
            Err(AgentError::cancelled())
        } else {
            Ok(())
        }
    }
}

struct Entry {
    cancel: Cancellation,
    active: bool,
    created: Instant,
}

pub struct AgentState {
    requests: Mutex<HashMap<String, Entry>>,
    processes: Mutex<HashMap<String, u32>>,
    slots: Semaphore,
    stopping: AtomicBool,
}

impl Default for AgentState {
    fn default() -> Self {
        Self {
            requests: Mutex::new(HashMap::new()),
            processes: Mutex::new(HashMap::new()),
            slots: Semaphore::new(2),
            stopping: AtomicBool::new(false),
        }
    }
}

impl AgentState {
    pub fn begin(&self, id: &str) -> Result<Cancellation, AgentError> {
        if self.stopping.load(Ordering::SeqCst) {
            return Err(AgentError::cancelled());
        }
        let mut requests = self.requests.lock().map_err(|_| state_error())?;
        requests.retain(|_, value| value.active || value.created.elapsed() < Duration::from_secs(60));
        if requests.get(id).is_some_and(|entry| entry.active) {
            return Err(AgentError::new("duplicate_request", "相同 Agent 任务正在运行。"));
        }
        if requests.len() >= 128 {
            return Err(AgentError::new("busy", "Agent 等待任务过多，请稍后重试。"));
        }
        let entry = requests.entry(id.into()).or_insert_with(|| Entry {
            cancel: Cancellation::default(),
            active: false,
            created: Instant::now(),
        });
        entry.cancel.check()?;
        entry.active = true;
        Ok(entry.cancel.clone())
    }

    pub fn finish(&self, id: &str) {
        if let Ok(mut map) = self.requests.lock() {
            map.remove(id);
        }
        self.process(id, None);
    }

    pub fn cancel(&self, id: &str) -> Result<(), AgentError> {
        let mut requests = self.requests.lock().map_err(|_| state_error())?;
        requests.retain(|_, entry| entry.active || entry.created.elapsed() < Duration::from_secs(60));
        if requests.len() >= 128 && !requests.contains_key(id) {
            return Err(AgentError::new("busy", "Agent 等待任务过多。"));
        }
        requests
            .entry(id.into())
            .or_insert_with(|| Entry {
                cancel: Cancellation::default(),
                active: false,
                created: Instant::now(),
            })
            .cancel
            .cancel();
        Ok(())
    }

    pub fn cancel_all(&self) {
        self.stopping.store(true, Ordering::SeqCst);
        if let Ok(requests) = self.requests.lock() {
            for entry in requests.values() {
                entry.cancel.cancel();
            }
        }
        if let Ok(processes) = self.processes.lock() {
            for pid in processes.values() {
                kill_group(Some(*pid));
            }
        }
    }

    pub fn process(&self, id: &str, pid: Option<u32>) {
        if let Ok(mut processes) = self.processes.lock() {
            if let Some(pid) = pid {
                if self.stopping.load(Ordering::SeqCst) {
                    kill_group(Some(pid));
                } else {
                    processes.insert(id.into(), pid);
                }
            } else {
                processes.remove(id);
            }
        }
    }

    pub async fn acquire(&self, cancel: &Cancellation) -> Result<tokio::sync::SemaphorePermit<'_>, AgentError> {
        let acquire = self.slots.acquire();
        tokio::pin!(acquire);
        loop {
            cancel.check()?;
            tokio::select! {
                result = &mut acquire => return result.map_err(|_| state_error()),
                _ = tokio::time::sleep(Duration::from_millis(40)) => {},
            }
        }
    }
}

fn state_error() -> AgentError {
    AgentError::new("internal_error", "Agent 状态暂不可用。")
}

pub fn command(executable: &Path) -> Command {
    let mut cmd = Command::new(executable);
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.as_std_mut().process_group(0);
    }
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    cmd
}

struct Process {
    child: Child,
    pid: Option<u32>,
    reaped: bool,
}

impl Process {
    async fn stop(&mut self) {
        if !self.reaped {
            kill_group(self.pid);
            let _ = self.child.kill().await;
            let _ = self.child.wait().await;
            self.reaped = true;
        }
    }
}

impl Drop for Process {
    fn drop(&mut self) {
        if !self.reaped {
            kill_group(self.pid);
            let _ = self.child.start_kill();
        }
    }
}

fn kill_group(pid: Option<u32>) {
    #[cfg(unix)]
    if let Some(pid) = pid {
        // The process group is created by us and cannot name a caller's session.
        let _ = std::process::Command::new("/bin/kill")
            .args(["-KILL", "--", &format!("-{pid}")])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
    #[cfg(not(unix))]
    let _ = pid;
}

enum Pipe {
    Line(bool, String),
    Closed,
    Failed(AgentError),
}

struct Tasks(Vec<tokio::task::JoinHandle<()>>);
impl Drop for Tasks {
    fn drop(&mut self) {
        for task in &self.0 {
            task.abort();
        }
    }
}

async fn pipe(reader: impl AsyncRead + Unpin, stdout: bool, tx: mpsc::Sender<Pipe>, bytes: Arc<AtomicUsize>) {
    let mut reader = BufReader::new(reader);
    let mut line = Vec::new();
    loop {
        let buffer = match reader.fill_buf().await {
            Ok(buffer) => buffer,
            Err(_) => {
                let _ = tx
                    .send(Pipe::Failed(AgentError::new("io_error", "读取 CLI 输出失败。")))
                    .await;
                return;
            }
        };
        if buffer.is_empty() {
            if !line.is_empty() && send_line(&tx, stdout, &line).await.is_err() {
                return;
            }
            let _ = tx.send(Pipe::Closed).await;
            return;
        }
        let newline = buffer.iter().position(|&byte| byte == b'\n');
        let consumed = newline.map_or(buffer.len(), |end| end + 1);
        if line.len().saturating_add(consumed) > MAX_LINE
            || bytes.fetch_add(consumed, Ordering::Relaxed).saturating_add(consumed) > MAX_OUTPUT
        {
            let _ = tx
                .send(Pipe::Failed(AgentError::new("output_limit", "CLI 输出超过大小限制。")))
                .await;
            return;
        }
        line.extend_from_slice(&buffer[..consumed]);
        reader.consume(consumed);
        if newline.is_some() {
            if send_line(&tx, stdout, &line).await.is_err() {
                return;
            }
            line.clear();
        }
    }
}

async fn send_line(tx: &mpsc::Sender<Pipe>, stdout: bool, line: &[u8]) -> Result<(), ()> {
    let text = if stdout {
        match String::from_utf8(line.to_vec()) {
            Ok(text) => text,
            Err(_) => {
                let _ = tx.send(Pipe::Failed(AgentError::protocol())).await;
                return Err(());
            }
        }
    } else {
        String::from_utf8_lossy(line).into_owned()
    };
    tx.send(Pipe::Line(stdout, text)).await.map_err(|_| ())
}

pub async fn run(
    cmd: Command,
    input: String,
    timeout: Duration,
    cancel: &Cancellation,
    on_spawn: impl FnMut(Option<u32>),
    on_line: impl FnMut(&str) -> Result<(), AgentError>,
) -> Result<(ExitStatus, String), AgentError> {
    run_with_stderr(cmd, input, timeout, cancel, on_spawn, on_line, |_| {}).await
}

pub async fn run_with_stderr(
    mut cmd: Command,
    input: String,
    timeout: Duration,
    cancel: &Cancellation,
    mut on_spawn: impl FnMut(Option<u32>),
    mut on_line: impl FnMut(&str) -> Result<(), AgentError>,
    mut on_stderr: impl FnMut(&str),
) -> Result<(ExitStatus, String), AgentError> {
    cancel.check()?;
    let child = cmd
        .spawn()
        .map_err(|_| AgentError::new("spawn_failed", "无法启动 CLI，请检查可执行文件和运行环境。"))?;
    let pid = child.id();
    let mut process = Process {
        child,
        pid,
        reaped: false,
    };
    on_spawn(pid);
    let stdout = process.child.stdout.take().ok_or_else(state_error)?;
    let stderr = process.child.stderr.take().ok_or_else(state_error)?;
    let mut stdin = process.child.stdin.take().ok_or_else(state_error)?;
    let (tx, mut rx) = mpsc::channel(64);
    let bytes = Arc::new(AtomicUsize::new(0));
    let writer_tx = tx.clone();
    let _tasks = Tasks(vec![
        tokio::spawn(pipe(stdout, true, tx.clone(), bytes.clone())),
        tokio::spawn(pipe(stderr, false, tx, bytes)),
        tokio::spawn(async move {
            // A CLI can terminate before reading stdin; its exit/protocol still determines failure.
            if stdin.write_all(input.as_bytes()).await.is_err() {
                let _ = writer_tx
                    .send(Pipe::Failed(AgentError::new("input_failed", "CLI 未能接收任务文本。")))
                    .await;
            }
            let _ = stdin.shutdown().await;
        }),
    ]);
    let deadline = tokio::time::Instant::now() + timeout;
    let mut closed = 0;
    let mut status = None;
    let mut error_text = String::new();
    let result = async {
        loop {
            cancel.check()?;
            if status.is_none() {
                status = process.child.try_wait().map_err(|_| AgentError::new("io_error", "无法读取 CLI 退出状态。"))?;
                if status.is_some() { kill_group(pid); }
            }
            if closed == 2 && status.is_some() { break; }
            tokio::select! {
                biased;
                _ = tokio::time::sleep_until(deadline) => return Err(AgentError::new("timeout", "CLI 响应超时，请稍后重试。")),
                event = rx.recv(), if closed < 2 => match event {
                    Some(Pipe::Line(true, line)) => on_line(line.trim_end_matches(['\r', '\n']))?,
                    Some(Pipe::Line(false, line)) => {
                        on_stderr(line.trim_end_matches(['\r', '\n']));
                        if error_text.len() < 16_384 { error_text.extend(line.chars().take(16_384 - error_text.len())); }
                    },
                    Some(Pipe::Closed) => closed += 1,
                    Some(Pipe::Failed(error)) => return Err(error),
                    None => closed = 2,
                },
                _ = tokio::time::sleep(Duration::from_millis(40)) => {},
            }
        }
        cancel.check()?;
        Ok((status.ok_or_else(state_error)?, error_text))
    }.await;
    process.stop().await;
    on_spawn(None);
    result
}

pub async fn capture(mut cmd: Command, cancel: &Cancellation) -> Result<String, AgentError> {
    cmd.stdin(Stdio::piped());
    let mut output = String::new();
    let (status, _) = run(
        cmd,
        String::new(),
        Duration::from_secs(5),
        cancel,
        |_| {},
        |line| {
            if output.len() + line.len() > 262_144 {
                return Err(AgentError::new("output_limit", "CLI 检测输出过大。"));
            }
            output.push_str(line);
            output.push('\n');
            Ok(())
        },
    )
    .await?;
    if !status.success() {
        return Err(AgentError::new("probe_failed", "CLI 检测失败，请在终端检查安装。"));
    }
    Ok(output)
}
