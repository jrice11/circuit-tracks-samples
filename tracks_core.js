// Circuit Tracks sample protocol, shared by index.html (WebMIDI on the phone) and by the PC test
// test/run.sh. It is a port of tools/tracks_samples.py, which was checked byte for byte against a USB
// capture of Novation Components uploading a sample. Nothing here touches the hardware: every function that
// talks to the Tracks takes a `port` object with
//   drain()              forget anything received so far
//   send(bytes)          send one sysex message (Uint8Array)
//   next(timeoutMs)      promise of the next received sysex message, or null after the timeout
"use strict";
(function (root) {
  const H = [0xF0, 0x00, 0x20, 0x29, 0x01, 0x64];   // sysex start, Novation, synth, Circuit Tracks
  const CHUNK = 8192;                               // raw bytes carried by one data message
  const RATE = 48000;

  const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      t[n] = c >>> 0;
    }
    return t;
  })();

  function crc32(data) {
    let c = 0xFFFFFFFF;
    for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }

  // `value` as `count` 4-bit nibbles, most significant first (plain arithmetic: values can pass 31 bits).
  function nib(value, count) {
    const out = [];
    for (let i = 0; i < count; i++) out.push(Math.floor(value / Math.pow(16, count - 1 - i)) % 16);
    return out;
  }

  function unnib(nibbles) {
    let v = 0;
    for (const n of nibbles) v = v * 16 + n;
    return v;
  }

  // 8-bit bytes -> 7-bit safe: a byte holding the top bits of the next 7 bytes (bit j = byte j), then those 7 bytes.
  function encode7(data) {
    const out = [];
    for (let i = 0; i < data.length; i += 7) {
      const n = Math.min(7, data.length - i);
      let msb = 0;
      for (let j = 0; j < n; j++) msb |= (data[i + j] >> 7) << j;
      out.push(msb);
      for (let j = 0; j < n; j++) out.push(data[i + j] & 0x7F);
    }
    return Uint8Array.from(out);
  }

  // Inverse of encode7; the last group may be short.
  function decode7(data) {
    const out = [];
    for (let i = 0; i < data.length; i += 8) {
      const msb = data[i];
      for (let j = 1; j < 8 && i + j < data.length; j++) out.push(data[i + j] | (((msb >> (j - 1)) & 1) << 7));
    }
    return Uint8Array.from(out);
  }

  function concat(...parts) {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  }

  const bytes = (a) => Uint8Array.from(a);
  // Item types seen in a USB capture of Novation Components copying a pack.
  const SAMPLE = 0x05, PROJECT = 0x03, PATCH = 0x04;
  const sel = (pack, slot, item = SAMPLE) => [item, pack, slot];
  const ZEROS8 = [0, 0, 0, 0, 0, 0, 0, 0];
  const same = (a, b) => !!a && !!b && a.length === b.length && a.every((v, i) => v === b[i]);
  const hex = (a) => Array.from(a, (b) => b.toString(16).padStart(2, "0").toUpperCase()).join(" ");

  // The messages of one upload in order (start, data chunks, end, name) and the acknowledgement expected after each.
  function buildUpload(pack, slot, wav, name, item = SAMPLE) {
    const s = sel(pack, slot, item);
    const nameBytes = name === null ? null : Array.from(name, (ch) => ch.charCodeAt(0) & 0x7F);
    const msgs = [bytes([...H, 0x03, 0x01, ...ZEROS8, ...s, 0x01, ...nib(wav.length, 8), 0xF7])];
    const acks = [bytes([...H, 0x03, 0x04, ...ZEROS8, ...s, 0xF7])];
    let n = 0;
    for (let off = 0; off < wav.length; off += CHUNK) {
      n++;
      msgs.push(concat(bytes([...H, 0x03, 0x02, ...nib(n, 8), ...s]), encode7(wav.subarray(off, off + CHUNK)), bytes([0xF7])));
      acks.push(bytes([...H, 0x03, 0x04, ...nib(n, 8), ...s, 0xF7]));
    }
    msgs.push(bytes([...H, 0x03, 0x03, ...nib(n + 1, 8), ...s, ...nib(crc32(wav), 8), 0xF7]));
    acks.push(bytes([...H, 0x03, 0x04, ...nib(n + 1, 8), ...s, 0xF7]));
    if (nameBytes !== null) {
      msgs.push(bytes([...H, 0x03, 0x07, ...s, ...nameBytes, 0xF7]));
      acks.push(bytes([...H, 0x03, 0x04, ...ZEROS8, ...s, 0xF7]));
    }
    return { msgs, acks };
  }

  // Replies to a sample request -> WAV bytes, or null if the slot sent no sample. Throws on a bad transfer.
  function parseDownload(replies, pack, slot, item = SAMPLE) {
    const chunks = new Map();
    const want = bytes(sel(pack, slot, item));
    let size = null, crc = null, count = null;
    for (const m of replies) {
      if (m.length < 20 || !same(m.subarray(0, 6), bytes(H)) || !same(m.subarray(16, 19), want) || m[6] !== 0x03) continue;
      if (m[7] === 0x01) size = unnib(m.subarray(20, 28));          // m[19] is a flag byte (1)
      else if (m[7] === 0x02) chunks.set(unnib(m.subarray(8, 16)), decode7(m.subarray(19, m.length - 1)));
      else if (m[7] === 0x03) { count = unnib(m.subarray(8, 16)); crc = unnib(m.subarray(19, 27)); }
    }
    if (!chunks.size) return null;
    const got = Array.from(chunks.keys()).sort((a, b) => a - b);
    if (count === null || got.length !== count - 1 || got.some((v, i) => v !== i + 1)) {
      throw new Error("incomplete transfer: got chunks " + got.join(",") + ", end says " + count);
    }
    const data = concat(...got.map((i) => chunks.get(i)));
    if (size !== null && data.length !== size) throw new Error("size mismatch: " + data.length + " received, start says " + size);
    if (crc !== null && crc32(data) !== crc) throw new Error("crc mismatch");
    return data;
  }

  // Koala pad name -> slot 0-63: bank letter A-D plus pad 1-16, so A01 -> 0 and D16 -> 63. null if it is not one.
  function koalaSlot(name) {
    const m = /^([A-Da-d])0*(\d{1,2})(?!\d)/.exec(name);
    if (!m || +m[2] < 1 || +m[2] > 16) return null;
    return (m[1].toUpperCase().charCodeAt(0) - 65) * 16 + +m[2] - 1;
  }

  // The name Components gives a sample: wire slot number, underscore, file name, at most 22 characters.
  // The number decides which slot the sample lands in, so a leading "NN_" in the file name is replaced.
  function defaultName(slot, fileName) {
    const base = fileName.split(/[\\/]/).pop().replace(/[^A-Za-z0-9_.\- ]/g, "_").replace(/^\d+_/, "");
    let name = String(slot).padStart(2, "0") + "_" + base;
    if (name.length > 22) {
      const dot = name.lastIndexOf(".");
      const ext = dot > 0 ? name.slice(dot) : "";
      const stem = dot > 0 ? name.slice(0, dot) : name;
      name = stem.slice(0, 22 - ext.length) + ext;
    }
    return name;
  }


  // File name order that treats numbers as numbers: "kick 2" comes before "kick 10".
  const byName = (a, b) => a.name.localeCompare(b.name, "en", { numeric: true, sensitivity: "base" });

  // [{slot, file}] for any file names: the first free slots (0-63) in name order. `used` lists the slots in use.
  function planFree(files, used) {
    const taken = new Set(used);
    const free = [];
    for (let s = 0; s < 64; s++) if (!taken.has(s)) free.push(s);
    if (files.length > free.length) throw new Error("only " + free.length + " free slots in this pack, and you chose " + files.length + " files");
    return files.slice().sort(byName).map((f, i) => ({ slot: free[i], file: f }));
  }

  // [{slot, file}] sorted by slot: from the Koala names, or consecutive slots from `start` (0-based) in name order.
  function planBulk(files, start) {
    const sorted = files.slice().sort(byName);
    let plan;
    if (start === null || start === undefined) {
      plan = sorted.map((f) => ({ slot: koalaSlot(f.name), file: f }));
      const bad = plan.filter((p) => p.slot === null).map((p) => p.file.name);
      if (bad.length) throw new Error("not Koala pad names (A01 .. D16): " + bad.join(", ") + ". Rename them, or use \"fill from slot\".");
    } else {
      plan = sorted.map((f, i) => ({ slot: start + i, file: f }));
    }
    const slots = plan.map((p) => p.slot);
    const dup = slots.filter((s, i) => slots.indexOf(s) !== i);
    if (dup.length) throw new Error("two files map to the same slot: " + Array.from(new Set(dup)).map((s) => s + 1).join(", "));
    if (slots.length && (Math.min(...slots) < 0 || Math.max(...slots) > 63)) throw new Error("that would go past slot 64");
    return plan.sort((a, b) => a.slot - b.slot);
  }

  // Any audio file's bytes -> a 16-bit mono 48 kHz WAV with a plain 44-byte header (needs a browser's Web Audio).
  async function toTracksWav(arrayBuffer) {
    const buf = await new OfflineAudioContext(1, 1, RATE).decodeAudioData(arrayBuffer);   // resampled to 48 kHz
    const n = buf.length, chans = [];
    for (let c = 0; c < buf.numberOfChannels; c++) chans.push(buf.getChannelData(c));
    const out = new Uint8Array(44 + n * 2), dv = new DataView(out.buffer);
    const tag = (o, s) => { for (let i = 0; i < 4; i++) out[o + i] = s.charCodeAt(i); };
    tag(0, "RIFF"); dv.setUint32(4, 36 + n * 2, true); tag(8, "WAVE"); tag(12, "fmt ");
    dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
    dv.setUint32(24, RATE, true); dv.setUint32(28, RATE * 2, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
    tag(36, "data"); dv.setUint32(40, n * 2, true);
    for (let i = 0; i < n; i++) {
      let s = 0;
      for (const ch of chans) s += ch[i];
      s = Math.max(-1, Math.min(1, s / chans.length));
      dv.setInt16(44 + i * 2, Math.round(s < 0 ? s * 32768 : s * 32767), true);
    }
    return out;
  }

  // ---- talking to the Tracks through a `port` (see the top of this file) ----

  // Send `msg`, return every reply, ending `quiet` ms after the last one.
  async function ask(port, msg, first = 2000, quiet = 500) {
    port.drain();
    port.send(msg);
    const out = [];
    let m = await port.next(first);
    while (m) { out.push(m); m = await port.next(quiet); }
    return out;
  }

  // Exchange Mode for the length of `fn`; it is always left again, even if `fn` throws.
  async function withExchange(port, fn) {
    await ask(port, bytes([...H, 0x03, 0x40, 0xF7]));
    try {
      return await fn();
    } finally {
      await ask(port, bytes([...H, 0x03, 0x41, 0xF7]), 3000, 500);
    }
  }

  // The read-only queries Novation Components sends before a write; without them the Tracks acknowledged an
  // upload but did not keep the sample.
  async function openPack(port, pack) {
    for (const q of [[0x0B, 0x01], [0x09, 0x01, 0x00], [0x09, 0x01, 0x01], [0x0B, 0x02], [0x0B, 0x05, pack]]) {
      await ask(port, bytes([...H, 0x03, ...q, 0xF7]), 1000, 300);
    }
  }

  const text = (a) => String.fromCharCode(...a);

  // {pack id: pack name}
  async function packNames(port) {
    const packs = {};
    for (const m of await ask(port, bytes([...H, 0x03, 0x0B, 0x02, 0xF7]))) {
      if (m.length > 10 && same(m.subarray(4, 9), bytes([0x01, 0x64, 0x03, 0x0C, 0x02]))) packs[m[9]] = text(m.subarray(10, m.length - 1));
    }
    return packs;
  }

  // {wire slot: sample name} for a pack, from the Tracks' own listing.
  async function slotNames(port, pack) {
    const names = {};
    for (const m of await ask(port, bytes([...H, 0x03, 0x0B, 0x05, pack, 0xF7]))) {
      if (m.length > 11 && m[6] === 0x03 && m[7] === 0x0C && m[8] === 0x05 && m[9] === pack) names[m[10]] = text(m.subarray(11, m.length - 1));
    }
    return names;
  }

  // The sample in a slot as WAV bytes (size and CRC checked), or null if the slot is empty.
  async function fetchSample(port, pack, slot, item = SAMPLE) {
    port.drain();
    port.send(bytes([...H, 0x03, 0x01, ...ZEROS8, ...sel(pack, slot, item), 0x02, 0xF7]));
    const first = await port.next(3000);
    if (!first) throw new Error("no reply from the Tracks");
    if (first[6] === 0x03 && first[7] === 0x06) return null;
    const msgs = [first];
    while (!(msgs[msgs.length - 1][6] === 0x03 && msgs[msgs.length - 1][7] === 0x03)) {
      const m = await port.next(3000);
      if (!m) throw new Error("the transfer stalled");
      msgs.push(m);
    }
    return parseDownload(msgs, pack, slot, item);
  }

  // Send each message and wait for the Tracks' matching acknowledgement before the next one.
  async function sendUpload(port, msgs, acks, progress) {
    for (let i = 0; i < msgs.length; i++) {
      port.send(msgs[i]);
      const got = await port.next(10000);          // the end message takes about half a second
      if (!same(got, acks[i])) {
        throw new Error("message " + (i + 1) + " of " + msgs.length + " was not acknowledged (got " + (got ? hex(got) : "nothing") + ")");
      }
      if (progress) progress(i + 1, msgs.length);
    }
  }

  // Erase one slot: 03 08 <05 pack slot>, found by trying candidates on a test sample.
  async function deleteSlot(port, pack, slot, item = SAMPLE) {
    const ack = bytes([...H, 0x03, 0x04, ...ZEROS8, ...sel(pack, slot, item), 0xF7]);
    const reply = await ask(port, bytes([...H, 0x03, 0x08, ...sel(pack, slot, item), 0xF7]), 2000, 300);
    if (!reply.some((r) => same(r, ack))) throw new Error("delete of slot " + (slot + 1) + " was not acknowledged");
    if ((await fetchSample(port, pack, slot, item)) !== null) throw new Error("slot " + (slot + 1) + " still holds an item after the delete");
  }

  // ---- whole packs ----
  // From a USB capture of Novation Components making a blank pack and sending it over a pack ("Overwrite Pack"), plus
  // tests on a throwaway pack. A pack is its name (03 07 02 <pack> <ascii>) and a 2-byte item of type 7, slot 0.
  // 03 0D <type> <pack> <slot> asks for the CRC-32 of one item (an empty slot answers 03 05 ... 07); it does not erase.
  // The Tracks has no remove-from-the-list message that was seen, so "clearing" a pack deletes every item in it and
  // leaves an empty pack in the list.
  const PACK_META = 0x07, PACK_NAME = 0x02, MAX_PACK_NAME = 30;
  const SLOT_COUNTS = [[PROJECT, 64], [PATCH, 16], [SAMPLE, 64]];

  // The name stored for a pack: its id minus one (not below 0), two digits, underscore, name (pack 29 -> 28_name).
  function packLabel(pack, name) {
    const clean = String(name).replace(/[^A-Za-z0-9_.() -]/g, "_").trim() || "New Pack";
    return (String(Math.max(pack - 1, 0)).padStart(2, "0") + "_" + clean).slice(0, MAX_PACK_NAME);
  }

  // [projects, patches, samples] the Tracks says a pack holds, from the 03 0B 03|04|05 queries.
  async function packCounts(port, pack) {
    const out = {};
    for (const k of [3, 4, 5]) {
      for (const m of await ask(port, bytes([...H, 0x03, 0x0B, k, pack, 0xF7]), 1000, 250)) {
        if (m.length > 11 && m[6] === 0x03 && m[7] === 0x0B && m[8] === k && m[9] === pack) out[k] = m[10];
      }
    }
    if (out[3] === undefined || out[4] === undefined || out[5] === undefined) throw new Error("the Tracks did not report the contents of pack " + pack);
    return [out[3], out[4], out[5]];
  }

  // The CRC-32 of the item in a slot, or null if the slot is empty.
  async function itemCrc(port, pack, slot, item) {
    port.drain();
    port.send(bytes([...H, 0x03, 0x0D, ...sel(pack, slot, item), 0xF7]));
    const r = await port.next(3000);
    if (r === null) throw new Error("no answer about slot " + (slot + 1) + " of type " + item);
    if (r[6] === 0x03 && r[7] === 0x05) return null;
    if (r[6] === 0x03 && r[7] === 0x0D && same(r.subarray(8, 11), bytes(sel(pack, slot, item))) && r.length >= 20) return unnib(r.subarray(11, 19));
    throw new Error("unexpected answer about slot " + (slot + 1) + " of type " + item + ": " + hex(r));
  }

  // Delete one item if the slot holds one, and check it is gone. Returns true if something was deleted.
  async function eraseSlot(port, pack, slot, item) {
    if ((await itemCrc(port, pack, slot, item)) === null) return false;
    await deleteSlot(port, pack, slot, item);
    if ((await itemCrc(port, pack, slot, item)) !== null) throw new Error("slot " + (slot + 1) + " of type " + item + " is still occupied after the delete");
    return true;
  }

  async function writePackMeta(port, pack) {
    await itemCrc(port, pack, 0, PACK_META);          // Components asks first, as it does for every item
    const { msgs, acks } = buildUpload(pack, 0, bytes([0, 0]), null, PACK_META);
    await sendUpload(port, msgs, acks);
  }

  async function setPackName(port, pack, label) {
    const ack = bytes([...H, 0x03, 0x04, ...ZEROS8, PACK_NAME, pack, 0x00, 0xF7]);
    const reply = await ask(port, bytes([...H, 0x03, 0x07, PACK_NAME, pack, ...Array.from(label, (c) => c.charCodeAt(0) & 0x7F), 0xF7]), 2000, 400);
    if (!reply.some((r) => same(r, ack))) throw new Error("the Tracks did not accept the name for pack " + pack);
  }

  // Make a new empty pack in an unused id. Needs Exchange Mode. Refuses an id that is already a pack.
  async function createPack(port, pack, name) {
    if ((await packNames(port))[pack] !== undefined) throw new Error("pack " + pack + " already exists");
    const label = packLabel(pack, name);
    await ask(port, bytes([...H, 0x03, 0x0B, 0x03, pack, 0xF7]), 1000, 250);
    await writePackMeta(port, pack);
    await setPackName(port, pack, label);
    if ((await packNames(port))[pack] !== label) throw new Error("pack " + pack + " was written but is not in the pack list as " + label);
    return label;
  }

  // Change only the name. Needs Exchange Mode.
  async function renamePack(port, pack, name) {
    if ((await packNames(port))[pack] === undefined) throw new Error("pack " + pack + " does not exist");
    const label = packLabel(pack, name);
    await setPackName(port, pack, label);
    if ((await packNames(port))[pack] !== label) throw new Error("the name of pack " + pack + " did not change");
    return label;
  }

  // Overwrite a pack with an empty one: delete every project, patch and sample, then the pack item and the name.
  // progress(done, total) is optional. Returns {label, removed}.
  async function clearPack(port, pack, name, progress) {
    if ((await packNames(port))[pack] === undefined) throw new Error("pack " + pack + " does not exist");
    const label = packLabel(pack, name);
    for (const k of [3, 5, 4]) await ask(port, bytes([...H, 0x03, 0x0B, k, pack, 0xF7]), 1000, 250);
    const total = SLOT_COUNTS.reduce((n, [, c]) => n + c, 0);
    let removed = 0, done = 0;
    for (const [item, count] of SLOT_COUNTS) {
      for (let slot = 0; slot < count; slot++) {
        if (await eraseSlot(port, pack, slot, item)) removed++;
        if (progress) progress(++done, total);
      }
    }
    await writePackMeta(port, pack);
    await setPackName(port, pack, label);
    const left = await packCounts(port, pack);
    if (left.some((n) => n !== 0)) throw new Error("pack " + pack + " still holds " + left.join("/") + " projects/patches/samples after the clear");
    return { label, removed };
  }

  // ---- projects (item type 3) and synth patches (item type 4) ----
  // Every one of the 128 projects read from the author's Tracks was exactly this size and began with the text USER.
  const PROJECT_SIZE = 160780;

  // The name stored inside a project (16 bytes in, after USER and a header) or a patch (at the start). Only a guide.
  function itemName(data) {
    const raw = text(data.subarray(...(data.length > 3 && text(data.subarray(0, 4)) === "USER" ? [16, 32] : [0, 16])));
    return raw.replace(/[^\x20-\x7E]/g, "?").replace(/\s+$/, "");
  }

  // The name Components sends with a project: wire slot number, underscore, the project's own name, .ncs.
  function projectName(slot, data) {
    return String(slot).padStart(2, "0") + "_" + itemName(data).replace(/[^A-Za-z0-9_.\- ]/g, "_") + ".ncs";
  }

  function checkProject(data) {
    if (!(data instanceof Uint8Array) || data.length !== PROJECT_SIZE || text(data.subarray(0, 4)) !== "USER") {
      throw new Error("this is not a project saved from a Tracks (expected " + PROJECT_SIZE + " bytes starting with USER, got " +
        (data && data.length) + " bytes)");
    }
  }

  // Write one project the way Components does (a 03 0D prepare message, then start, chunks, end, name) and read it
  // back. Needs Exchange Mode. Refuses a used slot unless `overwrite`. progress(i, n) is optional.
  async function uploadProject(port, pack, slot, data, opts) {
    const o = Object.assign({ overwrite: false, progress: null }, opts);
    checkProject(data);
    await openPack(port, pack);
    const old = await fetchSample(port, pack, slot, PROJECT);
    if (old !== null && !o.overwrite) throw new Error("project slot " + (slot + 1) + " already holds a project; nothing written");
    await ask(port, bytes([...H, 0x03, 0x0D, ...sel(pack, slot, PROJECT), 0xF7]), 1000, 300);
    const { msgs, acks } = buildUpload(pack, slot, data, projectName(slot, data), PROJECT);
    await sendUpload(port, msgs, acks, o.progress);
    const back = await fetchSample(port, pack, slot, PROJECT);
    if (!back || !same(back, data)) throw new Error("project slot " + (slot + 1) + " was acknowledged but reads back different");
  }

  // The projects of a pack as [{slot, data, name}], read one by one. onItem(slot, name) is optional.
  async function readProjects(port, pack, onItem) {
    const out = [];
    for (let s = 0; s < 64; s++) {
      const data = await fetchSample(port, pack, s, PROJECT);
      if (data === null) continue;
      out.push({ slot: s, data, name: itemName(data) });
      if (onItem) onItem(s, itemName(data));
    }
    return out;
  }

  // Upload jobs [{slot, wav, name}] to a pack, one at a time, each read back and compared. Stops at the first
  // failure (the ones before it stay written and verified). Refuses used slots unless `overwrite`.
  async function bulkUpload(port, pack, jobs, opts) {
    const o = Object.assign({ overwrite: false, onStep: () => {}, onProgress: null }, opts);
    return withExchange(port, async () => {
      await openPack(port, pack);
      const used = [];
      for (const j of jobs) if ((await fetchSample(port, pack, j.slot)) !== null) used.push(j.slot + 1);
      if (used.length && !o.overwrite) throw new Error("slots already in use: " + used.join(", ") + ". Nothing written.");
      for (const j of jobs) {
        const { msgs, acks } = buildUpload(pack, j.slot, j.wav, j.name);
        o.onStep(j, "sending");
        await sendUpload(port, msgs, acks, o.onProgress ? (i, n) => o.onProgress(j, i, n) : null);
        const back = await fetchSample(port, pack, j.slot);
        if (!back || !same(back, j.wav)) throw new Error("slot " + (j.slot + 1) + " was acknowledged but reads back different (" + (back ? back.length + " bytes" : "empty") + ")");
        o.onStep(j, "verified");
      }
      return jobs.length;
    });
  }

  root.TracksCore = {
    H, CHUNK, RATE, crc32, nib, unnib, encode7, decode7, concat, bytes, sel, same, hex,
    buildUpload, parseDownload, koalaSlot, defaultName, planFree, planBulk, toTracksWav,
    ask, withExchange, openPack, packNames, slotNames, fetchSample, sendUpload, deleteSlot, bulkUpload,
    SAMPLE, PROJECT, PATCH, PROJECT_SIZE, itemName, projectName, checkProject, uploadProject, readProjects,
    PACK_META, PACK_NAME, MAX_PACK_NAME, SLOT_COUNTS, packLabel, packCounts, itemCrc, eraseSlot, writePackMeta, setPackName,
    createPack, renamePack, clearPack,
  };
})(typeof window !== "undefined" ? window : globalThis);

