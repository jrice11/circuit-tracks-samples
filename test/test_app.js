"use strict";
// Run by test/run.sh in headless Chrome. The real page body (index.html) is loaded, WebMIDI is
// replaced by a simulated Tracks that delivers its replies in pieces, and the buttons are pressed. It checks what
// test/test_core.html cannot: the buttons, the plan, the audio conversion in a real browser, the messages.
const out = document.getElementById("out");
let fails = 0, checks = 0;
function check(name, ok, detail) {
  checks++;
  if (!ok) fails++;
  out.textContent += (ok ? "ok   " : "FAIL ") + name + (ok ? "" : "  " + (detail || "")) + "\n";
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, what, ms = 600000) {
  const end = Date.now() + ms;
  while (!fn()) { if (Date.now() > end) throw new Error("timed out waiting for " + what); await sleep(20); }
}
const $ = (id) => document.getElementById(id);
const idle = () => until(() => !$("connect").disabled, "the page to finish");
const text = (id) => $(id).textContent;
const count = (haystack, needle) => haystack.split(needle).length - 1;
const row = (r) => Array.from(r.cells, (c) => c.textContent).join("|");
const planRows = () => Array.from(document.querySelectorAll("#planTable tr")).slice(1).map(row);

// A 24-bit stereo WAV like a Koala export: 44.1 kHz, a sine at half level on the left and quarter level on the right.
function koalaWav(seconds, freq) {
  const n = Math.round(44100 * seconds), b = new Uint8Array(44 + n * 6), dv = new DataView(b.buffer);
  const tag = (o, s) => { for (let i = 0; i < s.length; i++) b[o + i] = s.charCodeAt(i); };
  tag(0, "RIFF"); dv.setUint32(4, 36 + n * 6, true); tag(8, "WAVEfmt "); dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true); dv.setUint16(22, 2, true); dv.setUint32(24, 44100, true); dv.setUint32(28, 44100 * 6, true);
  dv.setUint16(32, 6, true); dv.setUint16(34, 24, true); tag(36, "data"); dv.setUint32(40, n * 6, true);
  for (let i = 0; i < n; i++) {
    const v = Math.sin(2 * Math.PI * freq * i / 44100);
    [0.5, 0.25].forEach((level, c) => {
      const s = Math.round(v * level * 8388607), o = 44 + i * 6 + c * 3;
      b[o] = s & 0xFF; b[o + 1] = (s >> 8) & 0xFF; b[o + 2] = (s >> 16) & 0xFF;
    });
  }
  return b;
}
const fileOf = (name, bytes) => new File([bytes], name, { type: "audio/wav" });
function setFiles(files) {
  const dt = new DataTransfer();
  for (const f of files) dt.items.add(f);
  $("files").files = dt.files;
}

// WebMIDI replaced by the simulated Tracks. Its replies arrive in pieces of 3000 bytes, as a USB driver may deliver them.
function installFakeMidi(fake, asked) {
  const inPort = { name: "Circuit Tracks MIDI", type: "input", state: "connected", async open() {}, onmidimessage: null };
  const outPort = {
    name: "Circuit Tracks MIDI", type: "output", state: "connected", async open() {},
    send(bytes) {
      fake.send(bytes);
      setTimeout(() => {
        while (fake.queue.length) {
          const m = fake.queue.shift();
          for (let o = 0; o < m.length; o += 3000) inPort.onmidimessage({ data: m.subarray(o, o + 3000) });
        }
      }, 0);
    },
  };
  navigator.requestMIDIAccess = async (opts) => {
    check("page asks for sysex access", !!opts && opts.sysex === true);
    return { inputs: new Map([["i", inPort]]), outputs: new Map([["o", outPort]]), onstatechange: null };
  };
  window.confirm = (q) => { asked.push(q); return true; };
  window.prompt = (q, d) => { asked.push(q); return window.__promptAnswer === undefined ? d : window.__promptAnswer; };
}

const banner = () => text("banner");
const rowButtons = (id) => Array.from(document.querySelectorAll("#" + id + " button[data-slot]"));
const tableRows = (id) => Array.from(document.querySelectorAll("#" + id + " tr:not(.free)")).slice(1).map((r) => Array.from(r.cells).filter((c) => !c.querySelector("button")).map((c) => c.textContent).join("|"));
const pick = (id, bytes, name) => { const dt = new DataTransfer(); dt.items.add(new File([bytes], name)); $(id).files = dt.files; };
const choose = (id) => $(id).dispatchEvent(new Event("change"));
const mode = (v) => { document.querySelector("input[name=mode][value=" + v + "]").checked = true; choose("start"); };

// A synthetic project: the USER header, a 16-character name at byte 16, and filler.
const mkProject = (name, fill) => {
  const d = new Uint8Array(160780);
  d.set([0x55, 0x53, 0x45, 0x52], 0);
  d.set(Array.from(name.padEnd(16, " "), (c) => c.charCodeAt(0)), 16);
  for (let i = 40; i < d.length; i++) d[i] = (i * fill + (i >> 5)) & 0xFF;
  return d;
};
const sameBytes = (a, b) => !!a && !!b && a.length === b.length && a.every((v, i) => v === b[i]);

async function loadApp() {
  const page = await (await fetch("../index.html")).text();
  $("app").innerHTML = page.replace(/<script[\s\S]*?<\/script>/g, "").replace(/<meta[^>]*>|<title>[\s\S]*?<\/title>/g, "");
  await new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = "../tracks_app.js"; s.onload = resolve; s.onerror = () => reject(new Error("tracks_app.js did not load"));
    document.body.appendChild(s);
  });
}


async function main() {
  const fake = new FakeTracks(), asked = [];
  installFakeMidi(fake, asked);
  const SAMPLE = (n, f) => { const d = new Uint8Array(44 + n); d.set([82, 73, 70, 70]); return d; };
  fake.slots.set("8:0", SAMPLE(100)); fake.names.set("8:0", "00_existing.wav");
  fake.slots.set("8:1", SAMPLE(100)); fake.names.set("8:1", "01_second.wav");
  const PA = mkProject("Session 1", 7), PB = mkProject("Verse Idea", 11);
  fake.slots.set("3:8:0", PA); fake.slots.set("3:8:3", PB);
  await loadApp();

  // ---- before connecting ----
  check("starts with Connect on and everything else off", !$("connect").disabled && $("upload").disabled && $("projSave").disabled);
  check("the screen says to press Connect", /Press Connect/.test(banner()) && /Press Connect first/.test(text("uploadHint")), banner());
  check("the pack list is the first view; no tabs or pack bar yet", !$("packsView").hidden && $("samplesView").hidden && $("projectsView").hidden && $("tabs").hidden && $("packBar").hidden);

  // ---- connect shows the packs; opening one shows its samples ----
  fake.slots.set("24:3", SAMPLE(100)); fake.names.set("24:3", "03_other pack.wav");
  $("connect").click();
  await until(() => tableRows("packs").length === 2, "the pack list"); await idle();
  check("connect shows the firmware", text("status") === "connected: firmware 4486", text("status"));
  check("the packs are listed with id and name", tableRows("packs").join(" ; ") === "8|07_New Order ; 24|23_New Order", tableRows("packs").join(" ; "));
  check("every pack row has an Open button", rowButtons("packs").length === 2);
  check("still on the pack list: no samples or tabs shown", $("samplesView").hidden && $("tabs").hidden && tableRows("samples").length === 0);
  check("the banner tells you what to do next", /Tap Open/.test(banner()), banner());
  rowButtons("packs").find((x) => x.dataset.slot === "8").click();
  await until(() => tableRows("samples").length === 2, "the sample list"); await idle();
  check("opening a pack shows its title, the back button and the tabs", $("packTitle").textContent === "Pack 8: 07_New Order" && !$("packBar").hidden && !$("tabs").hidden && $("packsView").hidden && !$("samplesView").hidden, $("packTitle").textContent);
  check("the samples are listed with the numbers the Tracks shows", tableRows("samples").join(" ; ") === "1|00_existing.wav ; 2|01_second.wav", tableRows("samples").join(" ; "));
  check("every sample row has its own Delete button", rowButtons("samples").length === 2);
  check("Exchange Mode was left again", fake.inExchange === false);
  const allRows = Array.from(document.querySelectorAll("#samples tr")).slice(1);
  const freeRows = allRows.filter((r) => r.classList.contains("free"));
  check("all 64 slots are listed: 2 used and 62 free", allRows.length === 64 && freeRows.length === 62, allRows.length + " rows, " + freeRows.length + " free");
  check("a free slot says (free), has the number the Tracks shows and no Delete button", freeRows[0].cells[0].textContent === "3" && freeRows[0].cells[1].textContent === "(free)" && !freeRows[0].querySelector("button") && freeRows[freeRows.length - 1].cells[0].textContent === "64");
  check("the summary counts used and free slots", /2 of 64 slots used, 62 free/.test(text("samplesSummary")), text("samplesSummary"));
  $("showFree").checked = false; choose("showFree");
  check("Show the empty slots off: only the used slots are listed", document.querySelectorAll("#samples tr").length === 3 && /2 of 64/.test(text("samplesSummary")));
  $("showFree").checked = true; choose("showFree");
  check("and on again: all 64 are back", document.querySelectorAll("#samples tr").length === 65);
  check("upload stays off until files are chosen", $("upload").disabled && /Choose some audio files/.test(text("uploadHint")), text("uploadHint"));

  // ---- choosing files plans straight away, without a separate step ----
  check("the default is first free slots", document.querySelector("input[name=mode]:checked").value === "free");
  pick("files", new Uint8Array(0), "none"); $("files").value = "";
  const wavs = [koalaWav(1.0, 220), koalaWav(0.5, 330)];
  const dt = new DataTransfer(); dt.items.add(new File([wavs[1]], "snare 10.wav")); dt.items.add(new File([wavs[0]], "kick.wav")); $("files").files = dt.files;
  choose("files");
  await until(() => tableRows("planTable").length === 2, "the plan"); await idle();
  check("the plan is in the first free slots, in name order, with lengths", tableRows("planTable").join(" ; ") === "3|02_kick.wav|1.0 s|free ; 4|03_snare 10.wav|0.5 s|free", tableRows("planTable").join(" ; "));
  check("the button label shows how many files were chosen", /2 files chosen/.test(text("filesLabel")), text("filesLabel"));
  check("planning sent nothing to the Tracks", !fake.log.some((l) => / 03 0[237] /.test(l)) && fake.slots.size === 5);
  check("upload is on and says how many", !$("upload").disabled && /Ready: 2 samples/.test(text("uploadHint")), text("uploadHint"));
  check("the screen says nothing was sent yet", /Nothing sent yet/.test(banner()), banner());

  $("upload").click();
  await until(() => /All 2 uploaded/.test(banner()), "the upload"); await idle();
  const a = fake.slots.get("8:2"), b = fake.slots.get("8:3");
  check("both samples stored in the planned slots", !!a && !!b);
  const dv = new DataView(a.buffer, a.byteOffset, a.length);
  check("a stored sample is 16-bit mono 48 kHz with a plain 44-byte header", dv.getUint16(22, true) === 1 && dv.getUint32(24, true) === 48000 && dv.getUint16(34, true) === 16 && a.length === 44 + 96000, a.length);
  let peak = 0;
  for (let i = 0; i < 48000; i++) peak = Math.max(peak, Math.abs(dv.getInt16(44 + i * 2, true)));
  check("level is the stereo mix (0.5 and 0.25 average to 0.375)", Math.abs(peak / 32767 - 0.375) < 0.01, peak / 32767);
  check("names stored", fake.names.get("8:2") === "02_kick.wav" && fake.names.get("8:3") === "03_snare 10.wav");
  check("no question was asked for a plain upload", asked.length === 0);
  check("after an upload the list refreshes and the plan clears", tableRows("samples").length === 4 && tableRows("planTable").length === 0 && $("upload").disabled);
  check("the file chooser is reset", $("files").files.length === 0 && /Choose audio files/.test(text("filesLabel")));
  check("progress bar finished", $("bar").value === 1);
  check("Exchange Mode left after the upload", fake.inExchange === false);

  // ---- Koala names and a used slot ----
  mode("koala");
  pick("files", koalaWav(0.2, 300), "C01.wav"); choose("files");
  await until(() => tableRows("planTable").length === 1, "the koala plan"); await idle();
  check("Koala names pick the slot", tableRows("planTable").join() === "33|32_C01.wav|0.2 s|free", tableRows("planTable").join());
  pick("files", koalaWav(0.2, 300), "A01.wav"); choose("files");
  await until(() => tableRows("planTable").join() === "1|00_A01.wav|0.2 s|00_existing.wav", "the A01 plan"); await idle();
  $("upload").click();
  await until(() => /already in use: 1/.test(banner()), "the refusal"); await idle();
  check("a used slot is refused and nothing is written", /already in use: 1/.test(banner()) && fake.slots.get("8:0").length === 144);
  check("a refusal is shown in red", $("banner").className === "bad");
  $("overwrite").checked = true;
  $("upload").click();
  await until(() => /All 1 uploaded/.test(banner()), "the overwrite"); await idle();
  check("ticking replace asks first, then replaces", asked.length === 1 && /Replace any samples/.test(asked[0]) && fake.slots.get("8:0").length > 1000, asked[0]);
  $("overwrite").checked = false;

  // ---- a name that is not a Koala name is explained, and nothing can be uploaded ----
  pick("files", koalaWav(0.1, 100), "kick.wav"); choose("files");
  await until(() => /not Koala pad names/.test(banner()), "the name error"); await idle();
  check("a non-Koala name is explained", /kick\.wav/.test(banner()) && $("banner").className === "bad", banner());
  check("and Upload stays off", $("upload").disabled);
  mode("free");
  await until(() => tableRows("planTable").length === 1, "the free plan again"); await idle();
  check("switching the option re-plans without choosing the file again", !$("upload").disabled && tableRows("planTable").length === 1);
  $("files").value = ""; pick("files", new Uint8Array(0), "x"); $("files").value = ""; choose("files"); await idle();
  check("no files means no plan", $("upload").disabled && tableRows("planTable").length === 0);

  // ---- delete is a button on the row ----
  const before = tableRows("samples").length;
  rowButtons("samples").find((x) => x.dataset.slot === "1").click();
  await until(() => tableRows("samples").length === before - 1, "the delete"); await idle();
  check("the delete question names the sample", /Delete sample 2 \(01_second\.wav\) from pack 8/.test(asked[asked.length - 1]), asked[asked.length - 1]);
  check("only that sample was removed", !fake.slots.has("8:1") && fake.slots.has("8:0") && fake.slots.has("8:2"));
  check("the list shows the change", !tableRows("samples").some((r) => /second/.test(r)));
  check("Exchange Mode left after a delete", fake.inExchange === false);

  // ---- the Projects tab ----
  $("tabProjects").click();
  await until(() => tableRows("projects").length === 2, "the project list"); await idle();
  check("the tab switches the view", $("samplesView").hidden && !$("projectsView").hidden && $("tabProjects").classList.contains("on"));
  check("projects are listed with slot, name and size", tableRows("projects").join(" ; ") === "1|Session 1|157 KB ; 4|Verse Idea|157 KB", tableRows("projects").join(" ; "));
  check("each project has its own Delete button", rowButtons("projects").length === 2);
  check("Save is on once projects are listed", !$("projSave").disabled);
  check("Restore stays off until a file is chosen", $("projRestore").disabled);

  const downloads = [], realClick = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () { if (this.download) downloads.push(this.download); else realClick.call(this); };
  $("projSave").click();
  await until(() => /Saved 2 files/.test(banner()), "the project save"); await idle();
  check("save makes one file per project, named with pack, slot and name", downloads.join() === "pack08_slot01_Session 1.bin,pack08_slot04_Verse Idea.bin", downloads.join());
  HTMLAnchorElement.prototype.click = realClick;

  pick("projFile", mkProject("Restored One", 5), "restore.bin"); choose("projFile");
  check("choosing a file shows its name and turns Restore on", /restore\.bin/.test(text("projFileLabel")) && !$("projRestore").disabled, text("projFileLabel"));
  $("projSlot").value = "6";
  $("projRestore").click();
  await until(() => tableRows("projects").length === 3, "the restore"); await idle();
  check("restore asked first, naming the file, project and slot", /Write restore\.bin \(Restored One\) into project slot 6 of pack 8/.test(asked[asked.length - 1]), asked[asked.length - 1]);
  check("the project was written byte for byte", sameBytes(fake.slots.get("3:8:5"), mkProject("Restored One", 5)));
  check("the other projects and the samples were not touched", sameBytes(fake.slots.get("3:8:0"), PA) && sameBytes(fake.slots.get("3:8:3"), PB) && fake.slots.has("8:0"));
  check("the list now shows the new project", tableRows("projects").join(" ; ") === "1|Session 1|157 KB ; 4|Verse Idea|157 KB ; 6|Restored One|157 KB", tableRows("projects").join(" ; "));
  check("the chosen file is cleared and Restore is off again", $("projFile").files.length === 0 && $("projRestore").disabled);

  pick("projFile", mkProject("Other", 3), "other.bin"); choose("projFile");
  $("projSlot").value = "1";
  $("projRestore").click();
  await until(() => /already holds a project/.test(banner()), "the used-slot refusal"); await idle();
  check("restoring into a used slot is refused", sameBytes(fake.slots.get("3:8:0"), PA));
  $("projOverwrite").checked = true;
  $("projRestore").click();
  await until(() => sameBytes(fake.slots.get("3:8:0"), mkProject("Other", 3)), "the overwrite"); await idle();
  check("ticking replace overwrites, and the question says so", /REPLACES/.test(asked[asked.length - 1]));
  $("projOverwrite").checked = false;

  const askedBefore = asked.length, logged = fake.log.length;
  pick("projFile", new Uint8Array(1000), "junk.bin"); choose("projFile");
  $("projRestore").click();
  await until(() => /not a project/.test(banner()), "the junk refusal"); await idle();
  check("a file that is not a project is refused before anything is sent", fake.log.length === logged && asked.length === askedBefore);
  $("projFile").value = ""; $("projSlot").value = "40"; pick("projFile", mkProject("X", 1), "x.bin"); choose("projFile");
  $("projRestore").click();
  await until(() => /from 1 to 32/.test(banner()), "the range message"); await idle();
  check("project slots outside 1-32 are refused", /from 1 to 32/.test(banner()));

  rowButtons("projects").find((x) => x.dataset.slot === "5").click();
  await until(() => tableRows("projects").length === 2, "the project delete"); await idle();
  check("the delete question names the project", /Delete project 6 \(Restored One\) from pack 8/.test(asked[asked.length - 1]), asked[asked.length - 1]);
  check("only that project went; samples and the other projects stay", !fake.slots.has("3:8:5") && fake.slots.has("3:8:3") && fake.slots.has("8:2"));

  // ---- going back to Samples, and a busy page ----
  $("tabSamples").click();
  await until(() => !$("samplesView").hidden && tableRows("samples").length > 0, "the samples tab"); await idle();
  check("back on Samples the list is shown again", tableRows("samples").join(" ; ") === "1|00_A01.wav ; 3|02_kick.wav ; 4|03_snare 10.wav", tableRows("samples").join(" ; "));
  check("Exchange Mode is never left on", fake.inExchange === false);
  // ---- whole packs: the controls inside an open pack ----
  check("the pack tools are shown inside a pack", !$("packTools").hidden);
  check("the pack's contents are shown from the Tracks", /holds 3 samples, 2 projects and 0 synth patches/.test(text("packContents")), text("packContents"));
  check("the name box starts with the pack's name without its number", $("packName").value === "New Order", $("packName").value);

  // ---- back to the pack list and into another pack ----
  pick("files", koalaWav(0.1, 100), "left over.wav"); choose("files"); await idle();
  $("back").click();
  check("back shows the pack list again and hides the pack views", !$("packsView").hidden && $("samplesView").hidden && $("tabs").hidden && $("packBar").hidden && tableRows("packs").length === 2);
  check("back drops the unsent plan and the chosen files", $("planTable").innerHTML === "" && $("files").files.length === 0 && $("upload").disabled);
  const sentBefore = fake.log.length;
  rowButtons("packs").find((x) => x.dataset.slot === "24").click();
  await until(() => tableRows("samples").join() === "4|03_other pack.wav", "the other pack"); await idle();
  check("another pack shows its own samples, not the first pack's", tableRows("samples").join() === "4|03_other pack.wav" && $("packTitle").textContent === "Pack 24: 23_New Order", tableRows("samples").join());
  $("tabProjects").click();
  await until(() => /Pack 24: 0 projects/.test(banner()), "the other pack's projects"); await idle();
  check("and its own projects (none here)", tableRows("projects").length === 0 && /no projects/.test(text("projectsEmpty")), text("projectsEmpty"));
  pick("files", koalaWav(0.2, 150), "into other.wav"); choose("files"); $("tabSamples").click(); await idle();
  await until(() => tableRows("planTable").length === 1, "the plan in pack 24"); await idle();
  $("upload").click();
  await until(() => /All 1 uploaded/.test(banner()), "the upload into pack 24"); await idle();
  check("an upload goes to the open pack only", fake.slots.has("24:0") && fake.names.get("24:0") === "00_into other.wav" && !fake.slots.has("8:4"), Array.from(fake.names.keys()).join());
  // ---- new pack, rename, empty ----
  $("back").click();
  check("New empty pack is on the pack list and off inside a pack", !$("newPack").disabled && !$("packTools").hidden === false);
  const idsBefore = tableRows("packs").map((r) => r.split("|")[0]).join();
  window.__promptAnswer = "   ";
  $("newPack").click(); await until(() => /needs a name/.test(banner()), "the empty-name refusal"); await idle();
  check("a blank pack name is refused and nothing is written", tableRows("packs").map((r) => r.split("|")[0]).join() === idsBefore && !fake.packs.has(0));
  window.__promptAnswer = null;
  $("newPack").click(); await idle();
  check("cancelling the name does nothing", tableRows("packs").length === 2 && fake.packs.size === 2);
  window.__promptAnswer = "Drums & Co";
  const askedBefore3 = asked.length;
  $("newPack").click(); await until(() => /Created pack 0/.test(banner()), "the new pack"); await idle();
  check("the new pack takes the first unused id (0), as the Tracks would", fake.packs.get(0) === "00_Drums _ Co", fake.packs.get(0));
  check("the question named the id and the Tracks' slot number", /pack 0 \(slot 1 on the Tracks\)/.test(asked[asked.length - 1]), asked[asked.length - 1]);
  check("the list on screen shows the new pack and the old ones", tableRows("packs").length === 3 && tableRows("packs")[0] === "0|00_Drums _ Co", tableRows("packs").join(" ; "));
  check("the other packs were not touched", fake.packs.get(8) === "07_New Order" && fake.packs.get(24) === "23_New Order");
  window.__promptAnswer = undefined;

  rowButtons("packs").find((x) => x.dataset.slot === "0").click();
  await until(() => /holds 0 samples, 0 projects and 0 synth patches/.test(text("packContents")), "the new pack opens"); await idle();
  check("the new pack opens empty and the name box is filled in", $("packName").value === "Drums _ Co" && tableRows("samples").length === 0 && /no named samples/.test(text("samplesEmpty")));
  pick("files", koalaWav(0.2, 250), "first.wav"); choose("files");
  await until(() => tableRows("planTable").length === 1, "plan in the new pack"); await idle();
  $("upload").click(); await until(() => /All 1 uploaded/.test(banner()), "upload into the new pack"); await idle();
  check("you can add a sample to a new pack straight away", fake.slots.has("0:0") && fake.names.get("0:0") === "00_first.wav");

  $("packName").value = "Renamed Kit";
  $("renamePack").click(); await until(() => /Renamed pack 0/.test(banner()), "the rename"); await idle();
  check("rename changes the name on the Tracks and on screen", fake.packs.get(0) === "00_Renamed Kit" && $("packTitle").textContent === "Pack 0: 00_Renamed Kit", fake.packs.get(0));
  check("rename left the pack's sample alone", fake.slots.has("0:0"));
  $("packName").value = "  ";
  $("renamePack").click(); await until(() => /type a name first/.test(banner()), "the empty rename"); await idle();
  check("an empty new name is refused", fake.packs.get(0) === "00_Renamed Kit");

  // empty: wrong word, cancel, then the right word
  fake.slots.set("3:0:2", mkProject("Song", 3)); fake.slots.set("4:0:1", new Uint8Array([1, 2, 3]));
  window.__promptAnswer = "empty please";
  $("clearPack").click(); await until(() => /you did not type EMPTY/.test(banner()), "the wrong word"); await idle();
  check("the wrong confirmation word deletes nothing", fake.slots.has("0:0") && fake.slots.has("3:0:2") && fake.slots.has("4:0:1"));
  check("the question listed exactly what would go", /1 sample, 1 project and 1 synth patch from pack 0/.test(asked[asked.length - 1]), asked[asked.length - 1]);
  window.__promptAnswer = null;
  $("clearPack").click(); await idle();
  check("cancelling the question deletes nothing", fake.slots.has("0:0"));
  window.__promptAnswer = "EMPTY";
  $("clearPack").click(); await until(() => /Pack 0 is now empty/.test(banner()), "the clear", 600000); await idle();
  check("emptying removed the sample, the project and the patch", !fake.slots.has("0:0") && !fake.slots.has("3:0:2") && !fake.slots.has("4:0:1"));
  check("the pack is still in the list, with the same name", fake.packs.get(0) === "00_Renamed Kit", fake.packs.get(0));
  check("the banner says how many items went", /3 items deleted/.test(banner()), banner());
  check("the screen now shows the pack as empty", /holds 0 samples, 0 projects and 0 synth patches/.test(text("packContents")) && tableRows("samples").length === 0);
  check("emptying left pack 24's sample alone", fake.slots.has("24:3") && fake.names.get("24:3") === "03_other pack.wav" && fake.slots.has("24:0"), Array.from(fake.slots.keys()).join());
  check("Exchange Mode left after every pack operation", fake.inExchange === false);

  // the factory pack needs a longer word
  fake.packs.set(31, "30_Circuit Tracks Factory Pack"); fake.slots.set("31:9", koalaWav(0.1, 80)); fake.names.set("31:9", "09_factory.wav");
  $("back").click(); await until(() => tableRows("packs").some((r) => /^0\|/.test(r)), "list"); await idle();
  $("connect").click(); await until(() => tableRows("packs").some((r) => /^31\|/.test(r)), "reconnect"); await idle();
  rowButtons("packs").find((x) => x.dataset.slot === "31").click();
  await until(() => /holds 1 sample/.test(text("packContents")), "factory pack opens"); await idle();
  window.__promptAnswer = "EMPTY";
  $("clearPack").click(); await until(() => /you did not type EMPTY FACTORY/.test(banner()), "the factory refusal"); await idle();
  check("the factory pack is not emptied by the ordinary word", fake.slots.has("31:9") && /Type EMPTY FACTORY/.test(asked[asked.length - 1]), asked[asked.length - 1]);
  window.__promptAnswer = undefined;
  $("back").click();
  check("no pack tools on the pack list", $("packTools").hidden);

  // the pack list is full: 32 ids in use
  for (let i = 0; i < 32; i++) if (!fake.packs.has(i)) fake.packs.set(i, "x" + i);
  $("connect").click(); await until(() => tableRows("packs").length === 32, "a full list"); await idle();
  window.__promptAnswer = "One More";
  $("newPack").click(); await until(() => /all 32 pack slots are in use/.test(banner()), "the full message"); await idle();
  check("with no free pack slot the page says so and writes nothing", fake.packs.size === 32 && $("banner").className === "bad");
  window.__promptAnswer = undefined;

  check("the log keeps the history", /Deleted project 6/.test(text("log")) && /uploaded and read back identical/.test(text("log")));
}

main().then(() => { out.textContent += (fails ? fails + " of " + checks + " FAILED" : "ALL PASS (" + checks + " checks)") + "\n"; })
  .catch((e) => { out.textContent += "FAIL test crashed: " + e.message + "\n" + (fails + 1) + " of " + checks + " FAILED\nbanner was: " + banner() + "\nlog was: " + text("log") + "\n"; });
