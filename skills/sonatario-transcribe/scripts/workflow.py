"""持久化任务编排。恢复只查询已有任务，不重新提交收费任务。"""
from __future__ import annotations

import json
import os
import re
import tempfile
import time
import uuid
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

from cloud import Bailian, CloudError
from configuration import ConfigError, atomic_json
from media import prepare, validate_url


class TaskError(Exception):
    pass


def now() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


def emit(event: str, **fields) -> None:
    print(json.dumps({"event": event, **fields}, ensure_ascii=False), flush=True)


def safe_source(source: dict) -> dict:
    if source["type"] == "file":
        return {"type": "file", "value": str(Path(source["value"]).expanduser().resolve())}
    parts = urlsplit(source["value"])
    # 仅保留定位视频/分集的常见参数；不持久化其他跟踪或签名参数。
    query = urlencode([(k, v) for k, v in parse_qsl(parts.query) if k in {"v", "p"}])
    # 即使调用方尚未验证，也不能将 user:password@host 写入记录。
    host = parts.hostname or ""
    host = f"[{host}]" if ":" in host else host
    return {"type": "url", "value": urlunsplit((parts.scheme, host, parts.path, query, ""))}


def save(job: Path, state: dict) -> None:
    state["updated_at"] = now()
    atomic_json(job / "task.json", state)


def read_state(job: Path) -> dict:
    file = job / "task.json"
    if file.is_symlink() or not file.is_file() or file.stat().st_size > 128 * 1024:
        raise TaskError("任务记录不存在或不是有效的普通文件。")
    try:
        state = json.loads(file.read_text(encoding="utf-8"))
        if state["version"] != 1 or not re.fullmatch(r"[a-f0-9]{32}", state["id"]):
            raise ValueError()
        if not isinstance(state.get("status"), str) or not isinstance(state.get("storage"), dict):
            raise ValueError()
        return state
    except (ValueError, KeyError, TypeError, UnicodeError):
        raise TaskError("任务记录格式不正确。") from None


@contextmanager
def job_lock(job: Path):
    """系统文件锁在进程结束时自动释放，崩溃后不遗留无法恢复的锁。"""
    lock = job / ".lock"
    descriptor = os.open(lock, os.O_CREAT | os.O_RDWR | getattr(os, "O_NOFOLLOW", 0), 0o600)
    try:
        if os.name != "posix":
            raise TaskError("首版任务锁需要 macOS 或 Linux。")
        import fcntl
        try:
            fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise TaskError("此任务正在由另一个进程处理，请勿同时恢复或清理。") from None
        yield
    finally:
        os.close(descriptor)


def storage_identity(config: dict) -> dict:
    return {key: config["oss"][key] for key in ("region", "bucket", "prefix")}


def verify_config(state: dict, config: dict) -> None:
    expected = {"region": config["bailian"]["region"], "workspace_id": config["bailian"]["workspace_id"]}
    if state["storage"]["identity"] != storage_identity(config) or state["service"] != expected:
        raise ConfigError("当前配置的业务空间或 OSS 位置与任务记录不一致，请使用创建此任务的配置。")
    expected_key = config["oss"]["prefix"] + state["id"] + "/audio.mp3"
    if state["storage"].get("key") != expected_key:
        raise TaskError("任务对象路径与本任务标识不匹配，停止访问。")


def cleanup_object(job: Path, state: dict, client: Bailian) -> None:
    storage = state["storage"]
    if storage.get("deleted_at") or not storage.get("upload_started"):
        return
    try:
        client.delete(storage["key"])
    except CloudError as error:
        storage["cleanup_error"] = error.code
        save(job, state)
        emit("cleanup_pending", code=error.code, message="临时对象未删除，请稍后执行 cleanup；也可由 OSS 生命周期清理。")
    else:
        storage["deleted_at"] = now()
        storage.pop("cleanup_error", None)
        save(job, state)


def persist_result(job: Path, state: dict, result: dict) -> None:
    # 输出内容只来自识别结果的白名单字段，不保存云端签名地址。
    atomic_json(job / "transcript.json", result)
    text_file = job / "transcript.txt"
    descriptor, name = tempfile.mkstemp(prefix=".transcript-", dir=job)
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8") as output:
            output.write(result["text"])
            output.write("\n")
            output.flush()
            os.fsync(output.fileno())
        os.replace(name, text_file)
    finally:
        Path(name).unlink(missing_ok=True)
    state["outputs"] = {"raw_json": "transcript.json", "raw_text": "transcript.txt"}
    state["status"] = "succeeded"
    state["completed_at"] = now()
    save(job, state)


def poll(job: Path, state: dict, client: Bailian, wait_seconds: int) -> None:
    deadline = time.monotonic() + wait_seconds
    while True:
        response = client.query(state["remote_task_id"])
        status = response["status"]
        state["remote_status"] = status
        save(job, state)
        emit("cloud_status", status=status)
        if status == "SUCCEEDED":
            result = client.fetch(response["result_url"])
            persist_result(job, state, result)
            cleanup_object(job, state, client)
            emit("completed", job=str(job), outputs=state["outputs"])
            return
        if status in {"FAILED", "CANCELED", "CANCELLED"}:
            state["status"] = "failed"
            state["error_code"] = response.get("error_code", "CLOUD_TASK_FAILED")
            save(job, state)
            cleanup_object(job, state, client)
            raise TaskError("云端任务失败，错误代码见 task.json；原任务不会自动重新提交。")
        if status not in {"PENDING", "RUNNING"}:
            raise TaskError("云端返回未知状态；保留任务 ID，请稍后恢复查询。")
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            emit("pending", job=str(job), message="已保存任务 ID；使用 resume 继续查询，不会重新上传或提交。")
            return
        time.sleep(min(5, remaining))


def run(source: dict, job: Path, config: dict, wait_seconds: int) -> None:
    client = Bailian(config)  # 配置不完整时，在下载/创建任务前退出。
    if source["type"] == "url":
        validate_url(source["value"])
    job = job.expanduser().absolute()
    job.mkdir(parents=True, exist_ok=False, mode=0o700)
    os.chmod(job, 0o700)
    identifier = uuid.uuid4().hex
    state = {
        "version": 1, "id": identifier, "created_at": now(), "status": "preparing",
        "engine": "bailian", "model": config["bailian"]["model"],
        "diarization": config["bailian"]["diarization"], "source": safe_source(source),
        "service": {key: config["bailian"][key] for key in ("region", "workspace_id")},
        "storage": {"identity": storage_identity(config), "key": config["oss"]["prefix"] + identifier + "/audio.mp3"},
        "remote_task_id": None, "outputs": {},
    }
    with job_lock(job):
        save(job, state)
        try:
            emit("preparing", job=str(job))
            media_directory = job / "media"
            media_directory.mkdir(mode=0o700)
            media = prepare(source, media_directory, config)
            if state["diarization"] and media["duration_seconds"] > 7200:
                raise TaskError("开启说话人分离时音频不能超过两小时；请先分段或关闭 diarization。")
            state["duration_seconds"] = media["duration_seconds"]
            # 网页标题可能携带任意文字；本地文件名已保存在 source，不持久化外部标题。
            state["status"] = "uploading"
            state["storage"]["upload_started"] = True
            state["storage"]["url_expires_at"] = (datetime.now(timezone.utc) + timedelta(days=1)).isoformat()
            save(job, state)
            emit("uploading")
            signed_url = client.upload(Path(media["audio_path"]), state["storage"]["key"])
            state["status"] = "submitting"
            save(job, state)  # 必须先落盘：这里崩溃时，恢复不能重新 POST。
            emit("submitting")
            try:
                identifier = client.submit(signed_url, state["model"], state["diarization"])
            except CloudError as error:
                state["status"] = "submission_unknown" if error.uncertain else "failed"
                state["error_code"] = error.code
                save(job, state)
                if not error.uncertain:
                    cleanup_object(job, state, client)
                raise
            state["remote_task_id"] = identifier
            state["status"] = "submitted"
            save(job, state)
            del signed_url
            poll(job, state, client, wait_seconds)
        except BaseException:
            # submitting/submitted 保留；避免将中断错误标记成可安全重提的失败。
            if state["status"] in {"preparing", "uploading"}:
                state["status"] = "interrupted_before_submit"
                save(job, state)
                cleanup_object(job, state, client)
            emit("interrupted", job=str(job), status=state["status"])
            raise


def resume(job: Path, config: dict, wait_seconds: int) -> None:
    job = job.expanduser().resolve(strict=True)
    with job_lock(job):
        state = read_state(job)
        verify_config(state, config)
        client = Bailian(config)
        if state["status"] == "succeeded":
            cleanup_object(job, state, client)
            emit("completed", job=str(job), outputs=state["outputs"])
        elif state.get("remote_task_id"):
            if state["status"] == "failed":
                raise TaskError("此任务已失败；resume 不会创建新任务。")
            poll(job, state, client, wait_seconds)
        elif state["status"] in {"submitting", "submission_unknown"}:
            raise TaskError("提交结果不明确；请在百炼控制台核实，禁止自动重提。可确认任务 ID 后用 resume --task-id 接回。")
        else:
            raise TaskError("此任务未取得云端任务 ID，不能恢复查询；可清理临时对象后重新发起。")


def attach_task_id(job: Path, config: dict, identifier: str) -> None:
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", identifier):
        raise TaskError("云端任务 ID 格式无效。")
    with job_lock(job):
        state = read_state(job)
        verify_config(state, config)
        if state.get("remote_task_id") or state["status"] not in {"submitting", "submission_unknown"}:
            raise TaskError("仅能为提交结果不明、尚无任务 ID 的记录接回已确认的云端任务。")
        state["remote_task_id"] = identifier
        state["status"] = "submitted"
        save(job, state)


def cleanup(job: Path, config: dict) -> None:
    job = job.expanduser().resolve(strict=True)
    with job_lock(job):
        state = read_state(job)
        verify_config(state, config)
        if state["status"] not in {"succeeded", "failed", "interrupted_before_submit", "preparing", "uploading"}:
            raise TaskError("云端可能仍使用此音频；请先 resume 获取终态。提交结果不明时请先在控制台核实。")
        cleanup_object(job, state, Bailian(config))
        emit("cleanup", deleted=bool(state["storage"].get("deleted_at")))
