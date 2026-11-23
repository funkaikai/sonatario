# /// script
# requires-python = ">=3.11"
# dependencies = []
# ///
"""用应用下载器和显式本机代理验证保存的 B 站链接；只输出固定诊断分类。"""
import argparse
import json
import os
from pathlib import Path
import re
import signal
import subprocess
import tempfile
import time
from urllib.parse import urlsplit

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]


def cookie_snapshot(source: Path, target: Path) -> None:
    if source.stat().st_size > 1024 * 1024:
        raise ValueError("Cookie 文件超过 1 MB 上限")
    rows = ["# Netscape HTTP Cookie File"]
    for row in source.read_text(encoding="utf-8-sig").splitlines():
        if not row or (row.startswith("#") and not row.startswith("#HttpOnly_")):
            continue
        fields = row.removeprefix("#HttpOnly_").split("\t")
        if len(fields) != 7:
            raise ValueError("Cookie 文件必须采用 Netscape 格式")
        domain = fields[0].lstrip(".").lower()
        if domain == "bilibili.com" or domain.endswith(".bilibili.com"):
            rows.append(row)
    if len(rows) == 1:
        raise ValueError("文件中没有 B 站 Cookie")
    target.write_text("\n".join(rows) + "\n", encoding="utf-8")
    target.chmod(0o600)


def run_bounded(argv: list[str], timeout: int, env: dict[str, str]) -> tuple[int, str]:
    process = subprocess.Popen(
        argv, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, env=env,
        text=True, errors="replace", start_new_session=True,
    )
    try:
        output, _ = process.communicate(timeout=timeout)
    except subprocess.TimeoutExpired:
        os.killpg(process.pid, signal.SIGKILL)
        output, _ = process.communicate()
        return 124, output
    return process.returncode, output


def safe_diagnostics(output: str) -> dict:
    lower = output.lower()
    stages = []
    for marker, label in [
        ("downloading webpage", "webpage"),
        ("downloading wbi sign", "wbi_sign"),
        ("downloading video formats", "formats"),
        ("vibe_title:", "media_download"),
        ("vibe_preparing", "postprocessing"),
    ]:
        if marker in lower:
            stages.append(label)
    signatures = []
    for marker, label in [
        ("unexpected_eof_while_reading", "TLS_UNEXPECTED_EOF"),
        ("connection reset", "CONNECTION_RESET"),
        ("connection aborted", "CONNECTION_ABORTED"),
        ("connection refused", "CONNECTION_REFUSED"),
        ("proxyerror", "PROXY_ERROR"),
        ("tunnel connection failed", "PROXY_TUNNEL_ERROR"),
        ("certificate_verify_failed", "TLS_CERTIFICATE_VERIFY_FAILED"),
        ("timed out", "TIMEOUT"),
        ("unable to download video info", "BILIBILI_PLAY_INFO_ERROR"),
        ("requested format is not available", "FORMAT_UNAVAILABLE"),
        ("does not look like a netscape", "INVALID_COOKIE_FILE"),
    ]:
        if marker in lower:
            signatures.append(label)
    statuses = sorted(set(re.findall(r"(?:http error |http status |http/\S+ )(\d{3})", lower)))
    media_hosts = sorted({urlsplit(line.removeprefix("VIBE_MEDIA_URL:")).hostname
                          for line in output.splitlines() if line.startswith("VIBE_MEDIA_URL:")})
    return {"stages": stages, "error_signatures": signatures, "http_statuses": statuses,
            "media_hosts": media_hosts, "error_reported": "error:" in lower}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cookies", type=Path, help="仅使用用户明确授权的 Netscape Cookie 文件")
    parser.add_argument("--url", help="不传时使用已保存的 B 站测试链接")
    parser.add_argument("--http-handler", choices=["default", "urllib"], default="default")
    parser.add_argument("--downloader", choices=["native", "curl"], default="native")
    parser.add_argument("--timeout", type=int, default=180)
    args = parser.parse_args()
    fixture = json.loads((HERE / "bilibili-proxy-test-2026-11-05.json").read_text())
    url = args.url or fixture["url"]
    host = urlsplit(url).hostname or ""
    if urlsplit(url).scheme != "https" or not any(
        host == domain or host.endswith("." + domain) for domain in ["bilibili.com", "youtube.com", "youtu.be"]
    ):
        parser.error("只接受 B 站或 YouTube HTTPS 测试链接")
    if args.cookies and host != "bilibili.com" and not host.endswith(".bilibili.com"):
        parser.error("此诊断脚本的授权 Cookie 仅供 B 站使用")
    downloader = Path.home() / "Library/Application Support/com.funkaikai.vibe-qwen/yt-dlp_macos"
    ffmpeg = ROOT / "target/release/bundle/macos/Vibe Qwen.app/Contents/MacOS/ffmpeg"
    if not downloader.is_file() or not ffmpeg.is_file():
        parser.error("未找到应用下载器或包内 FFmpeg")
    env = {key: value for key, value in os.environ.items() if not key.lower().endswith("_proxy")}
    with tempfile.TemporaryDirectory(prefix="vibe-bilibili-proxy-probe-") as temporary:
        directory = Path(temporary)
        argv = [
            str(downloader), "--ignore-config", "--no-cache-dir", "--no-playlist", "--no-warnings",
            "--newline", "--progress", "--no-simulate", "--proxy", fixture["proxy"],
            "--socket-timeout", "20", "--retries", "0", "--fragment-retries", "0",
            "--extractor-retries", "0", "--abort-on-unavailable-fragments",
            "--concurrent-fragments", "1", "--max-filesize", "2G", "--match-filter", "duration <=? 14400",
            "--progress-template", "download:VIBE_PROGRESS:%(progress._percent_str)s",
            "--print", "before_dl:VIBE_TITLE:%(title)j",
            "--print", "before_dl:VIBE_MEDIA_URL:%(url)s",
            "--print", "post_process:VIBE_PREPARING %(ext)s",
            "--restrict-filenames", "--no-mtime", "-f", "bestaudio/best", "-x", "--audio-format", "m4a",
            "--ffmpeg-location", str(ffmpeg), "-o", str(directory / "media.%(ext)s"),
        ]
        if args.cookies:
            cookie_snapshot(args.cookies, directory / "cookies.txt")
            argv.extend(["--cookies", str(directory / "cookies.txt")])
        if args.http_handler == "urllib":
            argv.extend(["--compat-options", "prefer-legacy-http-handler"])
        if args.downloader == "curl":
            argv.extend(["--downloader", "curl", "--downloader-args", "curl:--retry 0 --connect-timeout 20 --max-time 120"])
        argv.extend(["--", url])
        print(json.dumps({"proxy": fixture["proxy"], "authenticated": bool(args.cookies),
                          "http_handler": args.http_handler,
                          "downloader": args.downloader,
                          "url": url, "starting": True}), flush=True)
        started = time.monotonic()
        code, output = run_bounded(argv, args.timeout, env)
        result = {"exit_code": code, "seconds": round(time.monotonic() - started, 2),
                  **safe_diagnostics(output)}
        audio = directory / "media.m4a"
        if code == 0 and audio.is_file():
            verify_code, _ = run_bounded(
                [str(ffmpeg), "-v", "error", "-i", str(audio), "-map", "0:a:0", "-f", "null", "-"], 60, env,
            )
            result.update(audio_bytes=audio.stat().st_size, audio_decodable=verify_code == 0)
        print(json.dumps(result), flush=True)
        return code


if __name__ == "__main__":
    raise SystemExit(main())
