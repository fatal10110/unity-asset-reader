#!/usr/bin/env python3
"""Goldens for bundles of Unity 6000.7 and later, from Unity's own tools (#558).

UnityPy 1.25.4 cannot read UnityFS format 9 or SerializedFile format 26, so the
parsing reference for these files, and only for these, is what ships with the
editor in Editor/Data/Tools: `WebExtract` unpacks a bundle, `binary2text`
prints a SerializedFile (plan section 5, revision 2026-12-26e).

For each fixture bundle under fixtures/bundles/editor/6000.7.*, this writes to
fixtures/unity-tool-goldens.json:

- `files`: size and sha256 of every file WebExtract takes out of it
- `serialized`: for a file with type trees, every type's tree as
  [level, type, name, byteSize, version] and every object's value. A file
  without type trees has none: binary2text cannot print it.

Values are as in goldens.json: 64-bit integers as decimal strings, byte arrays
as "hex:<hex>", floats by their bits as "f32:<hex>" / "f64:<hex>", pairs as
two-element lists. binary2text prints the floats of [SerializeReference] data
to 6 digits only and without bits; those are "g6:<text>". It prints a char array
(a font's data) in a form that does not tell the character 0 from the byte 0, so
only its length is recorded, as "chars:<count>".

binary2text runs twice per file, as -hexfloat, which adds the bits, also turns
the integers after the first float into hex. Both print the same lines.

Usage, from WSL (the tools are Windows programs, so --work must be a folder
Windows can reach) or from Windows:

    python3 scripts/make-unity-tool-goldens.py --tools <Editor>/Data/Tools --work <folder>
"""

from __future__ import annotations

import argparse
import hashlib
import json
import pathlib
import re
import shutil
import subprocess

ROOT = pathlib.Path(__file__).resolve().parent.parent
BUNDLES = ROOT / "fixtures" / "bundles"
OUT = ROOT / "fixtures" / "unity-tool-goldens.json"

INT64 = {"SInt64", "UInt64", "long long", "unsigned long long", "FileSize"}
FLOATS = {"float", "double"}
BYTES = {"UInt8", "SInt8"}
TREE_LINE = re.compile(r"^(.*?): (.*) v(\d+)(?: \((\d+) bytes\))?$")
FLOAT_BITS = re.compile(r"\(0x([0-9a-f]+)\)$")


def tool(tools: pathlib.Path, name: str, *args: str, cwd: pathlib.Path) -> None:
    """Run one of Unity's tools on names relative to `cwd`; its paths stay valid on both systems."""
    subprocess.run([str(tools / f"{name}.exe"), *args], cwd=cwd, check=True,
                   stdout=subprocess.DEVNULL, timeout=60)


class Tree:
    """A printed type tree: [level, type, name, byteSize, version] in pre-order."""

    def __init__(self, nodes: list[list]):
        self.nodes = nodes

    def children(self, i: int) -> list[int]:
        out, level = [], self.nodes[i][0]
        for k in range(i + 1, len(self.nodes)):
            if self.nodes[k][0] <= level:
                break
            if self.nodes[k][0] == level + 1:
                out.append(k)
        return out


def read_types(lines: list[str]) -> list[dict]:
    """The `Types:` and `SerializeReference Types:` sections, up to the objects."""
    types: list[dict] = []
    in_refs = False
    for line in lines:
        text = line.strip()
        if line.startswith("SerializeReference Types:"):
            in_refs = True
        elif text.startswith("PersistentTypeID "):
            types.append({"classId": int(text.split()[1]), "ref": in_refs, "nodes": []})
        elif text.startswith("TypeTreeHash "):
            # Printed as two 64-bit integers, stored little-endian.
            halves = re.fullmatch(r"TypeTreeHash (.{16})(.{16})", text).groups()
            types[-1]["oldTypeHash"] = "".join(bytes.fromhex(h)[::-1].hex() for h in halves)
        elif text.startswith("C# type "):
            asm, ns, cls = re.fullmatch(r"C# type asm: (.*?) ns: (.*?) ?class: (.*)", text).groups()
            types[-1]["script"] = [cls, ns.strip(), asm]
        elif types and (match := TREE_LINE.match(text)) and line.startswith("\t\t"):
            name, kind, version, size = match.groups()
            level = len(line) - len(line.lstrip("\t")) - 2
            types[-1]["nodes"].append([level, kind, name, int(size) if size else -1, int(version)])
    return types


class Printed:
    """The object section of binary2text's two outputs, read along a type tree."""

    def __init__(self, plain: list[str], hexed: list[str], refs: dict[tuple, Tree]):
        assert len(plain) == len(hexed), "the two outputs differ in length"
        self.plain, self.hexed, self.refs, self.at = plain, hexed, refs, 0

    def blank(self) -> None:
        while self.at < len(self.plain) and not self.plain[self.at].strip():
            self.at += 1

    @staticmethod
    def text(line: str) -> str:
        """A line without its node index and indentation."""
        return re.sub(r"^ *\d+: ", "", line).lstrip("\t")

    def take(self) -> tuple[str, str]:
        self.blank()
        self.at += 1
        return self.text(self.plain[self.at - 1]), self.text(self.hexed[self.at - 1])

    def peek(self) -> str:
        self.blank()
        return self.text(self.plain[self.at]) if self.at < len(self.plain) else ""

    @staticmethod
    def scalar(kind: str, plain: str, hexed: str):
        if kind in FLOATS:
            bits = FLOAT_BITS.search(hexed)
            if not bits:
                return f"g6:{plain}"
            return f"f32:{bits[1].zfill(8)}" if kind == "float" else f"f64:{bits[1].zfill(16)}"
        if kind == "bool":
            return {"0": False, "1": True}[plain]
        value = int(plain)
        return str(value) if kind in INT64 else value

    def string(self, name: str) -> str:
        line, _ = self.take()
        assert line.startswith(f'{name} "'), (name, line)
        while not line.endswith('" (string)'):  # a string with line breaks
            line += "\n" + self.plain[self.at]
            self.at += 1
        return line[len(name) + 2 : -len('" (string)')]

    def rows(self, kind: str, count: int) -> list:
        """`data (int) #0: 1 2 3` lines, up to `count` values."""
        out: list = []
        while len(out) < count:
            plain, hexed = self.take()
            head = f"data ({kind}) #{len(out)}: "
            assert plain.startswith(head), (head, plain)
            values = plain[len(head) :].split()
            bits = hexed.split(": ", 1)[1].split()
            assert len(values) == len(bits)
            out += [self.scalar(kind, a, b) for a, b in zip(values, bits)]
        assert len(out) == count
        return out

    def value(self, tree: Tree, i: int):
        _, kind, name, _, _ = tree.nodes[i]
        if kind == "string":
            return self.string(name)
        children = tree.children(i)
        if kind == "TypelessData":
            count = int(re.fullmatch(r"size (\d+) \(int\)", self.take()[0])[1])
            return "hex:" + bytes(self.rows("UInt8", count)).hex()
        if not children:
            plain, hexed = self.take()
            tail = f" ({kind})"
            assert plain.startswith(f"{name} ") and plain.endswith(tail), (name, kind, plain)
            return self.scalar(kind, plain[len(name) + 1 : -len(tail)], hexed[: -len(tail)])
        if kind == "GUID":
            text = re.fullmatch(rf"{re.escape(name)} ([0-9a-f]{{32}}) \(GUID\)", self.take()[0])[1]
            # Unity prints a GUID's four integers low digit first.
            return {tree.nodes[c][2]: int(text[8 * k : 8 * k + 8][::-1], 16)
                    for k, c in enumerate(children)}
        if self.peek().startswith(f"{name} ("):  # x y z in one line
            plain, hexed = self.take()
            tail = f") ({kind})"
            assert plain.endswith(tail), plain
            values = plain[len(name) + 2 : -len(tail)].split()
            bits = hexed[len(name) + 2 : -len(tail)].split()
            if len(values) == 2 * len(children):  # RectOffset: each value behind its name
                names = [tree.nodes[c][2] for c in children]
                assert values[::2] == names and bits[::2] == names, plain
                values, bits = values[1::2], bits[1::2]
            assert len(values) == len(bits) == len(children), plain
            return {tree.nodes[c][2]: self.scalar(tree.nodes[c][1], a, b)
                    for c, a, b in zip(children, values, bits)}
        header, _ = self.take()
        assert header.startswith(f"{name}  ({kind})"), (name, kind, header)
        if tree.nodes[children[0]][1] == "Array":
            return self.array(tree, children[0])
        if kind == "pair":
            return [self.value(tree, c) for c in children]
        return self.fields(tree, children)

    def array(self, tree: Tree, i: int):
        element = tree.children(i)[1]
        kind = tree.nodes[element][1]
        count = int(re.fullmatch(r"size (\d+) \(int\)", self.take()[0])[1])
        if tree.children(element) or kind == "string":
            return [self.value(tree, element) for _ in range(count)]
        if kind == "char":
            while self.peek().startswith("data (char) #"):
                self.take()
            return f"chars:{count}"
        values = self.rows(kind, count)
        return "hex:" + bytes(v & 0xFF for v in values).hex() if kind in BYTES else values

    def fields(self, tree: Tree, children: list[int]) -> dict:
        out: dict = {}
        references = None
        for c in children:
            if self.peek() == "references (registry frame)":
                references = self.registry()
            out[tree.nodes[c][2]] = self.value(tree, c)
        if references is not None:
            out["references"] = references
        return out

    def registry(self) -> dict:
        """The [SerializeReference] frame, in the shape of registry version 2."""
        self.take()
        version = int(re.fullmatch(r"version (\d+) \(SInt32\)", self.take()[0])[1])
        assert re.fullmatch(r"Types \(\d+ types\)", self.take()[0])
        entries = []
        head = re.compile(r"rid (-?\d+) \(class: (.*), ns: (.*), asm: (.*)\) \[byteSize: \d+\]")
        while match := head.fullmatch(self.peek()):
            self.take()
            rid, cls, ns, asm = match.groups()
            entry: dict = {"rid": rid, "type": {"class": cls, "ns": ns, "asm": asm}}
            if cls:
                self.take()  # the type's name again
                tree = self.refs[(cls, ns, asm)]
                entry["data"] = self.fields(tree, tree.children(0))
            entries.append(entry)
        return {"version": version, "RefIds": entries}


def read_serialized(plain: str, hexed: str) -> dict:
    lines, hex_lines = plain.split("\n"), hexed.split("\n")
    start = lines.index("Object Data:")
    types = read_types(lines[:start])
    trees = {(t["classId"], t["oldTypeHash"]): Tree(t["nodes"]) for t in types if not t["ref"]}
    refs = {tuple(t["script"]): Tree(t["nodes"]) for t in types if t["ref"]}
    printed = Printed(lines[start + 1 :], hex_lines[start + 1 :], refs)
    objects: dict = {}
    head = re.compile(r"ID: (-?\d+) \(ClassID: (-?\d+)\) +0: (.*) \[size: .*\]")
    while printed.peek():
        line = printed.take()[0]
        match = head.fullmatch(line)
        assert match, line
        path_id, class_id = match[1], int(match[2])
        # The header names the class only, so scripts of one bundle are tried in turn.
        candidates = [tree for (cid, _), tree in trees.items() if cid == class_id]
        at, errors = printed.at, []
        for tree in candidates:
            printed.at = at
            try:
                value = printed.fields(tree, tree.children(0))
                assert not printed.peek() or printed.peek().startswith("ID: "), printed.peek()
                break
            except (AssertionError, ValueError, TypeError) as error:
                errors.append(error)
        else:
            raise SystemExit(f"object {path_id} (class {class_id}): {errors}")
        objects[path_id] = {"classId": class_id, "value": value}
    return {"types": types, "objects": objects}


def bundle_golden(bundle: pathlib.Path, tools: pathlib.Path, work: pathlib.Path) -> dict:
    """What Unity's tools say about one bundle; `work` is emptied first."""
    if work.exists():
        shutil.rmtree(work)
    work.mkdir(parents=True)
    shutil.copyfile(bundle, work / "bundle")
    tool(tools, "WebExtract", "bundle", cwd=work)
    out: dict = {"files": {}, "serialized": {}}
    for path in sorted((work / "bundle_data").iterdir()):
        data = path.read_bytes()
        out["files"][path.name] = {"size": len(data), "sha256": hashlib.sha256(data).hexdigest()}
        if path.suffix:  # .resS, .resource
            continue
        texts = []
        for mode in ([], ["-hexfloat"]):
            tool(tools, "binary2text", f"bundle_data/{path.name}", "out.txt", "-detailed",
                 "-typeinfo", *mode, cwd=work)
            texts.append((work / "out.txt").read_bytes().decode("utf-8").replace("\r\n", "\n"))
        if "without type tree" not in texts[0]:
            out["serialized"][path.name] = read_serialized(*texts)
    return out


def compact(value, level: int = 0) -> str:
    """JSON with one line per object, type and file, so a diff stays readable."""
    if isinstance(value, dict) and value and level < 6:
        pad = " " * (level + 1)
        body = ",\n".join(f"{pad}{json.dumps(k)}: {compact(v, level + 1)}" for k, v in value.items())
        return "{\n" + body + "\n" + " " * level + "}"
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--tools", type=pathlib.Path, required=True, help="<editor>/Editor/Data/Tools")
    parser.add_argument("--work", type=pathlib.Path, required=True, help="folder for scratch files")
    parser.add_argument("--bundles", type=pathlib.Path, help="other bundles than the fixtures")
    parser.add_argument("--out", type=pathlib.Path, default=OUT)
    args = parser.parse_args()
    if args.bundles and args.out == OUT:
        parser.error("--bundles needs --out: the committed goldens hold the fixtures only")
    base = args.bundles or BUNDLES
    paths = sorted(base.rglob("*") if args.bundles else base.glob("editor/6000.7.*/**/*"))
    bundles = [p for p in paths if p.is_file() and p.suffix != ".manifest"]
    fixtures = {}
    for bundle in bundles:
        name = bundle.relative_to(base).as_posix()
        fixtures[name] = bundle_golden(bundle, args.tools, args.work / "uar-unity-tools")
        print(name)
    golden = {"_generator": "scripts/make-unity-tool-goldens.py",
              "_oracle": "WebExtract and binary2text of the Unity editor", "fixtures": fixtures}
    args.out.write_text(compact(golden) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
