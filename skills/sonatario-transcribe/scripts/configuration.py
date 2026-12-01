"""独立配置与本地文件写入；不访问桌面应用的数据目录。"""
from __future__ import annotations

import json
import os
import stat
import tempfile
from pathlib import Path


DEFAULT_MODEL = "qwen-audio-3.1-asr-flash-filetrans"
DEFAULT_CONFIG = Path.home() / ".config/sonatario-transcribe/config.json"
ENV_SECRETS = {
    ("bailian", "api_key"): "DASHSCOPE_API_KEY",
    ("oss", "access_key_id"): "ALIBABA_CLOUD_ACCESS_KEY_ID",
    ("oss", "access_key_secret"): "ALIBABA_CLOUD_ACCESS_KEY_SECRET",
    ("oss", "security_token"): "ALIBABA_CLOUD_SECURITY_TOKEN",
}


class ConfigError(Exception):
    pass


def template() -> dict:
    return {
        "engine": "bailian",
        "bailian": {
            "region": "cn-beijing", "workspace_id": "", "model": DEFAULT_MODEL,
            "api_key": "", "diarization": False,
        },
        "oss": {
            "region": "cn-beijing", "bucket": "", "prefix": "sonatario-transcribe/",
            "access_key_id": "", "access_key_secret": "", "security_token": "",
        },
        "media": {"proxy": "", "cookies_file": "", "yt_dlp": "", "ffmpeg": "", "ffprobe": ""},
        "cloud_proxy": "",
    }


def atomic_json(path: Path, value: dict) -> None:
    """只在现有目录中原子替换本任务文件，文件权限始终为 0600。"""
    descriptor, name = tempfile.mkstemp(prefix=".save-", dir=path.parent)
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8") as output:
            json.dump(value, output, ensure_ascii=False, indent=2, allow_nan=False)
            output.write("\n")
            output.flush()
            os.fsync(output.fileno())
        os.replace(name, path)
    finally:
        Path(name).unlink(missing_ok=True)


def init_config(path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    with open(path, "x", encoding="utf-8", opener=lambda p, flags: os.open(p, flags, 0o600)) as output:
        json.dump(template(), output, ensure_ascii=False, indent=2)
        output.write("\n")


def load_config(path: Path) -> dict:
    config = template()
    if path.exists():
        if path.is_symlink() or not path.is_file() or path.stat().st_size > 64 * 1024:
            raise ConfigError("配置必须为不超过 64 KiB 的普通文件，不能使用符号链接。")
        if os.name == "posix" and stat.S_IMODE(path.stat().st_mode) & 0o077:
            raise ConfigError("配置文件权限过宽，请执行 chmod 600 后重试。")
        try:
            loaded = json.loads(path.read_text(encoding="utf-8"))
            if not isinstance(loaded, dict) or loaded.keys() - config.keys():
                raise ValueError()
            for name, value in loaded.items():
                if isinstance(config[name], dict):
                    if not isinstance(value, dict) or value.keys() - config[name].keys():
                        raise ValueError()
                    config[name].update(value)
                else:
                    config[name] = value
        except (ValueError, UnicodeError):
            raise ConfigError("配置 JSON 格式或字段不正确；参考 init-config 生成的模板。") from None
    for (section, key), env_name in ENV_SECRETS.items():
        if env_name in os.environ:
            config[section][key] = os.environ[env_name]
    for name, values in config.items():
        if isinstance(values, dict):
            for key, value in values.items():
                if key == "diarization":
                    if not isinstance(value, bool):
                        raise ConfigError("diarization 必须为布尔值。")
                elif not isinstance(value, str) or len(value) > 8192 or any(c in value for c in "\r\n\x00"):
                    raise ConfigError("配置字段必须为长度受限的单行字符串。")
        elif not isinstance(values, str):
            raise ConfigError("配置字段类型错误。")
    if config["engine"] != "bailian":
        raise ConfigError("首版仅实现 bailian 引擎；本地引擎扩展尚未实现。")
    return config
