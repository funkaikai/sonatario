# /// script
# requires-python = ">=3.11"
# dependencies = ["pillow>=11,<14"]
# ///
"""从用户选定的 Sonatario 素材生成网页、PWA 与桌面展示资源。"""
import argparse
import json
from pathlib import Path
import re
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "design/sonatario/wordmark-study"


def apply_macos_brand():
    """桌面使用黑白 B 版；保留原始路径，并只裁去字标画布空白。"""
    source = ROOT / "design/sonatario/wordmark-study"
    target = ROOT / "desktop/public"
    target.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(source / "sonatario-b-app-icon.png", target / "sonatario-icon.png")
    for name in ("logo.svg", "favicon.svg"):
        shutil.copyfile(source / "sonatario-b-app-icon.svg", target / name)
    shutil.copyfile(source / "sonatario-b-app-icon.svg", ROOT / "design/logo.svg")

    concept = next(item for item in json.loads((source / "outlines.json").read_text()) if item["id"] == "b")
    left, top, right, bottom = concept["wordmark"]["bounds"]
    scale = min(1640 / ((right - left) * 1.02), 290 / (bottom - top))
    height = (bottom - top) * scale
    canvas = f'width="1648" height="{height + 8:.3f}" viewBox="76 {(430 - height) / 2 - 4:.3f} 1648 {height + 8:.3f}"'
    for suffix, original_suffix in (("", ""), ("-dark", "-white")):
        text = (source / f"sonatario-b-wordmark{original_suffix}.svg").read_text()
        text = text.replace('width="1800" height="430" viewBox="0 0 1800 430"', canvas)
        (target / f"sonatario-wordmark{suffix}.svg").write_text(text)

    # Tauri 同时生成多平台文件，但只替换当前 macOS 构建使用的资源。
    with tempfile.TemporaryDirectory(prefix="sonatario-macos-icons-") as temporary:
        subprocess.run([
            "pnpm", "exec", "tauri", "icon", str(source / "sonatario-b-app-icon.png"),
            "--output", temporary,
        ], cwd=ROOT / "desktop", check=True)
        for name in ("32x32.png", "64x64.png", "128x128.png", "128x128@2x.png", "icon.png", "icon.icns"):
            shutil.copyfile(Path(temporary) / name, ROOT / "desktop/src-tauri/icons" / name)
    print("Sonatario macOS 已使用 B 版字标与暖白底黑色 S 图标。")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--desktop-only", action="store_true", help="仅生成 macOS 桌面 B 版品牌资源")
    if parser.parse_args().desktop_only:
        apply_macos_brand()
        return
    from PIL import Image
    ICON = Image.open(SOURCE / "sonatario-b-app-icon.png").convert("RGBA")
    # B 版原始字形比例，裁去画布空白，不拉伸字标。
    concept = next(item for item in json.loads((SOURCE / "outlines.json").read_text()) if item["id"] == "b")
    left, top, right, bottom = concept["wordmark"]["bounds"]
    height = (bottom - top) * min(1640 / ((right - left) * 1.02), 290 / (bottom - top))
    canvas = f'width="1648" height="{height + 8:.3f}" viewBox="76 {(430 - height) / 2 - 4:.3f} 1648 {height + 8:.3f}"'
    for directory in ("desktop/public", "website/public", "handoff/pwa/public"):
        target = ROOT / directory
        target.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(SOURCE / "sonatario-b-app-icon.png", target / "sonatario-icon.png")
        for suffix, original_suffix in (("", ""), ("-dark", "-white")):
            text = (SOURCE / f"sonatario-b-wordmark{original_suffix}.svg").read_text()
            # 仅去除原画布空白，保留指定字形的路径、比例和颜色。
            text = text.replace('width="1800" height="430" viewBox="0 0 1800 430"',
                                canvas)
            (target / f"sonatario-wordmark{suffix}.svg").write_text(text)
        for name in ("logo.svg", "favicon.svg"):
            shutil.copyfile(SOURCE / "sonatario-b-app-icon.svg", target / name)
    # 会议提示和听写浮窗也从此共享资产导入。
    shutil.copyfile(SOURCE / "sonatario-b-app-icon.svg", ROOT / "design/logo.svg")
    web = ROOT / "website/public"
    for destination in web.glob("favicon-*x*.png"):
        size = int(re.search(r"favicon-(\d+)x", destination.name)[1])
        ICON.resize((size, size), Image.Resampling.LANCZOS).save(destination)
    ICON.save(web / "favicon.ico", sizes=[(16, 16), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
    ICON.save(web / "logo.png")
    # 旧版截图已不用于当前产品介绍，移除以免部署包继续分发旧品牌界面。
    for destination in [*web.glob("feature-*.png"), web / "preview.png"]:
        destination.unlink(missing_ok=True)
    # 分享预览只使用已经选定的字标与图标；字标由同目录导出的PNG提供。
    card = Image.new("RGBA", (1200, 630), "#FCFBF8")
    card.alpha_composite(ICON.resize((288, 288), Image.Resampling.LANCZOS), (456, 58))
    wordmark = Image.open(SOURCE / "sonatario-b-wordmark.png").convert("RGBA")
    wordmark = wordmark.crop(wordmark.getbbox())
    wordmark.thumbnail((860, 110), Image.Resampling.LANCZOS)
    card.alpha_composite(wordmark, ((1200 - wordmark.width) // 2, 375))
    card.convert("RGB").save(web / "og.png")
    phone = ROOT / "handoff/pwa/public/icons"
    for name, size in (("icon-192.png", 192), ("icon-512.png", 512), ("apple-touch-icon.png", 180)):
        ICON.resize((size, size), Image.Resampling.LANCZOS).save(phone / name)
    maskable = Image.new("RGBA", (512, 512), "#FCFBF8")
    maskable.alpha_composite(ICON.resize((384, 384), Image.Resampling.LANCZOS), (64, 64))
    maskable.save(phone / "icon-maskable-512.png")
    # 全量生成覆盖 Tauri 各平台图标，避免后续构建再次带入紫色 S。
    subprocess.run([
        "pnpm", "exec", "tauri", "icon", str(SOURCE / "sonatario-b-app-icon.png"),
        "--output", "src-tauri/icons", "--ios-color", "#FCFBF8",
    ], cwd=ROOT / "desktop", check=True)
    print("Sonatario 共用图标、字标、分享图与PWA安装图标已生成。")


if __name__ == "__main__":
    main()
