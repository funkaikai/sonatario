"""独立媒体检查、单文件下载及音轨转换；不使用应用内工具。"""

from __future__ import annotations

import ipaddress
import json
import math
import os
from pathlib import Path
import shutil
import signal
import socket
import subprocess
import tempfile
import time
from urllib.parse import urlsplit


MAX_BYTES = 1024**3
MAX_SECONDS = 12 * 60 * 60
MAX_CAPTURE = 4 * 1024**2
# 只解析独立音视频容器；拒绝 concat/HLS 等可引用其他本地文件的清单。
MEDIA_FORMATS = "mov,matroska,webm,mp3,wav,flac,ogg,aac,amr,asf,avi,aiff,ape,ac3,eac3,au,mpc,mpc8,tta,wv,dsf,iff,nut,mpeg,mpegts,flv,rm,oma"


class MediaError(RuntimeError):
    """可展示给用户的媒体错误，不包含外部进程的原始日志。"""


def validate_url(value: str) -> str:
    """只接受无凭据的公网网页 URL；不把 DNS 检查当成完整下载沙箱。"""
    if not isinstance(value, str) or not value or len(value) > 8192:
        raise MediaError("媒体链接为空或过长。")
    if any(ord(char) < 32 or ord(char) == 127 for char in value):
        raise MediaError("媒体链接不能包含控制字符。")
    try:
        parsed = urlsplit(value)
        hostname = parsed.hostname
        if (
            parsed.scheme not in {"http", "https"}
            or not hostname
            or parsed.username is not None
            or parsed.password is not None
            or parsed.port not in {None, 80, 443}
        ):
            raise ValueError
        addresses = socket.getaddrinfo(hostname, parsed.port or 443, type=socket.SOCK_STREAM)
        if not addresses or any(not ipaddress.ip_address(item[4][0]).is_global for item in addresses):
            raise MediaError("媒体链接必须指向公网地址，不能使用本机或内网地址。")
    except (ValueError, UnicodeError):
        raise MediaError("请输入有效的公网 HTTP(S) 媒体链接。") from None
    except OSError:
        raise MediaError("媒体域名解析失败，请检查 DNS 或网络配置。") from None
    return value


def _media_config(config: dict) -> dict:
    value = config.get("media", {})
    if not isinstance(value, dict):
        raise MediaError("media 配置必须是对象。")
    return value


def _tool(name: str, configured: object) -> str:
    if configured and not isinstance(configured, str):
        raise MediaError(f"{name} 工具路径必须是字符串。")
    candidate = os.path.expanduser(configured) if configured else name
    found = shutil.which(candidate)
    if not found:
        if name == "yt_dlp" and not configured:
            return ""
        raise MediaError(f"未找到独立安装的 {name}，请安装或填写工具路径。")
    resolved = Path(found).resolve()
    if any(part.endswith(".app") for part in resolved.parts):
        raise MediaError(f"{name} 需要使用独立安装版本，不能引用应用安装包内的工具。")
    return str(resolved)


def check_tools(config: dict) -> dict[str, str]:
    media = _media_config(config)
    return {
        "ffmpeg": _tool("ffmpeg", media.get("ffmpeg")),
        "ffprobe": _tool("ffprobe", media.get("ffprobe")),
        "yt_dlp": _tool("yt_dlp", media.get("yt_dlp") or shutil.which("yt-dlp")),
    }


def _environment() -> dict[str, str]:
    # 不继承终端代理；仅 yt-dlp 的显式 --proxy 决定媒体代理。
    return {
        key: value for key, value in os.environ.items()
        if key.lower() not in {
            "http_proxy", "https_proxy", "all_proxy", "no_proxy", "dashscope_api_key",
            "alibaba_cloud_access_key_id", "alibaba_cloud_access_key_secret", "alibaba_cloud_security_token",
        }
    }


def _run(argv: list[str], timeout: int, directory: Path | None = None) -> bytes:
    """输出落临时文件并限制大小，不回显可能包含 Cookie/签名 URL 的 stderr。"""
    with tempfile.TemporaryFile() as stdout, tempfile.TemporaryFile() as stderr:
        try:
            process = subprocess.Popen(
                argv, stdin=subprocess.DEVNULL, stdout=stdout, stderr=stderr,
                env=_environment(), shell=False, start_new_session=os.name == "posix",
            )
        except OSError:
            raise MediaError("无法启动媒体工具，请检查路径及执行权限。") from None
        started = time.monotonic()
        try:
            while process.poll() is None:
                if time.monotonic() - started > timeout:
                    raise MediaError("媒体处理超时，请检查网络或使用较短的本地文件。")
                if stdout.tell() > MAX_CAPTURE or stderr.tell() > MAX_CAPTURE:
                    raise MediaError("媒体工具输出超过限制，已停止处理。")
                if directory is not None:
                    sizes = []
                    for item in directory.iterdir():
                        try:
                            if item.is_file():
                                sizes.append(item.stat().st_size)
                        except FileNotFoundError:
                            # 下载器可能正在将 .part 原子更名为最终文件。
                            continue
                    if any(size > MAX_BYTES for size in sizes) or sum(sizes) > MAX_BYTES * 2:
                        raise MediaError("媒体文件超过 1 GiB 限制，已停止处理。")
                time.sleep(0.1)
            if process.returncode != 0:
                raise MediaError("媒体工具执行失败；请检查链接、授权登录态、代理或文件格式。")
            if stdout.tell() > MAX_CAPTURE or stderr.tell() > MAX_CAPTURE:
                raise MediaError("媒体工具输出超过限制。")
            stdout.seek(0)
            return stdout.read(MAX_CAPTURE + 1)
        finally:
            if os.name == "posix":
                try:
                    os.killpg(process.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
            elif process.poll() is None:
                process.kill()
            process.wait()


def _proxy(value: object) -> str:
    if value is None or value == "":
        return ""
    if not isinstance(value, str) or any(char.isspace() for char in value):
        raise MediaError("媒体代理格式无效。")
    try:
        parsed = urlsplit(value)
        if (
            parsed.scheme not in {"http", "https", "socks5", "socks5h"}
            or not parsed.hostname or not parsed.port
            or parsed.username is not None or parsed.password is not None
            or parsed.path not in {"", "/"} or parsed.query or parsed.fragment
        ):
            raise ValueError
    except ValueError:
        raise MediaError("媒体代理需为 http(s)://IP:端口 或 socks5(h)://IP:端口，不含账号密码。") from None
    return value


def _download(url: str, directory: Path, config: dict, tools: dict) -> tuple[Path, str]:
    validate_url(url)
    if not tools["yt_dlp"]:
        raise MediaError("下载视频链接需要独立安装 yt-dlp，或填写 media.yt_dlp。")
    media = _media_config(config)
    common = [
        tools["yt_dlp"], "--ignore-config", "--no-plugin-dirs", "--no-playlist", "--no-cache-dir",
        "--proxy", _proxy(media.get("proxy", "")), "--socket-timeout", "30",
        "--retries", "2", "--fragment-retries", "2", "--quiet", "--no-warnings",
        "--ffmpeg-location", tools["ffmpeg"],
    ]
    cookies = media.get("cookies_file", "")
    if cookies:
        if not isinstance(cookies, str):
            raise MediaError("Cookie 文件路径格式无效。")
        cookie_path = Path(cookies).expanduser().resolve()
        if not cookie_path.is_file() or cookie_path.stat().st_size > MAX_CAPTURE:
            raise MediaError("Cookie 文件不存在或过大。")
        common += ["--cookies", str(cookie_path)]
    try:
        metadata = json.loads(_run(common + ["--dump-single-json", "--skip-download", "--flat-playlist", "--", url], 120))
    except (ValueError, TypeError):
        raise MediaError("无法解析媒体信息。") from None
    if not isinstance(metadata, dict) or metadata.get("_type") in {"playlist", "multi_video"} or "entries" in metadata:
        raise MediaError("首版只支持单个视频；请使用具体视频或单集链接。")
    if metadata.get("is_live") or metadata.get("live_status") in {"is_live", "is_upcoming"}:
        raise MediaError("首版不支持正在直播或尚未开始的视频，请选择已录制的媒体。")
    if metadata.get("duration") is not None:
        try:
            duration = float(metadata["duration"])
            if not math.isfinite(duration) or not 0 < duration <= MAX_SECONDS:
                raise ValueError
        except (ValueError, TypeError):
            raise MediaError("视频时长无效或超过 12 小时限制。") from None
    title = metadata.get("title")
    title = "".join(char for char in title if char.isprintable())[:240] if isinstance(title, str) else "链接音视频"
    _run(common + [
        "--no-simulate", "--no-progress", "--fixup", "never",
        "--format", "bestaudio/best", "--max-filesize", str(MAX_BYTES),
        "--no-overwrites", "--output", str(directory / "source.%(ext)s"), "--", url,
    ], 60 * 60, directory)
    sources = [item for item in directory.glob("source.*") if item.is_file() and item.suffix not in {".part", ".ytdl"}]
    if len(sources) != 1 or sources[0].is_symlink() or sources[0].stat().st_size > MAX_BYTES:
        raise MediaError("未获得唯一可用的媒体文件；文件可能超过大小限制。")
    return sources[0].resolve(), title or "链接音视频"


def _probe(path: Path, tool: str) -> float:
    try:
        metadata = json.loads(_run([
            tool, "-v", "error", "-protocol_whitelist", "file,pipe",
            "-format_whitelist", MEDIA_FORMATS,
            "-show_entries", "stream=codec_type:format=duration", "-of", "json", str(path),
        ], 120))
        has_audio = any(stream.get("codec_type") == "audio" for stream in metadata.get("streams", []))
        duration = float(metadata.get("format", {}).get("duration", 0))
    except (ValueError, TypeError, AttributeError):
        raise MediaError("无法读取音视频文件信息。") from None
    if not has_audio:
        raise MediaError("文件不包含可转录的音轨。")
    if not math.isfinite(duration) or duration <= 0 or duration > MAX_SECONDS:
        raise MediaError("无法确定有效音频时长，或音频超过 12 小时限制。")
    return duration


def prepare(source: dict, directory: str | Path, config: dict) -> dict:
    """输入显式本地文件或单个网页视频，返回可上传 MP3 和基本信息。"""
    tools = check_tools(config)
    destination = Path(directory).expanduser().resolve()
    if not destination.is_dir() or any(destination.iterdir()):
        raise MediaError("媒体输出目录必须是已有的空目录。")
    value = source.get("value")
    if not isinstance(value, str) or not value:
        raise MediaError("媒体来源不能为空。")
    if source.get("type") == "url":
        path, title = _download(value, destination, config, tools)
    elif source.get("type") == "file":
        path = Path(value).expanduser().resolve()
        if not path.is_file() or not 0 < path.stat().st_size <= MAX_BYTES:
            raise MediaError("本地文件不存在、为空或超过 1 GiB。")
        title = path.stem[:240]
    else:
        raise MediaError("媒体来源仅支持 file 或 url。")
    duration = _probe(path, tools["ffprobe"])
    audio = destination / "audio.mp3"
    _run([
        tools["ffmpeg"], "-nostdin", "-hide_banner", "-loglevel", "error", "-n",
        "-protocol_whitelist", "file,pipe", "-format_whitelist", MEDIA_FORMATS, "-i", str(path),
        "-map", "0:a:0", "-vn", "-ac", "1", "-ar", "16000",
        "-c:a", "libmp3lame", "-b:a", "64k", str(audio),
    ], 60 * 60, destination)
    if not audio.is_file() or not 0 < audio.stat().st_size <= MAX_BYTES:
        raise MediaError("音轨转换未生成有效文件。")
    return {"audio_path": str(audio), "duration_seconds": duration, "title": title}
