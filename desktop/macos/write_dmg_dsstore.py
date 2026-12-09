#!/usr/bin/env python3
"""
Deterministic, zero-dependency macOS Finder .DS_Store writer & verifier for BotCamp DMG.

Implements the complete Apple Desktop Services Store specification:
  - Buddy Allocator ("Bud1") with power-of-2 block splitting, offsets table, ToC, and 32 free lists
  - Desktop Services Database ("DSDB") B-Tree superblock and sorted UTF-16BE leaf/internal nodes
  - Carbon Alias Manager v2 record ("alis") for icvp["backgroundImageAlias"] (+ optional pBBk bookmark)
  - Full structural, B-Tree sort-order, Buddy partition, and Finder plist/Iloc verifier (--verify / --self-test)
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import plistlib
import struct
import sys
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any

# Seconds between Mac HFS epoch (1904-01-01 00:00:00 UTC) and Unix epoch (1970-01-01 00:00:00 UTC)
MAC_EPOCH_OFFSET = 2082844800
DEFAULT_FIXED_UNIX_TS = 1735689600  # 2025-01-01T00:00:00Z deterministic default

DEFAULT_WINDOW_X = 180
DEFAULT_WINDOW_Y = 160
DEFAULT_CANVAS_W = 660
DEFAULT_CANVAS_H = 420
DEFAULT_TITLEBAR_H = 28
DEFAULT_WINDOW_H = DEFAULT_CANVAS_H + DEFAULT_TITLEBAR_H  # 448pt total -> 660x420 content area

DEFAULT_ICON_SIZE = 120
DEFAULT_APP_POS = (180, 210)
DEFAULT_APPLICATIONS_POS = (480, 210)


def unix_to_mac_timestamp(ts: float) -> int:
    val = int(ts) + MAC_EPOCH_OFFSET
    return max(0, min(0xFFFFFFFF, val))


def build_carbon_alias_v2(
    volume_name: str = "BotCamp",
    bg_rel_posix: str = "/.background/background.tiff",
    background_file: Path | None = None,
    volume_root: Path | None = None,
) -> bytes:
    """
    Constructs a spec-compliant macOS Carbon Alias Record (version 2) targeting
    /.background/background.tiff on /Volumes/<volume_name>.
    """
    rel_clean = "/" + bg_rel_posix.lstrip("/")
    parts = [p for p in rel_clean.split("/") if p]
    if len(parts) < 2:
        raise ValueError(f"Expected background path inside hidden folder, got: {bg_rel_posix}")
    parent_name = parts[-2]
    target_name = parts[-1]

    vol_ctime = unix_to_mac_timestamp(DEFAULT_FIXED_UNIX_TS)
    target_ctime = unix_to_mac_timestamp(DEFAULT_FIXED_UNIX_TS)
    parent_cnid = 20
    target_cnid = 21

    if volume_root is not None and volume_root.exists():
        try:
            vst = os.stat(volume_root)
            vol_ctime = unix_to_mac_timestamp(getattr(vst, "st_birthtime", vst.st_ctime))
        except OSError:
            pass

    if background_file is not None and background_file.exists():
        try:
            fst = os.stat(background_file)
            pst = os.stat(background_file.parent)
            target_cnid = int(fst.st_ino) & 0xFFFFFFFF
            parent_cnid = int(pst.st_ino) & 0xFFFFFFFF
            target_ctime = unix_to_mac_timestamp(getattr(fst, "st_birthtime", fst.st_ctime))
        except OSError:
            pass

    buf = bytearray(150)

    def put_u16(off: int, val: int) -> None:
        struct.pack_into(">H", buf, off, val & 0xFFFF)

    def put_u32(off: int, val: int) -> None:
        struct.pack_into(">I", buf, off, val & 0xFFFFFFFF)

    def put_pascal(off: int, max_len: int, text: str) -> None:
        raw = text.encode("utf-8")[:max_len]
        buf[off] = len(raw)
        buf[off + 1 : off + 1 + len(raw)] = raw

    # Fixed 150-byte AliasRecord v2 header
    put_u32(0, 0)  # creator app code
    put_u16(6, 2)  # version = 2
    put_u16(8, 0)  # kind = 0 (file)
    put_pascal(10, 27, volume_name)
    put_u32(38, vol_ctime)
    buf[42:44] = b"H+"  # HFS+ signature
    put_u16(44, 5)  # disk type = 5 (ejectable disk image)
    put_u32(46, parent_cnid)
    put_pascal(50, 63, target_name)
    put_u32(114, target_cnid)
    put_u32(118, target_ctime)
    buf[122:126] = b"\x00\x00\x00\x00"  # file creator
    buf[126:130] = b"\x00\x00\x00\x00"  # file type
    put_u16(130, 0xFFFF)  # nlvl_from = -1
    put_u16(132, 0xFFFF)  # nlvl_to = -1
    put_u32(134, 0x00000D02)  # volume attributes
    put_u16(138, 0)  # filesystem id

    def append_tlv(tag: int, payload: bytes) -> None:
        buf.extend(struct.pack(">hH", tag, len(payload)))
        buf.extend(payload)
        if len(payload) % 2 == 1:
            buf.append(0)

    def encode_utf16_tag(text: str) -> bytes:
        u16 = text.encode("utf-16-be")
        char_count = len(u16) // 2
        return struct.pack(">H", char_count) + u16

    hfs_path = f"{volume_name}:{':'.join(parts)}"
    canonical_mount = f"/Volumes/{volume_name}"

    # Tag 0: Parent directory name
    append_tlv(0, parent_name.encode("utf-8"))
    # Tag 1: Parent CNID directory chain to root (2 = HFS root folder CNID)
    if parent_cnid not in (0, 2):
        append_tlv(1, struct.pack(">I", parent_cnid))
    # Tag 2: Carbon HFS colon-delimited path
    append_tlv(2, hfs_path.encode("utf-8"))
    # Tag 14: Unicode target filename (uint16 length + UTF-16BE)
    append_tlv(14, encode_utf16_tag(target_name))
    # Tag 15: Unicode volume name (uint16 length + UTF-16BE)
    append_tlv(15, encode_utf16_tag(volume_name))
    # Tag 18: Volume-relative POSIX path ("/.background/background.tiff")
    append_tlv(18, rel_clean.encode("utf-8"))
    # Tag 19: Canonical volume mountpoint ("/Volumes/BotCamp")
    append_tlv(19, canonical_mount.encode("utf-8"))
    # Tag -1: End of TLV chain
    append_tlv(-1, b"")

    put_u16(4, len(buf))
    return bytes(buf)


def parse_carbon_alias_v2(data: bytes) -> dict[str, Any]:
    """Parses and validates a Carbon Alias v2 record."""
    if len(data) < 154:
        raise ValueError(f"Alias record too short: {len(data)} bytes")
    total_size, version, kind = struct.unpack_from(">HHH", data, 4)
    if total_size != len(data):
        raise ValueError(f"Alias record size mismatch: header={total_size}, actual={len(data)}")
    if version != 2:
        raise ValueError(f"Unsupported Alias record version: {version}")
    vol_len = data[10]
    vol_name = data[11 : 11 + vol_len].decode("utf-8", errors="replace")
    target_len = data[50]
    target_name = data[51 : 51 + target_len].decode("utf-8", errors="replace")

    pos = 150
    tags: dict[int, bytes] = {}
    terminated = False
    while pos + 4 <= len(data):
        tag, length = struct.unpack_from(">hH", data, pos)
        pos += 4
        if pos + length > len(data):
            raise ValueError(f"Alias TLV tag {tag} overflows record")
        payload = data[pos : pos + length]
        pos += length
        if length % 2 == 1:
            pos += 1
        if tag == -1:
            terminated = True
            break
        tags[tag] = payload

    if not terminated:
        raise ValueError("Alias TLV stream missing -1 terminator tag")

    posix_path = tags.get(18, b"").decode("utf-8", errors="replace")
    mountpoint = tags.get(19, b"").decode("utf-8", errors="replace")
    return {
        "version": version,
        "kind": kind,
        "volume_name": vol_name,
        "target_name": target_name,
        "posix_path": posix_path,
        "mountpoint": mountpoint,
    }


@dataclass(frozen=True)
class DSStoreEntry:
    filename: str
    code: bytes  # 4-byte ASCII FourCharCode (e.g. b"Iloc", b"bwsp", b"icvp")
    data_type: bytes  # 4-byte ASCII type (b"bool", b"long", b"shor", b"blob", b"type", b"ustr", b"comp", b"dutc")
    value: Any

    def sort_key(self) -> tuple[bytes, bytes]:
        # macOS Finder compares filenames case-insensitively in UTF-16BE, then 4-char code by byte value
        return (self.filename.lower().encode("utf-16-be"), self.code)

    def encode(self) -> bytes:
        if len(self.code) != 4 or len(self.data_type) != 4:
            raise ValueError(f"Invalid code/type length on {self}")
        name_u16 = self.filename.encode("utf-16-be")
        char_len = len(name_u16) // 2
        header = struct.pack(">I", char_len) + name_u16 + self.code + self.data_type

        t = self.data_type
        if t == b"bool":
            body = struct.pack(">B", 1 if bool(self.value) else 0)
        elif t in (b"long", b"shor"):
            body = struct.pack(">I", int(self.value) & 0xFFFFFFFF)
        elif t == b"type":
            raw = self.value if isinstance(self.value, bytes) else str(self.value).encode("ascii")
            if len(raw) != 4:
                raise ValueError(f"FourCharCode 'type' value must be 4 bytes, got {raw!r}")
            body = raw
        elif t == b"blob":
            raw = bytes(self.value)
            body = struct.pack(">I", len(raw)) + raw
        elif t == b"ustr":
            u16 = str(self.value).encode("utf-16-be")
            body = struct.pack(">I", len(u16) // 2) + u16
        elif t in (b"comp", b"dutc"):
            body = struct.pack(">Q", int(self.value) & 0xFFFFFFFFFFFFFFFF)
        else:
            raise ValueError(f"Unsupported DS_Store entry type: {t!r}")

        return header + body


def decode_entry(buf: bytes, pos: int) -> tuple[DSStoreEntry, int]:
    if pos + 4 > len(buf):
        raise ValueError("Truncated record filename length")
    (char_len,) = struct.unpack_from(">I", buf, pos)
    pos += 4
    byte_len = char_len * 2
    if pos + byte_len + 8 > len(buf):
        raise ValueError("Truncated record header")
    filename = buf[pos : pos + byte_len].decode("utf-16-be")
    pos += byte_len
    code = buf[pos : pos + 4]
    data_type = buf[pos + 4 : pos + 8]
    pos += 8

    if data_type == b"bool":
        val = bool(buf[pos])
        pos += 1
    elif data_type in (b"long", b"shor"):
        (val,) = struct.unpack_from(">I", buf, pos)
        pos += 4
    elif data_type == b"type":
        val = buf[pos : pos + 4]
        pos += 4
    elif data_type == b"blob":
        (blen,) = struct.unpack_from(">I", buf, pos)
        pos += 4
        if pos + blen > len(buf):
            raise ValueError("Truncated blob payload")
        val = buf[pos : pos + blen]
        pos += blen
    elif data_type == b"ustr":
        (ulen,) = struct.unpack_from(">I", buf, pos)
        pos += 4
        ubytes = ulen * 2
        if pos + ubytes > len(buf):
            raise ValueError("Truncated ustr payload")
        val = buf[pos : pos + ubytes].decode("utf-16-be")
        pos += ubytes
    elif data_type in (b"comp", b"dutc"):
        (val,) = struct.unpack_from(">Q", buf, pos)
        pos += 8
    else:
        raise ValueError(f"Unknown DS_Store data_type {data_type!r} at offset {pos}")

    return DSStoreEntry(filename=filename, code=code, data_type=data_type, value=val), pos


class BuddyAllocator:
    """Power-of-2 binary buddy allocator matching Apple's CBuddyAllocator ('Bud1')."""

    def __init__(self, initial_arena_width: int = 14) -> None:
        if initial_arena_width < 12 or initial_arena_width > 30:
            raise ValueError("initial_arena_width must be between 12 and 30")
        self.arena_width = initial_arena_width
        self.freelists: list[list[int]] = [[] for _ in range(32)]
        self.freelists[initial_arena_width].append(0)
        self.blocks: dict[int, tuple[int, int]] = {}

        # Permanently reserve the 32-byte Bud1 header block at allocator offset 0 (width 5)
        hdr_off = self._alloc_raw(5)
        if hdr_off != 0:
            raise RuntimeError(f"Expected Bud1 header at allocator offset 0, got {hdr_off}")

    def _alloc_raw(self, width: int) -> int:
        width = max(5, width)
        k = width
        while k < 32 and not self.freelists[k]:
            k += 1
        if k >= 32:
            # Double the arena size by adding the upper buddy of the entire current arena
            cur_w = self.arena_width
            self.freelists[cur_w].append(1 << cur_w)
            self.arena_width += 1
            return self._alloc_raw(width)

        self.freelists[k].sort()
        offset = self.freelists[k].pop(0)
        while k > width:
            k -= 1
            buddy = offset ^ (1 << k)
            self.freelists[k].append(buddy)
            self.freelists[k].sort()
        return offset

    def allocate_block(self, block_id: int, min_size: int) -> tuple[int, int]:
        width = 5
        while (1 << width) < min_size:
            width += 1
        offset = self._alloc_raw(width)
        self.blocks[block_id] = (offset, width)
        return offset, width


def serialize_dsstore(entries: list[DSStoreEntry]) -> bytes:
    sorted_entries = sorted(entries, key=lambda e: e.sort_key())

    # Encode B-tree leaf node (P = 0, count = len(sorted_entries), followed by records)
    leaf_payload = bytearray(struct.pack(">II", 0, len(sorted_entries)))
    for entry in sorted_entries:
        leaf_payload.extend(entry.encode())

    page_size = 0x1000  # Standard 4096-byte DSDB B-tree leaf page
    if len(leaf_payload) > page_size:
        while page_size < len(leaf_payload):
            page_size <<= 1

    alloc = BuddyAllocator(initial_arena_width=14)

    # Block 1: DSDB superblock (20 bytes -> 32-byte block, width 5)
    dsdb_off, _ = alloc.allocate_block(1, 20)
    # Block 0: Bookkeeping info block (2048-byte block, width 11)
    info_off, info_w = alloc.allocate_block(0, 2048)
    # Block 2: B-tree root leaf node (page_size = 4096 bytes, width 12)
    root_off, root_w = alloc.allocate_block(2, page_size)

    arena_size = 1 << alloc.arena_width
    arena = bytearray(arena_size)

    # Populate Block 1: DSDB superblock (root_id=2, levels=0, records=N, nodes=1, page_size)
    dsdb_bytes = struct.pack(">5I", 2, 0, len(sorted_entries), 1, page_size)
    arena[dsdb_off : dsdb_off + len(dsdb_bytes)] = dsdb_bytes

    # Populate Block 2: B-tree root leaf node
    if len(leaf_payload) > (1 << root_w):
        raise RuntimeError("Leaf payload exceeds allocated root node block")
    arena[root_off : root_off + len(leaf_payload)] = leaf_payload

    # Populate Block 0: Bookkeeping info block
    max_block_id = max(alloc.blocks.keys())
    offset_count = max_block_id + 1
    table_slots = ((offset_count + 255) // 256) * 256

    info_buf = bytearray()
    info_buf.extend(struct.pack(">II", offset_count, 0))
    for bid in range(table_slots):
        if bid in alloc.blocks:
            boff, bw = alloc.blocks[bid]
            info_buf.extend(struct.pack(">I", boff | bw))
        else:
            info_buf.extend(b"\x00\x00\x00\x00")

    # Table of Contents: 1 entry mapping "DSDB" -> Block ID 1
    info_buf.extend(struct.pack(">I", 1))
    info_buf.extend(struct.pack(">B4sI", 4, b"DSDB", 1))

    # 32 free-list buckets (widths 0..31)
    for w in range(32):
        fl = sorted(alloc.freelists[w])
        info_buf.extend(struct.pack(">I", len(fl)))
        for f_off in fl:
            info_buf.extend(struct.pack(">I", f_off))

    info_size = 1 << info_w
    if len(info_buf) > info_size:
        raise RuntimeError(f"Bookkeeping payload ({len(info_buf)}) exceeds block size ({info_size})")
    arena[info_off : info_off + len(info_buf)] = info_buf

    # Populate 32-byte Bud1 header at allocator offset 0..32
    header_32 = struct.pack(">4sIII16s", b"Bud1", info_off, info_size, info_off, b"\x00" * 16)
    arena[0:32] = header_32

    # Prepend 4-byte file alignment prefix 0x00000001
    return struct.pack(">I", 1) + bytes(arena)


def build_dmg_dsstore_entries(
    volume_name: str = "BotCamp",
    app_name: str = "BotCamp.app",
    app_pos: tuple[int, int] = DEFAULT_APP_POS,
    applications_pos: tuple[int, int] = DEFAULT_APPLICATIONS_POS,
    window_pos: tuple[int, int] = (DEFAULT_WINDOW_X, DEFAULT_WINDOW_Y),
    canvas_size: tuple[int, int] = (DEFAULT_CANVAS_W, DEFAULT_CANVAS_H),
    icon_size: int = DEFAULT_ICON_SIZE,
    background_file: Path | None = None,
    volume_root: Path | None = None,
    bookmark_bytes: bytes | None = None,
) -> list[DSStoreEntry]:
    win_x, win_y = window_pos
    canvas_w, canvas_h = canvas_size
    win_h = canvas_h + DEFAULT_TITLEBAR_H

    alias_bytes = build_carbon_alias_v2(
        volume_name=volume_name,
        bg_rel_posix="/.background/background.tiff",
        background_file=background_file,
        volume_root=volume_root,
    )

    bwsp_dict: dict[str, Any] = {
        "ContainerShowSidebar": False,
        "PreviewPaneVisibility": False,
        "ShowPathbar": False,
        "ShowSidebar": False,
        "ShowStatusBar": False,
        "ShowTabView": False,
        "ShowToolbar": False,
        "SidebarWidth": 0,
        "WindowBounds": f"{{{{{win_x}, {win_y}}}, {{{canvas_w}, {win_h}}}}}",
    }
    bwsp_blob = plistlib.dumps(bwsp_dict, fmt=plistlib.FMT_BINARY)

    icvp_dict: dict[str, Any] = {
        "arrangeBy": "none",
        "backgroundColorBlue": round(14.0 / 255.0, 4),
        "backgroundColorGreen": round(11.0 / 255.0, 4),
        "backgroundColorRed": round(10.0 / 255.0, 4),
        "backgroundImageAlias": alias_bytes,
        "backgroundType": 2,
        "gridOffsetX": 0.0,
        "gridOffsetY": 0.0,
        "gridSpacing": 100.0,
        "iconSize": icon_size,
        "labelOnBottom": True,
        "showIconPreview": True,
        "showItemInfo": False,
        "textSize": 13.0,
        "viewOptionsVersion": 1,
    }
    icvp_blob = plistlib.dumps(icvp_dict, fmt=plistlib.FMT_BINARY)

    # fwi0: QuickDraw rect (top, left, bottom, right) + 'icnv' + flags
    fwi0_blob = struct.pack(
        ">4H4s2H",
        win_y,
        win_x,
        win_y + canvas_h,
        win_x + canvas_w,
        b"icnv",
        0,
        0,
    )

    def pack_iloc(xy: tuple[int, int]) -> bytes:
        return struct.pack(">II6s2s", xy[0], xy[1], b"\xff\xff\xff\xff\xff\xff", b"\x00\x00")

    entries: list[DSStoreEntry] = [
        DSStoreEntry(".", b"ICVO", b"bool", True),
        DSStoreEntry(".", b"bwsp", b"blob", bwsp_blob),
        DSStoreEntry(".", b"fwi0", b"blob", fwi0_blob),
        DSStoreEntry(".", b"fwsw", b"long", 0),
        DSStoreEntry(".", b"fwvh", b"shor", canvas_h),
        DSStoreEntry(".", b"icvp", b"blob", icvp_blob),
        DSStoreEntry(".", b"vSrn", b"long", 1),
        DSStoreEntry(app_name, b"Iloc", b"blob", pack_iloc(app_pos)),
        DSStoreEntry("Applications", b"Iloc", b"blob", pack_iloc(applications_pos)),
    ]

    if bookmark_bytes is not None:
        entries.append(DSStoreEntry(".", b"pBBk", b"blob", bookmark_bytes))

    return entries


def parse_and_verify_dsstore(
    path: Path,
    expected_app_name: str = "BotCamp.app",
    expected_app_pos: tuple[int, int] = DEFAULT_APP_POS,
    expected_apps_pos: tuple[int, int] = DEFAULT_APPLICATIONS_POS,
    expected_window_bounds: str = "{{180, 160}, {660, 448}}",
    expected_icon_size: int = DEFAULT_ICON_SIZE,
) -> dict[str, Any]:
    raw = path.read_bytes()
    if len(raw) < 36:
        raise ValueError(f".DS_Store too small ({len(raw)} bytes)")

    (prefix,) = struct.unpack_from(">I", raw, 0)
    if prefix != 1:
        raise ValueError(f"Invalid alignment prefix: expected 1, got {prefix}")

    arena = raw[4:]
    magic, info_off, info_size, info_off_copy = struct.unpack_from(">4sIII", arena, 0)
    if magic != b"Bud1":
        raise ValueError(f"Invalid Bud1 magic: {magic!r}")
    if info_off != info_off_copy:
        raise ValueError(f"Info offset mismatch: {info_off} != {info_off_copy}")
    if info_off + info_size > len(arena):
        raise ValueError("Info block extends past EOF")

    pos = info_off
    offset_count, _unknown = struct.unpack_from(">II", arena, pos)
    pos += 8

    table_slots = ((offset_count + 255) // 256) * 256
    block_addrs: dict[int, tuple[int, int]] = {}
    for idx in range(table_slots):
        (packed,) = struct.unpack_from(">I", arena, pos)
        pos += 4
        if idx < offset_count and packed != 0:
            b_width = packed & 0x1F
            b_off = packed & ~0x1F
            if b_width < 5:
                raise ValueError(f"Block {idx} width {b_width} < 5")
            if b_off % (1 << b_width) != 0:
                raise ValueError(f"Block {idx} offset {b_off} is not aligned to 2^{b_width}")
            if b_off + (1 << b_width) > len(arena):
                raise ValueError(f"Block {idx} [{b_off}..{b_off + (1 << b_width)}) exceeds arena")
            block_addrs[idx] = (b_off, b_width)

    # Parse ToC
    (toc_count,) = struct.unpack_from(">I", arena, pos)
    pos += 4
    toc: dict[str, int] = {}
    for _ in range(toc_count):
        nlen = arena[pos]
        pos += 1
        tname = arena[pos : pos + nlen].decode("ascii")
        pos += nlen
        (tblock,) = struct.unpack_from(">I", arena, pos)
        pos += 4
        toc[tname] = tblock

    if "DSDB" not in toc:
        raise ValueError("Missing 'DSDB' in Buddy Allocator Table of Contents")

    # Parse all 32 free-list buckets and verify zero overlap across header + allocated + free blocks
    freelist_blocks: list[tuple[int, int]] = []
    for w in range(32):
        (fcount,) = struct.unpack_from(">I", arena, pos)
        pos += 4
        for _ in range(fcount):
            (foff,) = struct.unpack_from(">I", arena, pos)
            pos += 4
            if w >= 5 and foff % (1 << w) != 0:
                raise ValueError(f"Freelist[{w}] offset {foff} is not aligned to 2^{w}")
            freelist_blocks.append((foff, w))

    # Verify Buddy Allocator interval non-overlap & complete partition
    intervals: list[tuple[int, int, str]] = [(0, 32, "Bud1_header")]
    for bid, (boff, bw) in block_addrs.items():
        intervals.append((boff, boff + (1 << bw), f"block_{bid}"))
    for foff, fw in freelist_blocks:
        intervals.append((foff, foff + (1 << fw), f"free_{fw}@{foff}"))

    intervals.sort(key=lambda item: item[0])
    cursor = 0
    for start, end, label in intervals:
        if start < cursor:
            raise ValueError(f"Overlapping buddy block {label} at {start} (cursor={cursor})")
        if start > cursor:
            raise ValueError(f"Unaccounted gap [{cursor}..{start}) before {label}")
        cursor = end
    if cursor != len(arena):
        raise ValueError(f"Buddy intervals end at {cursor}, expected arena length {len(arena)}")

    def read_block(bid: int) -> bytes:
        if bid not in block_addrs:
            raise ValueError(f"Referenced missing block ID {bid}")
        boff, bw = block_addrs[bid]
        return arena[boff : boff + (1 << bw)]

    dsdb_block = read_block(toc["DSDB"])
    root_id, levels, record_count, node_count, page_size = struct.unpack_from(">5I", dsdb_block, 0)
    if page_size < 512 or (page_size & (page_size - 1)) != 0:
        raise ValueError(f"Invalid DSDB page_size: {page_size}")

    visited_nodes = 0
    collected: list[DSStoreEntry] = []

    def traverse(node_id: int, depth: int) -> None:
        nonlocal visited_nodes
        visited_nodes += 1
        nbuf = read_block(node_id)
        rightmost_child, count = struct.unpack_from(">II", nbuf, 0)
        npos = 8
        if rightmost_child == 0:
            if depth != levels:
                raise ValueError(f"Leaf node depth {depth} != DSDB levels {levels}")
            for _ in range(count):
                entry, npos = decode_entry(nbuf, npos)
                collected.append(entry)
        else:
            for _ in range(count):
                (child_id,) = struct.unpack_from(">I", nbuf, npos)
                npos += 4
                traverse(child_id, depth + 1)
                entry, npos = decode_entry(nbuf, npos)
                collected.append(entry)
            traverse(rightmost_child, depth + 1)

    traverse(root_id, 0)

    if visited_nodes != node_count:
        raise ValueError(f"Visited {visited_nodes} B-tree nodes, DSDB declared {node_count}")
    if len(collected) != record_count:
        raise ValueError(f"Parsed {len(collected)} records, DSDB declared {record_count}")

    # Verify strict B-tree sort order
    for idx in range(1, len(collected)):
        prev_k = collected[idx - 1].sort_key()
        curr_k = collected[idx].sort_key()
        if prev_k >= curr_k:
            raise ValueError(
                f"B-tree sort order violation between {collected[idx - 1]} and {collected[idx]}"
            )

    by_key: dict[tuple[str, str], DSStoreEntry] = {
        (e.filename, e.code.decode("ascii")): e for e in collected
    }

    # Validate bwsp plist
    if (".", "bwsp") not in by_key:
        raise ValueError("Missing ('.', 'bwsp') record")
    bwsp = plistlib.loads(by_key[(".", "bwsp")].value)
    for chrome_key in ("ShowToolbar", "ShowSidebar", "ShowPathbar", "ShowStatusBar"):
        if bwsp.get(chrome_key) is not False:
            raise ValueError(f"bwsp[{chrome_key!r}] must be False, got {bwsp.get(chrome_key)!r}")
    if bwsp.get("WindowBounds") != expected_window_bounds:
        raise ValueError(
            f"bwsp['WindowBounds'] mismatch: expected {expected_window_bounds!r}, got {bwsp.get('WindowBounds')!r}"
        )

    # Validate icvp plist + embedded Carbon Alias v2
    if (".", "icvp") not in by_key:
        raise ValueError("Missing ('.', 'icvp') record")
    icvp = plistlib.loads(by_key[(".", "icvp")].value)
    if icvp.get("iconSize") != expected_icon_size:
        raise ValueError(f"icvp['iconSize'] expected {expected_icon_size}, got {icvp.get('iconSize')}")
    if icvp.get("arrangeBy") != "none":
        raise ValueError(f"icvp['arrangeBy'] expected 'none', got {icvp.get('arrangeBy')!r}")
    if icvp.get("backgroundType") != 2:
        raise ValueError(f"icvp['backgroundType'] expected 2, got {icvp.get('backgroundType')!r}")
    alias_raw = icvp.get("backgroundImageAlias")
    if not isinstance(alias_raw, (bytes, bytearray)):
        raise ValueError("icvp['backgroundImageAlias'] missing or not binary data")
    alias_info = parse_carbon_alias_v2(bytes(alias_raw))
    if alias_info["posix_path"] != "/.background/background.tiff":
        raise ValueError(f"Unexpected alias posix_path: {alias_info['posix_path']!r}")

    if (".", "pBBk") in by_key:
        pbbk_raw = by_key[(".", "pBBk")].value
        if not isinstance(pbbk_raw, (bytes, bytearray)) or bytes(pbbk_raw[:4]) != b"book":
            raise ValueError("Invalid pBBk bookmark header (expected 'book')")

    def read_iloc(item_name: str) -> tuple[int, int]:
        if (item_name, "Iloc") not in by_key:
            raise ValueError(f"Missing ({item_name!r}, 'Iloc') record")
        blob = by_key[(item_name, "Iloc")].value
        if len(blob) != 16:
            raise ValueError(f"Iloc blob for {item_name!r} must be 16 bytes, got {len(blob)}")
        x, y, pad_ff, pad_00 = struct.unpack(">II6s2s", blob)
        if pad_ff != b"\xff\xff\xff\xff\xff\xff" or pad_00 != b"\x00\x00":
            raise ValueError(f"Invalid Iloc trailer bytes for {item_name!r}")
        return (x, y)

    app_xy = read_iloc(expected_app_name)
    apps_xy = read_iloc("Applications")
    if app_xy != expected_app_pos:
        raise ValueError(f"{expected_app_name} Iloc expected {expected_app_pos}, got {app_xy}")
    if apps_xy != expected_apps_pos:
        raise ValueError(f"Applications Iloc expected {expected_apps_pos}, got {apps_xy}")

    return {
        "ok": True,
        "file_bytes": len(raw),
        "records": record_count,
        "nodes": node_count,
        "window_bounds": bwsp["WindowBounds"],
        "icon_size": icvp["iconSize"],
        "arrange_by": icvp["arrangeBy"],
        "background_type": icvp["backgroundType"],
        "alias": alias_info,
        "has_pbbk": (".", "pBBk") in by_key,
        "iloc": {
            expected_app_name: list(app_xy),
            "Applications": list(apps_xy),
        },
    }


def run_self_test() -> int:
    with tempfile.TemporaryDirectory(prefix="botcamp-dsstore-selftest-") as tmp:
        tmp_dir = Path(tmp)
        bg_dir = tmp_dir / ".background"
        bg_dir.mkdir(parents=True, exist_ok=True)
        bg_file = bg_dir / "background.tiff"
        bg_file.write_bytes(b"MM\x00*\x00\x00\x00\x08")

        ds1 = tmp_dir / "one.DS_Store"
        ds2 = tmp_dir / "two.DS_Store"

        entries1 = build_dmg_dsstore_entries(background_file=bg_file, volume_root=tmp_dir)
        entries2 = build_dmg_dsstore_entries(background_file=bg_file, volume_root=tmp_dir)

        bytes1 = serialize_dsstore(entries1)
        bytes2 = serialize_dsstore(entries2)
        if bytes1 != bytes2:
            raise AssertionError("DS_Store serialization is not byte-for-byte deterministic")

        ds1.write_bytes(bytes1)
        ds2.write_bytes(bytes2)

        report = parse_and_verify_dsstore(ds1)
        report["sha256"] = hashlib.sha256(bytes1).hexdigest()
        report["self_test"] = "passed"
        print(json.dumps(report, ensure_ascii=False))
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Deterministic macOS Finder .DS_Store writer & verifier for BotCamp DMG"
    )
    parser.add_argument("output", nargs="?", help="Output .DS_Store path to write")
    parser.add_argument("--verify", metavar="PATH", help="Parse and verify an existing .DS_Store file")
    parser.add_argument("--self-test", action="store_true", help="Run deterministic self-test suite")
    parser.add_argument("--volume-name", default="BotCamp", help="Mounted DMG volume name (default: BotCamp)")
    parser.add_argument("--app-name", default="BotCamp.app", help="App bundle name (default: BotCamp.app)")
    parser.add_argument("--volume-root", help="Mounted volume root directory for reading real HFS+/APFS CNIDs")
    parser.add_argument("--background-file", help="Actual .background/background.tiff path for CNID lookup")
    parser.add_argument("--bookmark-file", help="Optional binary macOS 'book' bookmark file for '.' pBBk record")
    args = parser.parse_args()

    if args.self_test:
        return run_self_test()

    if args.verify:
        report = parse_and_verify_dsstore(Path(args.verify), expected_app_name=args.app_name)
        print(json.dumps(report, ensure_ascii=False))
        return 0

    if not args.output:
        parser.error("Either <output>, --verify <PATH>, or --self-test is required")

    out_path = Path(args.output)
    out_path.parent.mkdir(parents=True, exist_ok=True)

    vol_root = Path(args.volume_root) if args.volume_root else None
    bg_file = Path(args.background_file) if args.background_file else None
    bm_bytes = Path(args.bookmark_file).read_bytes() if args.bookmark_file else None

    entries = build_dmg_dsstore_entries(
        volume_name=args.volume_name,
        app_name=args.app_name,
        background_file=bg_file,
        volume_root=vol_root,
        bookmark_bytes=bm_bytes,
    )
    raw = serialize_dsstore(entries)
    out_path.write_bytes(raw)

    report = parse_and_verify_dsstore(out_path, expected_app_name=args.app_name)
    print(json.dumps(report, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
