# /// script
# requires-python = ">=3.11"
# ///
"""使用 macOS CoreText 将本机字体排版导出为独立矢量路径。"""

import ctypes as c
import json
from pathlib import Path


class Point(c.Structure):
    _fields_ = [("x", c.c_double), ("y", c.c_double)]


class Range(c.Structure):
    _fields_ = [("location", c.c_long), ("length", c.c_long)]


class PathElement(c.Structure):
    _fields_ = [("type", c.c_int), ("points", c.POINTER(Point))]


cf = c.CDLL("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation")
ct = c.CDLL("/System/Library/Frameworks/CoreText.framework/CoreText")
cg = c.CDLL("/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics")


def bind(lib, name, result, arguments):
    function = getattr(lib, name)
    function.restype = result
    function.argtypes = arguments
    return function


pointer = c.c_void_p
string_create = bind(cf, "CFStringCreateWithCString", pointer, [pointer, c.c_char_p, c.c_uint32])
dictionary_create = bind(cf, "CFDictionaryCreate", pointer, [pointer, c.POINTER(pointer), c.POINTER(pointer), c.c_long, pointer, pointer])
attributed_create = bind(cf, "CFAttributedStringCreate", pointer, [pointer, pointer, pointer])
array_count = bind(cf, "CFArrayGetCount", c.c_long, [pointer])
array_get = bind(cf, "CFArrayGetValueAtIndex", pointer, [pointer, c.c_long])
release = bind(cf, "CFRelease", None, [pointer])
font_create = bind(ct, "CTFontCreateWithName", pointer, [pointer, c.c_double, pointer])
font_name = bind(ct, "CTFontCopyPostScriptName", pointer, [pointer])
string_read = bind(cf, "CFStringGetCString", c.c_bool, [pointer, c.c_char_p, c.c_long, c.c_uint32])
line_create = bind(ct, "CTLineCreateWithAttributedString", pointer, [pointer])
line_runs = bind(ct, "CTLineGetGlyphRuns", pointer, [pointer])
run_count = bind(ct, "CTRunGetGlyphCount", c.c_long, [pointer])
run_glyphs = bind(ct, "CTRunGetGlyphs", None, [pointer, Range, c.POINTER(c.c_uint16)])
run_positions = bind(ct, "CTRunGetPositions", None, [pointer, Range, c.POINTER(Point)])
run_indices = bind(ct, "CTRunGetStringIndices", None, [pointer, Range, c.POINTER(c.c_long)])
font_path = bind(ct, "CTFontCreatePathForGlyph", pointer, [pointer, c.c_uint16, pointer])
callback_type = c.CFUNCTYPE(None, pointer, c.POINTER(PathElement))
path_apply = bind(cg, "CGPathApply", None, [pointer, pointer, callback_type])
path_release = bind(cg, "CGPathRelease", None, [pointer])


def string(value):
    return string_create(None, value.encode("utf-8"), 0x08000100)


def number(value):
    return f"{value:.3f}".rstrip("0").rstrip(".") or "0"


def outline(text, postscript_name, tracking=0, pairs=None):
    pairs = pairs or {}
    name = string(postscript_name)
    font = font_create(name, 1000, None)
    actual_name = font_name(font)
    buffer = c.create_string_buffer(256)
    string_read(actual_name, buffer, 256, 0x08000100)
    if buffer.value.decode() != postscript_name:
        raise RuntimeError(f"字体回退：{postscript_name} → {buffer.value.decode()}")
    key = pointer.in_dll(ct, "kCTFontAttributeName")
    attributes = dictionary_create(None, (pointer * 1)(key), (pointer * 1)(font), 1, None, None)
    text_ref = string(text)
    attributed = attributed_create(None, text_ref, attributes)
    line = line_create(attributed)
    runs = line_runs(line)
    commands = []
    all_points = []
    corrections = [0.0]
    for index in range(1, len(text)):
        corrections.append(corrections[-1] + tracking + pairs.get(text[index - 1:index + 1], 0))
    for index in range(array_count(runs)):
        run = array_get(runs, index)
        count = run_count(run)
        glyphs = (c.c_uint16 * count)()
        positions = (Point * count)()
        indices = (c.c_long * count)()
        run_glyphs(run, Range(0, 0), glyphs)
        run_positions(run, Range(0, 0), positions)
        run_indices(run, Range(0, 0), indices)
        for glyph_index in range(count):
            if not glyphs[glyph_index]:
                raise RuntimeError(f"缺失字形：{text}")
            path = font_path(font, glyphs[glyph_index], None)
            offset_x = positions[glyph_index].x + corrections[indices[glyph_index]]
            offset_y = positions[glyph_index].y

            @callback_type
            def collect(_, element_pointer):
                element = element_pointer.contents
                counts = [1, 1, 2, 3, 0]
                letters = ["M", "L", "Q", "C", "Z"]
                coordinates = []
                for point_index in range(counts[element.type]):
                    point = element.points[point_index]
                    x, y = point.x + offset_x, -(point.y + offset_y)
                    coordinates.append(f"{number(x)} {number(y)}")
                    all_points.append((x, y))
                commands.append(letters[element.type] + " ".join(coordinates))

            if path:
                path_apply(path, None, collect)
                path_release(path)
    minimum_x = min(point[0] for point in all_points)
    minimum_y = min(point[1] for point in all_points)
    maximum_x = max(point[0] for point in all_points)
    maximum_y = max(point[1] for point in all_points)
    result = {"text": text, "font": postscript_name, "path": "".join(commands), "bounds": [minimum_x, minimum_y, maximum_x, maximum_y]}
    for value in [line, attributed, text_ref, attributes, actual_name, font, name]:
        release(value)
    return result


configurations = [
    {"id": "a", "font": "Superclarendon-Black", "text": "SONATARIO", "tracking": 8, "pairs": {"TA": -35, "AT": -18, "AR": -6, "IO": -8}},
    {"id": "b", "font": "Superclarendon-Bold", "text": "Sonatario", "tracking": -7, "pairs": {"So": -9, "ta": -8, "ar": -6, "ri": -7}},
    {"id": "c", "font": "Rockwell-Bold", "text": "SONATARIO", "tracking": 24, "pairs": {"TA": -25, "AT": -16, "AR": -5}},
]


def main():
    results = []
    for configuration in configurations:
        results.append({
            **configuration,
            "wordmark": outline(configuration["text"], configuration["font"], configuration["tracking"], configuration["pairs"]),
            "initial": outline("S", configuration["font"]),
        })
    output = Path(__file__).with_name("outlines.json")
    output.write_text(json.dumps(results, ensure_ascii=False, indent=2) + "\n")
    print(f"已导出 {len(results)} 组独立字标路径：{output}")


if __name__ == "__main__":
    main()
