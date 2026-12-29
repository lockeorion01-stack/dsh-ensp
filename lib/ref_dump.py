"""Dump a .docx / .pptx / .txt to plain text so the model reads it once.

Read once with python-docx and the locked lxml dependency, then reuse the text.
"""
import json
import os
import re
import sys
import zipfile


def dump_docx(path):
    from docx import Document

    doc = Document(path)
    lines = []
    for paragraph in doc.paragraphs:
        text = paragraph.text.strip()
        if text:
            lines.append(text)
    for index, table in enumerate(doc.tables, 1):
        lines.append("")
        lines.append("[表格 %d]" % index)
        for row in table.rows:
            cells = [cell.text.strip().replace("\n", " ") for cell in row.cells]
            lines.append(" | ".join(cells))
    return lines, {"paragraphs": len(doc.paragraphs), "tables": len(doc.tables)}


def dump_pptx(path):
    """Read slide text in presentation order. Never expand ZIP members to disk."""
    from lxml import etree

    presentation = "{http://schemas.openxmlformats.org/presentationml/2006/main}"
    drawing = "{http://schemas.openxmlformats.org/drawingml/2006/main}"
    rel = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id"
    lines = []
    remaining = 128 * 1024 * 1024
    with zipfile.ZipFile(path) as archive:
        def part(name):
            nonlocal remaining
            size = archive.getinfo(name).file_size
            if size > min(remaining, 16 * 1024 * 1024):
                raise SystemExit("PPTX slide XML exceeds size limit")
            remaining -= size
            parser = etree.XMLParser(resolve_entities=False, no_network=True, load_dtd=False)
            root = etree.fromstring(archive.read(name), parser)
            if root.getroottree().docinfo.doctype:
                raise SystemExit("unsupported DTD in PPTX")
            return root

        def text(element):
            return "".join(node.text or "" for node in element.iter(drawing + "t")).strip()

        order = part("ppt/presentation.xml").find(presentation + "sldIdLst")
        if order is None:
            raise SystemExit("PPTX has no slide list")
        refs = {item.get("Id"): item.get("Target") for item in part("ppt/_rels/presentation.xml.rels")
                if item.get("TargetMode") != "External"}
        slides = order.findall(presentation + "sldId")
        for number, item in enumerate(slides, 1):
            target = refs.get(item.get(rel)) or ""
            if not re.fullmatch(r"(?:/ppt/)?slides/slide[0-9]+\.xml", target):
                raise SystemExit("missing or unsupported PPTX slide relationship")
            slide = part(target[1:] if target.startswith("/") else "ppt/" + target)
            lines.extend(["", "[第 %d 页]" % number])
            for element in slide.iter(drawing + "p", drawing + "tr"):
                if element.tag == drawing + "tr":
                    lines.append(" | ".join(" ".join(text(p) for p in cell.iter(drawing + "p"))
                                            for cell in element.findall(drawing + "tc")))
                elif next(element.iterancestors(drawing + "tr"), None) is None:
                    paragraph = text(element)
                    if paragraph:
                        lines.append(paragraph)
    return lines, {"slides": len(slides)}


def main():
    if len(sys.argv) < 3:
        raise SystemExit("usage: ref_dump.py <input.docx|pptx|txt> <output.txt>")
    source, out = sys.argv[1], sys.argv[2]
    ext = os.path.splitext(source)[1].lower()
    if ext == ".docx":
        lines, meta = dump_docx(source)
        kind = "docx"
    elif ext == ".pptx":
        lines, meta = dump_pptx(source)
        kind = "pptx"
    elif ext in (".txt", ".md"):
        with open(source, "r", encoding="utf-8-sig") as handle:
            lines = [line.rstrip() for line in handle]
        meta, kind = {}, "text"
    else:
        raise SystemExit("unsupported file type: %s" % ext)

    body = "\n".join(lines).strip() + "\n"
    os.makedirs(os.path.dirname(os.path.abspath(out)), exist_ok=True)
    with open(out, "x", encoding="utf-8") as handle:
        handle.write(body)
    print(json.dumps({"out": out, "kind": kind, "chars": len(body),
                      "lines": len(body.splitlines()), **meta}, ensure_ascii=False))


if __name__ == "__main__":
    main()
