"""百炼文件转录及私有 OSS 传输；仅依赖 Python 标准库。"""

from __future__ import annotations

import hashlib
import hmac
import http.client
import ipaddress
import json
import math
import re
import socket
import ssl
import urllib.error
import urllib.parse
import urllib.request
import uuid
from datetime import datetime, timezone
from pathlib import Path

MAX_RESPONSE = 32 * 1024 * 1024
MAX_AUDIO = 1024 * 1024 * 1024
MODEL = "qwen-audio-3.1-asr-flash-filetrans"
UNSIGNED = "UNSIGNED-PAYLOAD"
SAFE_CODES = {
    "InvalidApiKey", "InvalidParameter", "InvalidInput", "AccessDenied",
    "Throttling", "QuotaExhausted", "ModelNotFound", "InvalidTask",
    "InternalError", "FILE_DOWNLOAD_FAILED", "FILE_PARSE_FAILED",
    "DATA_INSPECTION_FAILED", "TIMEOUT", "InvalidParameter.UnsupportedFormat",
}


class CloudError(Exception):
    """可安全展示的错误；uncertain 表示无法确定收费任务是否创建。"""

    def __init__(self, code: str, message: str = "", *, uncertain: bool = False):
        self.code = code
        self.uncertain = uncertain
        super().__init__(message or code)


def _fail(message: str) -> None:
    raise CloudError("InvalidConfig", message)


def _text(value, label: str, *, optional: bool = False) -> str:
    if not isinstance(value, str) or len(value) > 8192:
        _fail(f"{label} 必须为字符串")
    value = value.strip()
    if (not value and not optional) or any(ord(ch) < 32 for ch in value):
        _fail(f"{label} 未填写或包含无效字符")
    return value


def _query(params: dict) -> str:
    encode = lambda s: urllib.parse.quote(str(s), safe="-_.~")
    return "&".join(f"{key}={value}" for key, value in sorted(
        (encode(k), encode(v)) for k, v in params.items()
    ))


def _provider_code(value) -> str:
    return value if isinstance(value, str) and value in SAFE_CODES else "ProviderError"


def _public_host(host: str) -> None:
    try:
        addresses = socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)
        if not addresses or any(not ipaddress.ip_address(item[4][0]).is_global
                                for item in addresses):
            raise CloudError("UnsafeAddress", "云端域名未解析到公网地址，请检查 DNS 或代理设置")
    except (socket.gaierror, ValueError, OSError):
        raise CloudError("DnsError", "无法解析云端域名，请检查网络或 DNS") from None


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        # 带授权头的请求与签名 URL 都不得跳转到其他主机。
        return None


class _ExplicitProxy(urllib.request.ProxyHandler):
    def proxy_open(self, req, proxy, protocol):
        # urllib 默认即使显式配置代理也会读取 no_proxy；本配置不受环境覆盖。
        parsed = urllib.parse.urlsplit(proxy)
        req.set_proxy(parsed.netloc, parsed.scheme)
        return None


class Bailian:
    def __init__(self, config: dict):
        try:
            cloud, oss = config["bailian"], config["oss"]
            self.api_key = _text(cloud.get("api_key", ""), "百炼 API Key")
            self.workspace = _text(cloud.get("workspace_id", ""), "业务空间 ID", optional=True)
            if self.workspace and (len(self.workspace) > 63 or not re.fullmatch(
                    r"[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?", self.workspace)):
                _fail("业务空间 ID 格式不正确")
            if cloud.get("region", "cn-beijing") != "cn-beijing":
                _fail("首版仅支持北京地域的百炼文件转录")
            if cloud.get("model", MODEL) != MODEL:
                _fail("首版仅支持 qwen-audio-3.1-asr-flash-filetrans")
            self.region = _text(oss.get("region", "cn-beijing"), "OSS 地域")
            if not re.fullmatch(r"[a-z]{2}-[a-z0-9-]{2,40}", self.region):
                _fail("OSS 地域格式不正确")
            self.bucket = _text(oss.get("bucket", ""), "OSS Bucket")
            if not re.fullmatch(r"[a-z0-9][a-z0-9-]{1,61}[a-z0-9]", self.bucket):
                _fail("OSS Bucket 名称格式不正确")
            self.prefix = _text(oss.get("prefix", "sonatario-transcribe/"), "OSS 对象前缀")
            if (not self.prefix.endswith("/") or len(self.prefix) > 200
                    or not re.fullmatch(r"[A-Za-z0-9_/-]+", self.prefix)
                    or any(part in ("", ".", "..") for part in self.prefix[:-1].split("/"))):
                _fail("OSS 前缀应为专用相对路径并以 / 结尾")
            self.access_id = _text(oss.get("access_key_id", ""), "OSS AccessKey ID")
            self.access_secret = _text(oss.get("access_key_secret", ""), "OSS AccessKey Secret")
            self.security_token = _text(oss.get("security_token", ""), "OSS Security Token", optional=True)
            self.api_host = (f"{self.workspace}.cn-beijing.maas.aliyuncs.com" if self.workspace
                             else "dashscope.aliyuncs.com")
            self.oss_host = f"{self.bucket}.oss-{self.region}.aliyuncs.com"
            proxy = _text(config.get("cloud_proxy", ""), "云端代理", optional=True)
            if proxy:
                parsed = urllib.parse.urlsplit(proxy)
                if (parsed.scheme not in ("http", "https") or not parsed.hostname
                        or parsed.username or parsed.password or parsed.query or parsed.fragment
                        or parsed.path not in ("", "/") or not parsed.port):
                    _fail("云端代理应为 HTTP(S) 地址和端口，不包含账号或路径")
            self.opener = urllib.request.build_opener(
                _ExplicitProxy({"http": proxy, "https": proxy}) if proxy
                else urllib.request.ProxyHandler({}),
                _NoRedirect(),
                urllib.request.HTTPSHandler(context=ssl.create_default_context()),
            )
        except (KeyError, AttributeError, TypeError, ValueError):
            _fail("百炼或 OSS 配置格式不正确")

    def _request(self, method: str, url: str, headers: dict | None = None,
                 data=None, *, timeout: int = 60) -> bytes:
        try:
            parsed = urllib.parse.urlsplit(url)
            if (parsed.scheme != "https" or not parsed.hostname or parsed.username
                    or parsed.password or parsed.fragment or parsed.port not in (None, 443)):
                raise ValueError()
        except ValueError:
            raise CloudError("UnsafeAddress", "云端地址格式不正确") from None
        host = parsed.hostname.lower()
        result_host = host.endswith(".oss-cn-beijing.aliyuncs.com")
        if host not in (self.api_host, self.oss_host) and not result_host:
            raise CloudError("UnsafeAddress", "拒绝访问非预期的云端地址")
        if headers and any(k.lower() == "authorization" for k in headers) and host not in (
                self.api_host, self.oss_host):
            raise CloudError("UnsafeAddress", "授权头不能发送到结果下载地址")
        _public_host(host)
        try:
            request = urllib.request.Request(url, data=data, headers=headers or {}, method=method)
            with self.opener.open(request, timeout=timeout) as response:
                body = response.read(MAX_RESPONSE + 1)
                if len(body) > MAX_RESPONSE:
                    raise CloudError("ResponseTooLarge", "云端响应超过 32 MiB 限制", uncertain=True)
                return body
        except urllib.error.HTTPError as exc:
            status = exc.code
            exc.close()
            raise CloudError(f"HTTP_{status}", f"云端请求失败（HTTP {status}）",
                             uncertain=status >= 500 or status == 408) from None
        except (urllib.error.URLError, TimeoutError, OSError, ValueError, http.client.HTTPException):
            raise CloudError("NetworkError", "云端连接失败或超时，请检查网络与云端代理",
                             uncertain=True) from None

    def _json(self, method: str, url: str, headers: dict | None = None, data=None) -> dict:
        payload = self._request(method, url, headers, data)
        try:
            result = json.loads(payload)
            if not isinstance(result, dict):
                raise ValueError()
            return result
        except (ValueError, UnicodeError):
            raise CloudError("InvalidResponse", "云端未返回有效 JSON 对象", uncertain=True) from None

    def _key(self, key: str) -> str:
        # 首版对象仅接受前缀 + 随机任务目录 + 固定音频名。
        if not isinstance(key, str) or not re.fullmatch(
                re.escape(self.prefix) + r"[0-9a-f-]{32,36}/audio\.mp3", key):
            raise CloudError("InvalidObject", "对象路径不属于本 Skill 的临时音频范围")
        job_id = key[len(self.prefix):].split("/", 1)[0]
        try:
            parsed = uuid.UUID(job_id)
            if job_id not in (parsed.hex, str(parsed)):
                raise ValueError()
        except ValueError:
            raise CloudError("InvalidObject", "临时音频任务目录不是有效 UUID") from None
        return key

    def _object_url(self, key: str) -> str:
        return f"https://{self.oss_host}/{urllib.parse.quote(self._key(key), safe='/-_.~')}"

    def _scope(self, date: str) -> str:
        return f"{date[:8]}/{self.region}/oss/aliyun_v4_request"

    def _signature(self, method: str, key: str, date: str, params: dict, headers: dict) -> str:
        uri = urllib.parse.quote(f"/{self.bucket}/{self._key(key)}", safe="/-_.~")
        canonical_headers = "".join(f"{k.lower()}:{v.strip()}\n" for k, v in sorted(headers.items()))
        canonical = f"{method}\n{uri}\n{_query(params)}\n{canonical_headers}\n\n{UNSIGNED}"
        digest = hashlib.sha256(canonical.encode()).hexdigest()
        value = f"OSS4-HMAC-SHA256\n{date}\n{self._scope(date)}\n{digest}"
        sign_key = ("aliyun_v4" + self.access_secret).encode()
        for part in (date[:8], self.region, "oss", "aliyun_v4_request"):
            sign_key = hmac.new(sign_key, part.encode(), hashlib.sha256).digest()
        return hmac.new(sign_key, value.encode(), hashlib.sha256).hexdigest()

    def _headers(self, method: str, key: str, date: str) -> dict:
        headers = {"x-oss-date": date, "x-oss-content-sha256": UNSIGNED}
        if method == "PUT":
            headers.update({"content-type": "audio/mpeg", "x-oss-object-acl": "private"})
        if self.security_token:
            headers["x-oss-security-token"] = self.security_token
        signature = self._signature(method, key, date, {}, headers)
        headers["authorization"] = (f"OSS4-HMAC-SHA256 Credential={self.access_id}/"
                                    f"{self._scope(date)}, Signature={signature}")
        return headers

    def _signed_url(self, key: str, date: str) -> str:
        params = {"x-oss-signature-version": "OSS4-HMAC-SHA256",
                  "x-oss-credential": f"{self.access_id}/{self._scope(date)}",
                  "x-oss-date": date, "x-oss-expires": "86400"}
        if self.security_token:
            params["x-oss-security-token"] = self.security_token
        params["x-oss-signature"] = self._signature("GET", key, date, params, {})
        return f"{self._object_url(key)}?{_query(params)}"

    def upload(self, path: str | Path, key: str) -> str:
        url = self._object_url(key)
        date = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
        headers = self._headers("PUT", key, date)
        try:
            with Path(path).open("rb") as source:
                size = source.seek(0, 2)
                source.seek(0)
                if size <= 0 or size > MAX_AUDIO:
                    raise CloudError("InvalidAudio", "上传音频必须非空且不超过 1 GiB")
                headers["Content-Length"] = str(size)
                self._request("PUT", url, headers, source, timeout=300)
        except OSError:
            raise CloudError("LocalFileError", "无法读取待上传音频") from None
        return self._signed_url(key, date)

    def submit(self, url: str, model: str = MODEL, diarization: bool = False) -> str:
        if model != MODEL or not isinstance(diarization, bool):
            raise CloudError("InvalidRequest", "识别模型或说话人分离参数无效")
        # 仅提交本实例的 OSS 地址；上传授权不转发给其他来源。
        if not isinstance(url, str):
            raise CloudError("UnsafeAddress", "只接受本次私有 OSS 上传的媒体地址")
        try:
            parsed = urllib.parse.urlsplit(url)
            if (parsed.scheme != "https" or parsed.hostname != self.oss_host or parsed.username
                    or parsed.password or parsed.fragment or parsed.port not in (None, 443)):
                raise ValueError()
            self._key(urllib.parse.unquote(parsed.path.lstrip("/")))
        except ValueError:
            raise CloudError("UnsafeAddress", "只接受本次私有 OSS 上传的媒体地址") from None
        payload = {"model": model, "input": {"file_urls": [url]},
                   "parameters": {"channel_id": [0], "diarization_enabled": diarization}}
        headers = {"Authorization": f"Bearer {self.api_key}", "Content-Type": "application/json",
                   "X-DashScope-Async": "enable"}
        result = self._json("POST", f"https://{self.api_host}/api/v1/services/audio/asr/transcription",
                            headers, json.dumps(payload).encode())
        output = result.get("output", {})
        task_id = output.get("task_id") if isinstance(output, dict) else None
        if isinstance(task_id, str) and re.fullmatch(r"[A-Za-z0-9_-]{1,128}", task_id):
            return task_id
        raise CloudError(_provider_code(result.get("code")), "提交响应缺少任务 ID；请勿直接重复提交",
                         uncertain=True)

    def query(self, task_id: str) -> dict:
        if not isinstance(task_id, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", task_id):
            raise CloudError("InvalidTask", "云端任务 ID 格式不正确")
        url = f"https://{self.api_host}/api/v1/tasks/{task_id}"
        headers = {"Authorization": f"Bearer {self.api_key}"}
        try:
            result = self._json("GET", url, headers)
        except CloudError as exc:
            if exc.code != "HTTP_405":
                raise
            result = self._json("POST", url, headers, b"")
        output = result.get("output")
        if not isinstance(output, dict):
            raise CloudError(_provider_code(result.get("code")), "查询响应缺少任务状态")
        state = output.get("task_status")
        if state in ("PENDING", "RUNNING", "UNKNOWN"):
            return {"status": state}
        if state in ("FAILED", "CANCELED", "CANCELLED"):
            return {"status": "CANCELED" if state == "CANCELLED" else state,
                    "error_code": _provider_code(output.get("code"))}
        if state != "SUCCEEDED":
            raise CloudError("InvalidResponse", "查询响应包含未知任务状态")
        results = output.get("results")
        if not isinstance(results, list) or len(results) != 1 or not isinstance(results[0], dict):
            raise CloudError("InvalidResponse", "单音频任务结果格式不正确")
        item = results[0]
        if item.get("subtask_status") != "SUCCEEDED":
            return {"status": "FAILED", "error_code": _provider_code(item.get("code"))}
        result_url = item.get("transcription_url")
        if not isinstance(result_url, str) or len(result_url) > 16384:
            raise CloudError("InvalidResponse", "识别结果地址缺失或格式不正确")
        return {"status": state, "result_url": result_url}

    def fetch(self, url: str) -> dict:
        try:
            parsed = urllib.parse.urlsplit(url)
            if not parsed.hostname or not parsed.hostname.endswith(".oss-cn-beijing.aliyuncs.com"):
                raise CloudError("UnsafeAddress", "识别结果地址不属于北京 OSS")
        except ValueError:
            raise CloudError("UnsafeAddress", "识别结果地址格式不正确") from None
        result = self._json("GET", url)
        transcripts = result.get("transcripts")
        if not isinstance(transcripts, list) or not transcripts:
            raise CloudError("InvalidResponse", "识别结果缺少 transcripts")
        text_parts, segments = [], []
        for transcript in transcripts:
            if not isinstance(transcript, dict):
                raise CloudError("InvalidResponse", "识别正文格式不正确")
            sentences = transcript.get("sentences", [])
            if not isinstance(sentences, list):
                raise CloudError("InvalidResponse", "识别分句格式不正确")
            sentence_texts = []
            for sentence in sentences:
                if not isinstance(sentence, dict) or not isinstance(sentence.get("text"), str):
                    raise CloudError("InvalidResponse", "识别分句内容格式不正确")
                start, end = sentence.get("begin_time"), sentence.get("end_time")
                if any(isinstance(n, bool) or not isinstance(n, (int, float))
                       or not math.isfinite(n) for n in (start, end)) or not 0 <= start <= end:
                    raise CloudError("InvalidResponse", "识别时间戳格式不正确")
                item = {"start_ms": start, "end_ms": end, "text": sentence["text"]}
                sentence_texts.append(sentence["text"])
                speaker = sentence.get("speaker_id")
                if speaker is not None:
                    if isinstance(speaker, bool) or not isinstance(speaker, (int, str)):
                        raise CloudError("InvalidResponse", "说话人标识格式不正确")
                    item["speaker_id"] = speaker
                segments.append(item)
            text = transcript.get("text")
            if text is None and sentences:
                text = "\n".join(sentence_texts)
            if not isinstance(text, str):
                raise CloudError("InvalidResponse", "识别正文格式不正确")
            text_parts.append(text)
        properties = result.get("properties", {})
        safe_properties = {}
        if isinstance(properties, dict):
            for name in ("original_sampling_rate", "original_duration_in_milliseconds"):
                value = properties.get(name)
                if isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value):
                    safe_properties[name] = value
            audio_format = properties.get("audio_format")
            if isinstance(audio_format, str) and re.fullmatch(r"[a-zA-Z0-9_]{1,32}", audio_format):
                safe_properties["audio_format"] = audio_format
        return {"text": "\n\n".join(text_parts), "segments": segments, "properties": safe_properties}

    def delete(self, key: str) -> None:
        date = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
        self._request("DELETE", self._object_url(key), self._headers("DELETE", key, date))
