#!/usr/bin/env python3
"""用法见 --help；Python 标准库实现，不需要 Sonatario 或嵌套 CLI Agent。"""
from __future__ import annotations

import argparse
import json
import os
import sys
import uuid
from datetime import datetime
from pathlib import Path

from cloud import Bailian, CloudError
from configuration import DEFAULT_CONFIG, ConfigError, init_config, load_config
from media import MediaError, check_tools
from workflow import TaskError, attach_task_id, cleanup, emit, read_state, resume, run


def parse_args():
    parser = argparse.ArgumentParser(description="独立百炼文件转录：私有 OSS 上传、原文落盘、断点查询。")
    parser.add_argument("--config", type=Path, default=DEFAULT_CONFIG, help="独立 JSON 配置文件（放在子命令之前）")
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("init-config", help="创建 0600 配置模板；已有文件不覆盖")
    commands.add_parser("doctor", help="仅检查本机依赖和配置，不联网、不上传、不计费")
    start = commands.add_parser("run", help="创建新任务；会上传音频并调用计费 API")
    source = start.add_mutually_exclusive_group(required=True)
    source.add_argument("--file", type=Path)
    source.add_argument("--url")
    start.add_argument("--output", type=Path, help="新的专用任务目录；已存在则拒绝")
    start.add_argument("--wait-seconds", type=int, default=1800, help="等待上限，0 表示查询一次后返回")
    for name in ("status", "resume", "cleanup"):
        sub = commands.add_parser(name, help={"status": "查看本地任务记录", "resume": "只查询已有云端任务", "cleanup": "清理本任务已终止使用的 OSS 对象"}[name])
        sub.add_argument("--job", type=Path, required=True)
        if name == "resume":
            sub.add_argument("--wait-seconds", type=int, default=1800)
            sub.add_argument("--task-id", help="提交结果不明时，接回在百炼控制台核实的原任务 ID")
    return parser, parser.parse_args()


def main() -> int:
    os.umask(0o077)
    parser, args = parse_args()
    if hasattr(args, "wait_seconds") and not 0 <= args.wait_seconds <= 86400:
        parser.error("--wait-seconds 必须在 0 到 86400 之间。")
    try:
        if args.command == "init-config":
            init_config(args.config.expanduser())
            emit("config_created", path=str(args.config.expanduser()))
            return 0
        if args.command == "status":
            print(json.dumps(read_state(args.job.expanduser()), ensure_ascii=False, indent=2))
            return 0
        config = load_config(args.config.expanduser())
        if args.command == "doctor":
            problems = []
            try:
                tools = check_tools(config)
            except MediaError:
                tools = {}
                problems.append("FFmpeg 或 ffprobe 未安装或路径无效")
            try:
                Bailian(config)
            except CloudError as error:
                problems.append({"code": error.code, "message": str(error)})
            emit("doctor", ready=not problems, tools=tools, problems=problems,
                 credentials={"api_key": bool(config["bailian"]["api_key"]), "oss_access_key_id": bool(config["oss"]["access_key_id"]), "oss_access_key_secret": bool(config["oss"]["access_key_secret"])},
                 media_proxy_configured=bool(config["media"]["proxy"]), cloud_proxy_configured=bool(config["cloud_proxy"]))
            return 2 if problems else 0
        if args.command == "run":
            source = {"type": "file", "value": str(args.file.expanduser())} if args.file else {"type": "url", "value": args.url}
            job = args.output or Path.cwd() / "transcriptions" / (datetime.now().strftime("%Y%m%d-%H%M%S-") + uuid.uuid4().hex[:8])
            run(source, job, config, args.wait_seconds)
        elif args.command == "resume":
            if args.task_id:
                attach_task_id(args.job.expanduser().resolve(strict=True), config, args.task_id)
            resume(args.job, config, args.wait_seconds)
        else:
            cleanup(args.job, config)
        return 0
    except (CloudError, MediaError, ConfigError, TaskError) as error:
        emit("error", message=str(error), code=getattr(error, "code", "LOCAL_ERROR"))
        return 1
    except FileExistsError:
        emit("error", message="目标文件或任务目录已存在；请使用新的路径，或对原任务执行 resume。")
        return 1
    except (OSError, ValueError, TypeError, KeyError):
        emit("error", message="本地文件操作或数据格式不正确；检查路径、权限和配置。")
        return 1
    except KeyboardInterrupt:
        emit("interrupted", message="已停止本地等待；云端任务可能继续执行，请用 resume 查询。")
        return 130


if __name__ == "__main__":
    sys.exit(main())
