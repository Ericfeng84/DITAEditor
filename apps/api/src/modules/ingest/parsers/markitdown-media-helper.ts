import { accessSync, closeSync, constants, openSync, readSync, statSync } from 'node:fs';
import { basename, delimiter, dirname, extname, isAbsolute, join, resolve } from 'node:path';
import { splitCommandLine } from './command-runner.js';

/** Names that already are a Python interpreter, so no shebang/`.exe` digging is needed. */
const PYTHON_BASENAMES = new Set(['python', 'python3', 'python.exe', 'python3.exe', 'py', 'py.exe']);

function isPythonName(name: string): boolean {
  return PYTHON_BASENAMES.has(name.toLowerCase());
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** POSIX executability check; on Windows the extension decides. */
function isExecutable(path: string): boolean {
  if (!isFile(path)) return false;
  if (process.platform === 'win32') return true;
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function readHead(path: string, maxBytes = 8192): string | null {
  let fd: number | undefined;
  try {
    fd = openSync(path, 'r');
    const buffer = Buffer.alloc(maxBytes);
    const bytes = readSync(fd, buffer, 0, maxBytes, 0);
    return buffer.subarray(0, bytes).toString('latin1');
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function looksLikePython(executable: string): boolean {
  return /python[0-9.]*(?:\.exe)?$/i.test(basename(executable));
}

/** Parses a `#!` line into an interpreter path (`/usr/bin/env python3` → `python3`). */
function interpreterFromShebang(line: string): string | null {
  if (!line.startsWith('#!')) return null;
  const tokens = line
    .slice(2)
    .split(/\s+/)
    .filter((token) => token.length > 0);
  if (tokens.length === 0) return null;
  const first = tokens[0]!;
  if (basename(first).toLowerCase() === 'env') {
    const candidate = tokens
      .slice(1)
      .find((token) => !token.startsWith('-') && !token.includes('='));
    return candidate ?? null;
  }
  return first;
}

/** PATH lookup mirroring the OS conventions; returns an absolute path when found. */
function findOnPath(executable: string): string | null {
  if (isAbsolute(executable) || executable.includes('/') || executable.includes('\\')) {
    const candidate = resolve(executable);
    return isExecutable(candidate) ? candidate : null;
  }
  const pathValue = process.env.PATH ?? '';
  const extensions =
    process.platform === 'win32'
      ? (process.env.PATHEXT ?? '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean)
      : [''];
  for (const directory of pathValue.split(delimiter)) {
    if (!directory) continue;
    for (const extension of extensions) {
      const candidate = join(directory, executable + extension);
      if (isExecutable(candidate)) return candidate;
    }
  }
  return null;
}

/** uv/pip tool layouts on Windows keep the interpreter in a sibling `Scripts` folder. */
function windowsPythonCandidates(executablePath: string): string[] {
  const directory = dirname(executablePath);
  const candidates: string[] = [];
  for (const name of ['python.exe', 'python3.exe']) {
    candidates.push(join(directory, name));
  }
  const uvtoolPython = join(directory, '..', 'uv', 'tools', 'markitdown', 'Scripts', 'python.exe');
  candidates.push(uvtoolPython);
  let ancestor = directory;
  for (let depth = 0; depth < 3; depth += 1) {
    ancestor = dirname(ancestor);
    candidates.push(join(ancestor, 'python.exe'), join(ancestor, 'python3.exe'));
    candidates.push(join(ancestor, 'Scripts', 'python.exe'));
  }
  return candidates;
}

/** Scans a `.exe` trampoline for an embedded `#!` line (uv/pex launchers carry one). */
function scanEmbeddedShebang(file: string): string | null {
  const head = readHead(file, 16384);
  if (!head) return null;
  let index = head.indexOf('#!');
  while (index >= 0) {
    const rest = head.slice(index, index + 512);
    const line = rest.split(/\r?\n/)[0] ?? '';
    const pythonMatch = /[A-Za-z]:\\[^\r\n"']*?python[0-9.]*\.exe/i.exec(line);
    if (pythonMatch) return pythonMatch[0];
    const interpreter = interpreterFromShebang(line);
    if (interpreter && looksLikePython(interpreter)) return interpreter;
    index = head.indexOf('#!', index + 2);
  }
  return null;
}

function resolveShebangInterpreter(file: string): string | null {
  const head = readHead(file, 4096);
  if (!head) return null;
  const firstLine = head.split(/\r?\n/)[0] ?? '';
  if (firstLine.startsWith('#!')) {
    const interpreter = interpreterFromShebang(firstLine);
    if (!interpreter) return null;
    if (isAbsolute(interpreter) || interpreter.includes('/')) {
      return isExecutable(interpreter) ? resolve(interpreter) : null;
    }
    return findOnPath(interpreter);
  }
  if (head.startsWith('MZ')) {
    const embedded = scanEmbeddedShebang(file);
    if (!embedded) return null;
    if (isAbsolute(embedded) || embedded.includes('\\')) {
      return isExecutable(embedded) ? resolve(embedded) : null;
    }
    return findOnPath(embedded);
  }
  return null;
}

/**
 * Resolves the Python interpreter that backs `markitdownCliCommand`.
 *
 * Handles a configured `python -m markitdown` style command, a POSIX console-script with a
 * `#!` shebang (venv, Docker `/opt/markitdown-venv`, uv tool), the uv tool layout used by the
 * desktop bootstrap (`<toolsDir>/uv/tools/markitdown/Scripts/python.exe`) and Windows `.exe`
 * trampolines. Returns `null` when no interpreter can be established, so callers fall back to
 * the plain MarkItDown CLI.
 */
export function resolveMarkItDownPython(cliCommand: string): string | null {
  const { command } = splitCommandLine(cliCommand);
  if (!command) return null;

  if (isPythonName(basename(command)) || looksLikePython(command)) {
    const direct = findOnPath(command);
    if (direct) return direct;
  }

  const launcher = findOnPath(command);
  if (!launcher) return null;

  if (process.platform === 'win32') {
    for (const candidate of windowsPythonCandidates(launcher)) {
      if (isExecutable(candidate)) return resolve(candidate);
    }
  }

  const fromShebang = resolveShebangInterpreter(launcher);
  if (fromShebang && (isPythonName(basename(fromShebang)) || looksLikePython(fromShebang))) {
    return fromShebang;
  }

  // `python -m markitdown` module form: the command itself is the interpreter.
  if (looksLikePython(launcher)) return launcher;

  return null;
}

/**
 * Whether the currently installed MarkItDown exposes the media helper's Python dependencies.
 * Used only for diagnostics; the helper itself fails soft and the caller falls back to the CLI.
 */
export function markItDownMediaHelperAvailable(cliCommand: string): boolean {
  return resolveMarkItDownPython(cliCommand) !== null;
}

/**
 * Python helper executed with the MarkItDown interpreter. It only imports libraries already
 * bundled with `markitdown[all]` (pdfplumber, pdfminer.six, pypdfium2, Pillow, mammoth,
 * markitdown, markdownify, lxml, beautifulsoup4) plus the standard library, so it can run in a
 * plain MarkItDown venv without extra installs.
 *
 * Kept as a TypeScript string constant (rather than a shipped `.py` file) so the Electron
 * esbuild single-file bundle needs no extra assets.
 */
export const MARKITDOWN_MEDIA_HELPER_SCRIPT = String.raw`# -*- coding: utf-8 -*-
"""DITAEditor MarkItDown media helper: extract real images from DOCX/PDF into a media dir."""
import hashlib
import io
import json
import os
import re
import sys
import zipfile
from copy import deepcopy

NS = {
    "w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
    "mc": "http://schemas.openxmlformats.org/markup-compatibility/2006",
    "wp": "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing",
    "a": "http://schemas.openxmlformats.org/drawingml/2006/main",
    "pic": "http://schemas.openxmlformats.org/drawingml/2006/picture",
    "v": "urn:schemas-microsoft-com:vml",
    "o": "urn:schemas-microsoft-com:office:office",
    "r": "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
    "wpg": "http://schemas.microsoft.com/office/word/2010/wordprocessingGroup",
    "wps": "http://schemas.microsoft.com/office/word/2010/wordprocessingShape",
    "asvg": "http://schemas.microsoft.com/office/drawing/2016/SVG/main",
    "rel": "http://schemas.openxmlformats.org/package/2006/relationships",
}
PICTURE_URI = "http://schemas.openxmlformats.org/drawingml/2006/picture"
MIME_EXTENSION = {
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/jpg": "jpg",
    "image/pjpeg": "jpg",
    "image/gif": "gif",
    "image/webp": "webp",
    "image/bmp": "bmp",
    "image/x-ms-bmp": "bmp",
    "image/tiff": "tiff",
    "image/tif": "tiff",
    "image/x-png": "png",
    "image/svg+xml": "svg",
    "image/x-emf": "emf",
    "image/emf": "emf",
    "image/x-wmf": "wmf",
    "image/wmf": "wmf",
}
PNG_NEEDED = {"bmp", "tiff", "tif", "x-ms-bmp", "x-png", "pjpeg", "wmf", "emf", "bin"}
WARNINGS = []


def warn(message):
    if message not in WARNINGS:
        WARNINGS.append(message)


def local(element):
    tag = getattr(element, "tag", None)
    if not isinstance(tag, str):
        return ""
    if tag.startswith("{"):
        return tag.split("}", 1)[1]
    return tag


def namespace(element):
    tag = getattr(element, "tag", None)
    if isinstance(tag, str) and tag.startswith("{"):
        return tag[1:].split("}", 1)[0]
    return ""


def attr(element, local_name):
    for key, value in element.attrib.items():
        if key.startswith("{"):
            if key.split("}", 1)[1] == local_name:
                return value
        elif key == local_name:
            return value
    return None


def set_attr(element, ns_prefix, name, value):
    element.set("{%s}%s" % (NS[ns_prefix], name), value)


def iter_local(root, name):
    for element in root.iter():
        if local(element) == name:
            yield element


def first_child(element, name):
    for child in element:
        if local(child) == name:
            return child
    return None


def find_descendant(element, name):
    for child in element.iter():
        if child is not element and local(child) == name:
            return child
    return None


def contains_image(element):
    for node in element.iter():
        if local(node) in ("blip", "imagedata", "svgBlip"):
            return True
    return False


def sanitize_alt(text):
    cleaned = re.sub(r"[\r\n\t]+", " ", text or "")
    cleaned = cleaned.replace("[", "(").replace("]", ")").replace("  ", " ")
    return cleaned.strip()


# --------------------------------------------------------------------------- media writing


def transcode_image(data, label):
    try:
        from PIL import Image

        image = Image.open(io.BytesIO(data))
        if image.mode in ("P", "PA", "LA", "RGBA") or "transparency" in image.info:
            image = image.convert("RGBA")
        else:
            image = image.convert("RGB")
        buffer = io.BytesIO()
        image.save(buffer, format="PNG")
        return buffer.getvalue()
    except Exception as exc:  # Pillow cannot decode proprietary vectors
        warn("%s could not be decoded to PNG (%s); the image was skipped." % (label, exc))
        return None


def save_media(data, content_type, extension, stem, media_dir, source_name=None):
    mime = (content_type or "").split(";")[0].strip().lower()
    subtype = mime.split("/", 1)[1] if "/" in mime else mime
    extension = MIME_EXTENSION.get(mime, extension)
    if (
        subtype in PNG_NEEDED
        or extension in PNG_NEEDED
        or extension not in ("png", "jpg", "jpeg", "gif", "webp", "svg")
    ):
        converted = transcode_image(data, "Image %s" % (source_name or stem))
        if converted is None:
            return None
        data = converted
        extension = "png"
    file_name = "%s.%s" % (stem, extension)
    with open(os.path.join(media_dir, file_name), "wb") as handle:
        handle.write(data)
    return file_name


def guess_type(data):
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        return "image/png"
    if data[:2] == b"\xff\xd8":
        return "image/jpeg"
    if data[:6] in (b"GIF87a", b"GIF89a"):
        return "image/gif"
    if data[:2] == b"BM":
        return "image/bmp"
    if data[:4] in (b"II*\x00", b"MM\x00*"):
        return "image/tiff"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    return "application/octet-stream"


# --------------------------------------------------------------------------- DOCX


def image_rel(element):
    """r:embed / r:id / o:relid on a blip, svgBlip or VML imagedata."""
    for name in ("embed", "id", "relid"):
        value = attr(element, name)
        if value:
            return value
    return None


def fill_blip(blip_fill):
    """Return the image element of a blipFill, falling back to asvg:svgBlip."""
    for candidate in iter_local(blip_fill, "blip"):
        if image_rel(candidate):
            return candidate
    for candidate in iter_local(blip_fill, "svgBlip"):
        if image_rel(candidate):
            return candidate
    return None


def build_drawing(blip, xfrm=None, alt=None):
    from lxml import etree

    drawing = etree.Element("{%s}drawing" % NS["w"])
    inline = etree.SubElement(drawing, "{%s}inline" % NS["wp"])
    width = 914400
    height = 914400
    if xfrm is not None:
        ext = find_descendant(xfrm, "ext")
        if ext is not None:
            width = int(float(attr(ext, "cx") or width))
            height = int(float(attr(ext, "cy") or height))
    extent = etree.SubElement(inline, "{%s}extent" % NS["wp"])
    extent.set("cx", str(width))
    extent.set("cy", str(height))
    doc_pr = etree.SubElement(inline, "{%s}docPr" % NS["wp"])
    doc_pr.set("id", "1")
    doc_pr.set("name", "Picture")
    if alt:
        doc_pr.set("descr", alt)
    graphic = etree.SubElement(inline, "{%s}graphic" % NS["a"])
    graphic_data = etree.SubElement(graphic, "{%s}graphicData" % NS["a"])
    graphic_data.set("uri", PICTURE_URI)
    pic = etree.SubElement(graphic_data, "{%s}pic" % NS["pic"])
    nv = etree.SubElement(pic, "{%s}nvPicPr" % NS["pic"])
    c_nv = etree.SubElement(nv, "{%s}cNvPr" % NS["pic"])
    c_nv.set("id", "0")
    c_nv.set("name", "Picture")
    etree.SubElement(nv, "{%s}cNvPicPr" % NS["pic"])
    blip_fill = etree.SubElement(pic, "{%s}blipFill" % NS["pic"])
    copied = deepcopy(blip)
    if local(copied) != "blip":
        # svgBlip-only fills must become a real a:blip so mammoth can read the relationship.
        wrapper = etree.Element("{%s}blip" % NS["a"])
        rel = image_rel(blip)
        if rel:
            set_attr(wrapper, "r", "embed", rel)
        wrapper.append(copied)
        copied = wrapper
    elif not attr(copied, "embed"):
        for svg_blip in iter_local(copied, "svgBlip"):
            rel = image_rel(svg_blip)
            if rel:
                set_attr(copied, "r", "embed", rel)
                break
    blip_fill.append(copied)
    etree.SubElement(blip_fill, "{%s}stretch" % NS["a"])
    sp_pr = etree.SubElement(pic, "{%s}spPr" % NS["pic"])
    if xfrm is not None:
        sp_pr.append(deepcopy(xfrm))
    else:
        transform = etree.SubElement(sp_pr, "{%s}xfrm" % NS["a"])
        offset = etree.SubElement(transform, "{%s}off" % NS["a"])
        offset.set("x", "0")
        offset.set("y", "0")
        ext = etree.SubElement(transform, "{%s}ext" % NS["a"])
        ext.set("cx", str(width))
        ext.set("cy", str(height))
    return drawing


def picture_alt(element):
    """descr (or title) of the nearest cNvPr, so flattened images keep their alt text."""
    for node in element.iter():
        if local(node) != "cNvPr":
            continue
        value = attr(node, "descr") or attr(node, "title")
        if value:
            return value
    return None


def drawing_container(element):
    """Grouped pictures / shapes live inside graphicData; replace the enclosing w:drawing."""
    walker = element
    while walker is not None:
        if local(walker) == "drawing":
            return walker
        walker = walker.getparent()
    return element


def flatten_groups(root):
    changed = 0
    for group in list(iter_local(root, "wgp")):
        container = drawing_container(group)
        parent = container.getparent()
        if parent is None:
            continue
        index = parent.index(container)
        pictures = [pic for pic in iter_local(group, "pic")]
        drawings = []
        for pic in pictures:
            blip = None
            for blip_fill in iter_local(pic, "blipFill"):
                blip = fill_blip(blip_fill)
                if blip is not None:
                    break
            if blip is None:
                continue
            xfrm = None
            sp_pr = find_descendant(pic, "spPr")
            if sp_pr is not None:
                xfrm = find_descendant(sp_pr, "xfrm")
            drawings.append(build_drawing(blip, xfrm=xfrm, alt=picture_alt(pic)))
        if not drawings:
            continue
        parent.remove(container)
        for offset, drawing in enumerate(drawings):
            parent.insert(index + offset, drawing)
        changed += 1

    for shape in list(iter_local(root, "wsp")):
        if shape.getparent() is None:
            continue
        if any(True for _ in iter_local(shape, "pic")):
            continue
        blips = []
        for blip_fill in list(iter_local(shape, "blipFill")):
            inside_pic = False
            walker = blip_fill
            while walker is not None and walker is not shape:
                if local(walker) == "pic":
                    inside_pic = True
                    break
                walker = walker.getparent()
            if inside_pic:
                continue
            blip = fill_blip(blip_fill)
            if blip is not None:
                blips.append(blip)
        if not blips:
            continue
        container = drawing_container(shape)
        parent = container.getparent()
        if parent is None:
            continue
        index = parent.index(container)
        xfrm = None
        sp_pr = find_descendant(shape, "spPr")
        if sp_pr is not None:
            xfrm = find_descendant(sp_pr, "xfrm")
        parent.remove(container)
        alt = picture_alt(shape)
        for offset, blip in enumerate(blips):
            parent.insert(index + offset, build_drawing(blip, xfrm=xfrm, alt=alt))
        changed += 1
    return changed


def normalize_document(root):
    from lxml import etree

    changed = 0
    for alternate in list(iter_local(root, "AlternateContent")):
        parent = alternate.getparent()
        if parent is None:
            continue
        choice = first_child(alternate, "Choice")
        fallback = first_child(alternate, "Fallback")
        if choice is None:
            continue
        # A Choice-only image is dropped by mammoth entirely, so promote it too; promote only
        # when the Choice carries the picture and the Fallback cannot replace it.
        if (fallback is not None and contains_image(fallback)) or not contains_image(choice):
            continue
        index = parent.index(alternate)
        children = list(choice)
        parent.remove(alternate)
        for offset, child in enumerate(children):
            parent.insert(index + offset, child)
        changed += 1

    for image_data in list(iter_local(root, "imagedata")):
        relid = attr(image_data, "relid")
        if relid and not attr(image_data, "id"):
            set_attr(image_data, "r", "id", relid)
            changed += 1

    changed += flatten_groups(root)
    return changed


def document_media_refs(root):
    rel_ids = set()
    for node in root.iter():
        if local(node) not in ("blip", "svgBlip", "imagedata"):
            continue
        for key in list(node.attrib.keys()):
            name = key.split("}", 1)[1] if key.startswith("{") else key
            if name in ("embed", "id", "relid"):
                value = node.attrib[key]
                if value:
                    rel_ids.add(value)
    return rel_ids


def relationships(zin, part_name):
    rels_name = os.path.join(os.path.dirname(part_name), "_rels", os.path.basename(part_name) + ".rels")
    try:
        raw = zin.read(rels_name.replace(os.sep, "/"))
    except KeyError:
        return {}
    from lxml import etree

    try:
        root = etree.fromstring(raw, parser=etree.XMLParser(recover=True))
    except Exception:
        return {}
    mapping = {}
    if root is None:
        return mapping
    for node in root.iter():
        if local(node) != "Relationship":
            continue
        rel_id = attr(node, "Id")
        target = attr(node, "Target")
        if rel_id and target:
            mapping[rel_id] = target
    return mapping


def preprocess_docx(path, warnings):
    from lxml import etree

    data = open(path, "rb").read()
    source = zipfile.ZipFile(io.BytesIO(data))
    parts = {}
    referenced = []
    for name in ("word/document.xml", "word/footnotes.xml", "word/endnotes.xml"):
        try:
            raw = source.read(name)
        except KeyError:
            continue
        try:
            root = etree.fromstring(raw, parser=etree.XMLParser(recover=True, remove_blank_text=False, huge_tree=True))
        except Exception as exc:
            warn("Could not pre-parse %s: %s" % (name, exc))
            continue
        if root is None:
            continue
        rel_map = relationships(source, name)
        for rel_id in document_media_refs(root):
            target = rel_map.get(rel_id)
            if not target:
                continue
            base = os.path.basename(target)
            if base and base not in referenced:
                referenced.append(base)
        normalize_document(root)
        parts[name] = etree.tostring(root, xml_declaration=True, encoding="UTF-8", standalone=True)

    buffer = io.BytesIO()
    output = zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED)
    for item in source.infolist():
        if item.filename in parts:
            output.writestr(item, parts[item.filename])
        else:
            output.writestr(item, source.read(item.filename))
    output.close()
    source.close()
    return buffer.getvalue(), referenced


def convert_docx(path, output_path, media_dir):
    os.makedirs(media_dir, exist_ok=True)
    import mammoth

    warnings = WARNINGS
    normalized, referenced = preprocess_docx(path, warnings)
    counter = {"value": 0}
    processed_digests = {}

    def convert_image(image):
        counter["value"] += 1
        content_type = (getattr(image, "content_type", "") or "").lower()
        with image.open() as handle:
            data = handle.read()
        processed_digests[hashlib.sha1(data).hexdigest()] = True
        if not content_type:
            content_type = guess_type(data)
        stem = "docx_img_%03d" % counter["value"]
        file_name = save_media(data, content_type, MIME_EXTENSION.get(content_type, "bin"), stem, media_dir)
        if not file_name:
            return []
        alt = sanitize_alt(getattr(image, "alt_text", "") or "")
        return {"src": "_md_media/" + file_name, "alt": alt}

    # Keep MarkItDown's OMML -> LaTeX pre-processing so equations still reach mammoth as text.
    mammoth_input = io.BytesIO(normalized)
    try:
        from markitdown.converter_utils.docx.pre_process import pre_process_docx as _math_pre_process

        mammoth_input = io.BytesIO(_math_pre_process(io.BytesIO(normalized)).read())
    except ImportError:
        pass
    except Exception as exc:
        warn("MarkItDown media: OMML math pre-processing was skipped (%s)." % exc)

    result = mammoth.convert_to_html(
        mammoth_input, convert_image=mammoth.images.img_element(convert_image)
    )
    html = result.value or ""
    for message in getattr(result, "messages", []) or []:
        text = getattr(message, "message", "") or str(message)
        # Bytes are transcoded to web-safe formats by save_media, so mammoth content-type
        # grumbles no longer apply to the emitted assets.
        if "unlikely to display" in text.lower():
            continue
        if "image" in text.lower():
            warn("MarkItDown media: %s" % text)

    _CustomMarkdownify = None
    for module_name, class_name in (
        ("markitdown.converters._markdownify", "_CustomMarkdownify"),
        ("markitdown.converters._docx_converter", "_CustomMarkdownify"),
        ("markitdown.converters.docx", "_CustomMarkdownify"),
        ("markdownify", "MarkdownConverter"),
    ):
        try:
            module = __import__(module_name, fromlist=[class_name])
            _CustomMarkdownify = getattr(module, class_name)
            break
        except Exception:
            continue
    if _CustomMarkdownify is None:
        raise RuntimeError("markdownify is unavailable; reinstall markitdown[all]")

    markdown = _CustomMarkdownify(
        keep_data_uris=True,
        keep_inline_images_in=["td", "th", "h1", "h2", "h3", "h4", "h5", "h6", "a", "p", "li"],
        heading_style="ATX",
    ).convert(html)

    missing = []
    normalized_zip = zipfile.ZipFile(io.BytesIO(normalized))
    for name in referenced:
        member = "word/media/" + name
        try:
            raw = normalized_zip.read(member)
        except KeyError:
            continue
        if hashlib.sha1(raw).hexdigest() in processed_digests:
            continue
        content_type = guess_type(raw)
        file_name = save_media(
            raw, content_type, MIME_EXTENSION.get(content_type, "bin"), "docx_media_%03d" % (len(missing) + 1), media_dir, name
        )
        if not file_name:
            continue
        missing.append(name)
        markdown = markdown.rstrip() + "\n\n![" + sanitize_alt(name) + "](_md_media/" + file_name + ")\n"
    if missing:
        warn(
            "Recovered %d image(s) referenced by word/document.xml but not emitted by the body converter: %s"
            % (len(missing), ", ".join(missing[:5]))
        )
    if counter["value"] == 0:
        warn("No embedded images were found in the Word document.")

    with open(output_path, "w", encoding="utf-8") as handle:
        handle.write(markdown)
    return counter["value"] + len(missing)


# --------------------------------------------------------------------------- PDF


def box_of(item):
    return (float(item["x0"]), float(item["top"]), float(item["x1"]), float(item["bottom"]))


def union_box(left, right):
    return (min(left[0], right[0]), min(left[1], right[1]), max(left[2], right[2]), max(left[3], right[3]))


def boxes_touch(left, right, gap):
    return not (
        left[2] + gap < right[0]
        or right[2] + gap < left[0]
        or left[3] + gap < right[1]
        or right[3] + gap < left[1]
    )


def merge_boxes(boxes, gap=4.0):
    pending = list(boxes)
    merged = True
    while merged:
        merged = False
        result = []
        for box in pending:
            for index, existing in enumerate(result):
                if boxes_touch(existing, box, gap):
                    result[index] = union_box(existing, box)
                    merged = True
                    break
            else:
                result.append(box)
        pending = result
    return pending


def box_area(box):
    return max(0.0, box[2] - box[0]) * max(0.0, box[3] - box[1])


def area_ratio(inner, outer):
    total = box_area(outer)
    if total <= 0:
        return 0.0
    overlap_w = max(0.0, min(inner[2], outer[2]) - max(inner[0], outer[0]))
    overlap_h = max(0.0, min(inner[3], outer[3]) - max(inner[1], outer[1]))
    return (overlap_w * overlap_h) / total


def point_inside(box, x, y):
    return box[0] <= x <= box[2] and box[1] <= y <= box[3]


def table_boxes(page):
    boxes = []
    try:
        for table in page.find_tables():
            bbox = getattr(table, "bbox", None)
            if bbox:
                boxes.append((float(bbox[0]), float(bbox[1]), float(bbox[2]), float(bbox[3])))
    except Exception:
        return []
    return boxes


def vector_clusters(page, excluded):
    curves = []
    for curve in getattr(page, "curves", []) or []:
        box = None
        if all(key in curve for key in ("x0", "x1", "top", "bottom")):
            box = box_of(curve)
        elif curve.get("pts"):
            xs = [point[0] for point in curve["pts"]]
            ys = [point[1] for point in curve["pts"]]
            box = (min(xs), min(ys), max(xs), max(ys))
        if box is None:
            continue
        if any(area_ratio(box, table) > 0.5 for table in excluded):
            continue
        curves.append(box)
    clusters = []
    for group in merge_boxes(curves, gap=25.0):
        members = [box for box in curves if boxes_touch(box, group, 0.0)]
        width = group[2] - group[0]
        height = group[3] - group[1]
        if len(members) >= 3 and width >= 80.0 and height >= 50.0:
            clusters.append(group)
    return clusters


def collect_figures(pdf):
    pages = pdf.pages
    raster_by_page = []
    vector_by_page = []
    logo_pages = {}
    per_page = []

    # Pass 1: per-page candidates and the cross-page repeated-logo tally. Suppression needs the
    # tally from every page first, otherwise pages 1-2 would keep a logo that pages 3+ drop.
    for page in pages:
        excluded = table_boxes(page)
        candidates = []
        for image in getattr(page, "images", []) or []:
            box = box_of(image)
            width = box[2] - box[0]
            height = box[3] - box[1]
            if width < 24.0 or height < 24.0:
                continue
            stream_data = b""
            stream = image.get("stream")
            if stream is not None:
                try:
                    stream_data = stream.get_data() if hasattr(stream, "get_data") else bytes(stream)
                except Exception:
                    stream_data = b""
            digest = hashlib.md5(
                stream_data + str(image.get("srcsize")).encode("utf-8", "ignore")
            ).hexdigest()
            small = width <= 64.0 and height <= 64.0
            page_height = float(page.height) or 1.0
            in_band = box[3] <= page_height * 0.1 or box[1] >= page_height * 0.9
            if small and in_band:
                logo_pages.setdefault(digest, set()).add(page.page_number)
                image["_dita_hash"] = digest
            candidates.append((box, image))
        per_page.append((page, excluded, candidates))

    # Pass 2: merge tiled strips and drop header/footer logos that repeat on 3+ pages.
    for page, excluded, candidates in per_page:
        merged = merge_boxes([box for box, _image in candidates], gap=4.0)
        kept = []
        for box in merged:
            sources = [image for candidate, image in candidates if boxes_touch(candidate, box, 0.0)]
            hash_value = next((image.get("_dita_hash") for image in sources if image.get("_dita_hash")), None)
            if hash_value and len(logo_pages.get(hash_value, ())) >= 3:
                continue
            kept.append({"kind": "raster", "box": box, "image": sources[0] if sources else None})
        raster_by_page.append(kept)
        vector_by_page.append(
            [{"kind": "vector", "box": box, "image": None} for box in vector_clusters(page, excluded)]
        )
    return raster_by_page, vector_by_page


def render_page(pdfium_document, index):
    page = pdfium_document[index]
    scale = 150.0 / 72.0
    width = float(page.get_width())
    height = float(page.get_height())
    longest = max(width, height) * scale
    if longest > 3200.0 and longest > 0:
        scale *= 3200.0 / longest
    bitmap = page.render(scale=scale)
    return bitmap.to_pil(), scale


def crop_figure(pil_image, box, scale):
    left = int(max(0, round(box[0] * scale)))
    top = int(max(0, round(box[1] * scale)))
    right = int(min(pil_image.width, round(box[2] * scale)))
    bottom = int(min(pil_image.height, round(box[3] * scale)))
    if right - left < 4 or bottom - top < 4:
        return None
    return pil_image.crop((left, top, right, bottom))


def render_pdf(pdf, path, media_dir, output_path):
    from PIL import Image

    warnings = WARNINGS
    os.makedirs(media_dir, exist_ok=True)
    raster_by_page, vector_by_page = collect_figures(pdf)
    total = sum(len(items) for items in raster_by_page) + sum(len(items) for items in vector_by_page)
    if total == 0:
        warn("No raster or vector figures were detected; used MarkItDown's native PDF text converter.")
        return None

    try:
        import pypdfium2 as pdfium

        pdfium_document = pdfium.PdfDocument(path)
    except Exception as exc:
        warn("pypdfium2 rendering is unavailable (%s); falling back to raw image streams." % exc)
        pdfium_document = None

    line_sizes = []
    page_lines = []
    page_tables = []
    for page in pdf.pages:
        lines = []
        try:
            raw_lines = page.extract_text_lines() or []
        except Exception:
            raw_lines = []
        for line in raw_lines:
            sizes = [float(char.get("size") or 0) for char in line.get("chars", []) if char.get("size")]
            size = sorted(sizes)[len(sizes) // 2] if sizes else 0.0
            box = box_of(line)
            lines.append({"box": box, "text": line.get("text") or "", "size": size})
            if size > 0:
                line_sizes.append(size)
        page_lines.append(lines)
        page_tables.append(page.find_tables() if hasattr(page, "find_tables") else [])

    median_size = sorted(line_sizes)[len(line_sizes) // 2] if line_sizes else 0.0

    rendered_pages = {}
    image_count = 0
    page_markdown = []

    for page_index, page in enumerate(pdf.pages):
        figures = raster_by_page[page_index] + vector_by_page[page_index]
        figure_boxes = []
        saved = []
        if figures:
            if pdfium_document is not None:
                try:
                    rendered_pages[page_index] = render_page(pdfium_document, page_index)
                except Exception as exc:
                    warn("Page %d could not be rendered (%s); using raw image streams." % (page_index + 1, exc))
            for figure_index, figure in enumerate(figures):
                file_name = "pdf_p%03d_img%03d.png" % (page_index + 1, figure_index + 1)
                target = os.path.join(media_dir, file_name)
                saved_image = None
                if page_index in rendered_pages:
                    pil_image, scale = rendered_pages[page_index]
                    crop = crop_figure(pil_image, figure["box"], scale)
                    if crop is not None:
                        crop.save(target, format="PNG")
                        saved_image = file_name
                if saved_image is None and figure.get("image") is not None:
                    stream = figure["image"].get("stream")
                    if stream:
                        try:
                            raw_image = stream.get_data() if hasattr(stream, "get_data") else bytes(stream)
                            decoded = Image.open(io.BytesIO(raw_image))
                            decoded.convert("RGB").save(target, format="PNG")
                            saved_image = file_name
                        except Exception:
                            saved_image = None
                if saved_image is None:
                    warn("Figure %d on page %d could not be cropped and was skipped." % (figure_index + 1, page_index + 1))
                    continue
                figure_boxes.append(figure["box"])
                saved.append((figure["box"], saved_image))
                image_count += 1
        else:
            rendered_pages.pop(page_index, None)

        items = []
        emitted_table_boxes = []
        for box, file_name in saved:
            items.append((box[1], box[0], "figure", "![](_md_media/%s)" % file_name))
        for table in page_tables[page_index]:
            try:
                rows = table.extract()
            except Exception:
                continue
            if not rows:
                continue
            header = rows[0]
            lines_out = ["| " + " | ".join((cell or "").replace("|", "\\|").replace("\n", " ") for cell in header) + " |"]
            lines_out.append("| " + " | ".join("---" for _ in header) + " |")
            for row in rows[1:]:
                lines_out.append(
                    "| "
                    + " | ".join((cell or "").replace("|", "\\|").replace("\n", " ") for cell in row)
                    + " |"
                )
            bbox = getattr(table, "bbox", None) or (0, 0, 0, 0)
            emitted_table_boxes.append(
                (float(bbox[0]), float(bbox[1]), float(bbox[2]), float(bbox[3]))
            )
            items.append((float(bbox[1]), float(bbox[0]), "table", "\n".join(lines_out)))

        for line in page_lines[page_index]:
            box = line["box"]
            center_x = (box[0] + box[2]) / 2.0
            center_y = (box[1] + box[3]) / 2.0
            # Text inside a cropped figure or an emitted table would duplicate the rendered content.
            if any(
                point_inside(
                    (figure[0] - 1.0, figure[1] - 1.0, figure[2] + 1.0, figure[3] + 1.0),
                    center_x,
                    center_y,
                )
                for figure in figure_boxes
            ):
                continue
            if any(
                point_inside(
                    (table[0] - 1.0, table[1] - 1.0, table[2] + 1.0, table[3] + 1.0),
                    center_x,
                    center_y,
                )
                for table in emitted_table_boxes
            ):
                continue
            text = (line["text"] or "").strip()
            if not text:
                continue
            style = "text"
            if median_size > 0 and line["size"] >= median_size * 1.45:
                style = "h2"
            elif median_size > 0 and line["size"] >= median_size * 1.15:
                style = "h3"
            items.append((box[1], box[0], style, text))

        items.sort(key=lambda item: (round(item[0], 1), item[1]))
        blocks = []
        paragraph = []
        last_box = None
        for top, left, style, text in items:
            if style in ("figure", "table", "h2", "h3"):
                if paragraph:
                    blocks.append(" ".join(paragraph))
                    paragraph = []
                last_box = None
                if style == "h2":
                    blocks.append("## " + text)
                elif style == "h3":
                    blocks.append("### " + text)
                else:
                    blocks.append(text)
                continue
            if paragraph and last_box is not None:
                gap = top - last_box[1]
                ratio = (last_box[3] - last_box[1]) or 1.0
                if gap > ratio * 0.9:
                    blocks.append(" ".join(paragraph))
                    paragraph = []
            paragraph.append(text)
            last_box = (left, top, left, top + (median_size or 12.0))
        if paragraph:
            blocks.append(" ".join(paragraph))
        if blocks:
            page_markdown.append("\n\n".join(blocks))

    if pdfium_document is not None:
        try:
            pdfium_document.close()
        except Exception:
            pass

    markdown = ("\n\n".join(page_markdown)).strip() + "\n"
    with open(output_path, "w", encoding="utf-8") as handle:
        handle.write(markdown)
    return image_count


def native_pdf_markdown(path, output_path):
    try:
        from markitdown import MarkItDown
    except Exception as exc:
        raise RuntimeError("markitdown is not importable: %s" % exc)
    result = MarkItDown(enable_plugins=False).convert(path)
    text = getattr(result, "text_content", None) or getattr(result, "markdown", None) or ""
    with open(output_path, "w", encoding="utf-8") as handle:
        handle.write(text)
    return text


def main():
    if len(sys.argv) < 5:
        sys.stderr.write("usage: helper.py <docx|pdf> <source> <output> <mediaDir>\n")
        return 2
    mode = sys.argv[1]
    source = sys.argv[2]
    output_path = sys.argv[3]
    media_dir = sys.argv[4]
    os.makedirs(os.path.dirname(output_path) or ".", exist_ok=True)

    try:
        if mode == "docx":
            count = convert_docx(source, output_path, media_dir)
        elif mode == "pdf":
            import pdfplumber

            with pdfplumber.open(source) as pdf:
                count = render_pdf(pdf, source, media_dir, output_path)
            if count is None:
                native_pdf_markdown(source, output_path)
                count = 0
        else:
            raise RuntimeError("unsupported mode: %s" % mode)
    except Exception as exc:
        import traceback

        traceback.print_exc()
        sys.stdout.write(json.dumps({"imageCount": 0, "warnings": ["media helper failed: %s" % exc]}) + "\n")
        return 1

    sys.stdout.write(json.dumps({"imageCount": count, "warnings": WARNINGS}) + "\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
`;
