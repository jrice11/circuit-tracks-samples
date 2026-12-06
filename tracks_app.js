// The page logic of index.html. The protocol itself is in tracks_core.js (tested against a USB capture and a
// simulated Tracks by test/run.sh); this file only connects WebMIDI to it and draws the screen.
//
// How the page flows: Connect, then pick a pack. The Samples and Projects tabs show what is in that pack by themselves.
// Choosing audio files plans the upload at once (nothing is sent), and Upload sends the plan. Delete is a button on each row.
"use strict";
(function () {
  const T = TracksCore;
  const $ = (id) => document.getElementById(id);
  const logEl = $("log");
  let input = null, output = null, queue = [], waiter = null, partial = null, busy = false, wakeLock = null;
  let jobs = [], tab = "samples", projects = null, projectsPack = null;   // projects: the last read of projectsPack
  let currentPack = null, packList = {};                                    // the open pack (null = the pack list is shown)

  // The footer always shows the last thing that happened; the log keeps the history.
  function say(text, cls, quiet) {
    const line = document.createElement("div");
    if (cls) line.className = cls;
    line.textContent = text;
    logEl.appendChild(line);
    logEl.scrollTop = logEl.scrollHeight;
    if (!quiet) { $("banner").textContent = text; $("banner").className = cls || "dim"; }
  }

  // ---- the WebMIDI port, in the shape TracksCore wants ----
  function onMessage(ev) {
    const d = ev.data;
    if (d[0] === 0xF0) partial = [];
    if (partial === null) return;                       // clock and other non-sysex bytes
    for (const b of d) if (b < 0xF8) partial.push(b);
    if (partial[partial.length - 1] === 0xF7) {
      queue.push(Uint8Array.from(partial));
      partial = null;
      if (waiter) { const w = waiter; waiter = null; w(); }
    }
  }

  const port = {
    drain() { queue = []; },
    send(bytes) { output.send(bytes); },
    next(timeoutMs) {
      return new Promise((resolve) => {
        if (queue.length) return resolve(queue.shift());
        const t = setTimeout(() => { waiter = null; resolve(null); }, timeoutMs);
        waiter = () => { clearTimeout(t); resolve(queue.shift()); };
      });
    },
  };

  const connected = () => !!output;
  const pack = () => currentPack;

  function setButtons() {
    const on = connected() && !busy;
    document.body.classList.toggle("busy", busy);
    $("connect").disabled = busy;
    $("back").disabled = busy;
    $("upload").disabled = !on || !jobs.length;
    $("newPack").disabled = !on;
    $("renamePack").disabled = !on || currentPack === null;
    $("clearPack").disabled = !on || currentPack === null;
    $("projSave").disabled = !on || !(projects && projects.length);
    $("projRestore").disabled = !on || !$("projFile").files.length;
    const files = $("files").files.length;
    $("uploadHint").textContent = busy ? "Working: keep this screen open."
      : !connected() ? "Press Connect first."
      : !files ? "Choose some audio files and the plan appears here."
      : !jobs.length ? "Nothing to upload: see the message at the bottom of the screen."
      : "Ready: " + jobs.length + " sample" + (jobs.length > 1 ? "s" : "") + " planned for the slots above. Press Upload.";
  }

  // Run one operation at a time; the buttons stay off while it works.
  async function run(label, fn) {
    if (busy) return;
    busy = true;
    setButtons();
    try {
      if (navigator.wakeLock) wakeLock = await navigator.wakeLock.request("screen").catch(() => null);
      await fn();
    } catch (e) {
      say(label + ": " + e.message, "bad");
    } finally {
      if (wakeLock) { wakeLock.release().catch(() => {}); wakeLock = null; }
      busy = false;
      setButtons();
    }
  }

  async function connect() {
    if (!navigator.requestMIDIAccess) throw new Error("this browser has no WebMIDI: use Chrome on Android, from an https address");
    const midi = await navigator.requestMIDIAccess({ sysex: true });
    midi.onstatechange = (e) => say("port " + e.port.state + ": " + e.port.type + " " + e.port.name, "dim", true);
    await new Promise((r) => setTimeout(r, 1500));
    input = [...midi.inputs.values()].find((p) => /circuit tracks/i.test(p.name));
    output = [...midi.outputs.values()].find((p) => /circuit tracks/i.test(p.name));
    if (!input || !output) {
      input = output = null;
      throw new Error("no Circuit Tracks port: check the cable, that the Tracks is on, and allow the USB permission box if one appeared");
    }
    input.onmidimessage = onMessage;
    await input.open(); await output.open();
    const ping = await T.ask(port, T.bytes([0xF0, 0x00, 0x20, 0x29, 0x00, 0x70, 0xF7]));
    const p = ping.find((m) => m.length >= 19 && m[4] === 0 && m[5] === 0x70);
    if (!p || p[7] !== 4) throw new Error("the device did not answer like a Circuit Tracks");
    $("status").textContent = "connected: firmware " + ((p[14] << 7) | p[15]);
    $("status").className = "ok";
    packList = await T.withExchange(port, () => T.packNames(port));
    showHome();
    say("Connected. " + Object.keys(packList).length + " packs found. Tap Open on the one you want.", "ok");
  }

  // Draw a table; with actionLabel each row ends in a button carrying its slot.
  // rows: [[cells...], slot, opts]; opts.cls is a class for the row, opts.noAction leaves the button off that row.
  function drawTable(id, head, rows, actionLabel, cls = "danger") {
    const t = $(id);
    t.innerHTML = "";
    if (!rows.length) return;
    const hr = t.insertRow();
    for (const h of head.concat(actionLabel ? [""] : [])) { const th = document.createElement("th"); th.textContent = h; hr.appendChild(th); }
    for (const [cells, slot, opts] of rows) {
      const tr = t.insertRow();
      if (opts && opts.cls) tr.className = opts.cls;
      for (const c of cells) tr.insertCell().textContent = c;
      if (actionLabel) {
        const td = tr.insertCell();
        td.className = "act";
        if (opts && opts.noAction) continue;
        const b = document.createElement("button");
        b.className = "small " + cls; b.textContent = actionLabel; b.dataset.slot = slot;
        td.appendChild(b);
      }
    }
  }

  // The Tracks' own list of named samples in the open pack, {wire slot: name}. A slot missing from it is shown as free;
  // the upload still asks the Tracks about every slot itself before it writes.
  let sampleNames = {};

  // All 64 slots: the used ones with their name and a Delete button, the free ones greyed out (unless "Show the empty slots" is off).
  function drawSamples() {
    const rows = [];
    let used = 0;
    for (let s = 0; s < 64; s++) {
      if (sampleNames[s] !== undefined) { used++; rows.push([[s + 1, sampleNames[s]], s]); }
      else if ($("showFree").checked) rows.push([[s + 1, "(free)"], s, { cls: "free", noAction: true }]);
    }
    drawTable("samples", ["Slot", "Name"], rows, "Delete");
    $("samplesEmpty").textContent = used ? "" : "This pack has no named samples.";
    $("samplesSummary").textContent = used + " of 64 slots used, " + (64 - used) + " free.";
    return used;
  }

  async function showSamples() {
    let counts;
    sampleNames = await T.withExchange(port, async () => {
      await T.openPack(port, pack());
      const n = await T.slotNames(port, pack());
      counts = await T.packCounts(port, pack());
      return n;
    });
    setPackInfo(counts);
    const used = drawSamples();
    say("Pack " + pack() + ": " + used + " sample" + (used === 1 ? "" : "s") + ", " + (64 - used) + " free slot" + (used === 63 ? "" : "s") + ".", "dim");
  }

  async function deleteSample(slot) {
    const name = $("samples").querySelector("button[data-slot='" + slot + "']").closest("tr").cells[1].textContent;
    if (!confirm("Delete sample " + (slot + 1) + " (" + name + ") from pack " + pack() + "? This cannot be undone.")) return;
    await T.withExchange(port, async () => { await T.openPack(port, pack()); await T.deleteSlot(port, pack(), slot); });
    say("Deleted sample " + (slot + 1) + " (" + name + ").", "ok");
    await showSamples();
    if ($("files").files.length) await makePlan();            // the free slots changed
  }

  // Free slots come from the Tracks' own name list; the upload still checks every slot itself before it writes.
  async function makePlan() {
    jobs = [];
    $("planTable").innerHTML = "";
    const files = Array.from($("files").files);
    if (!files.length) return;
    const mode = document.querySelector("input[name=mode]:checked").value;
    // What is in the slots now: needed to find the free slots, and to show what each planned slot would replace.
    let names = {};
    if (mode === "free" || connected()) {
      names = await T.withExchange(port, async () => { await T.openPack(port, pack()); return T.slotNames(port, pack()); });
    }
    let plan;
    if (mode === "free") {
      plan = T.planFree(files, Object.keys(names).map(Number));
    } else {
      plan = T.planBulk(files, mode === "start" ? +$("start").value - 1 : null);
    }
    const rows = [];
    let total = 0, replacing = 0;
    for (const p of plan) {
      const wav = await T.toTracksWav(await p.file.arrayBuffer());
      const secs = (wav.length - 44) / 2 / T.RATE;
      total += secs;
      const job = { slot: p.slot, wav, name: T.defaultName(p.slot, p.file.name) };
      jobs.push(job);
      const old = names[p.slot];
      if (old !== undefined) replacing++;
      rows.push([[p.slot + 1, job.name, secs.toFixed(1) + " s", old !== undefined ? old : "free"], p.slot]);
    }
    drawTable("planTable", ["Slot", "Will be called", "Length", "Replaces"], rows, null);
    say(jobs.length + " sample" + (jobs.length > 1 ? "s" : "") + " planned, " + total.toFixed(1) + " s in all. " +
      (replacing ? replacing + " would replace a sample already there (see the Replaces column; tick Replace under Options to allow it). " : "") +
      "Nothing sent yet: press Upload. The Tracks holds about 196 s in total.", "ok");
  }

  async function upload() {
    if (!jobs.length) throw new Error("choose some audio files first");
    const overwrite = $("overwrite").checked;
    if (overwrite && !confirm("Replace any samples already in those " + jobs.length + " slots? This cannot be undone.")) return;
    const bar = $("bar");
    bar.hidden = false; bar.value = 0;
    let done = 0;
    await T.bulkUpload(port, pack(), jobs, {
      overwrite,
      onStep: (j, step) => { if (step === "verified") { done++; say("Slot " + (j.slot + 1) + " " + j.name + ": uploaded and read back identical.", "ok"); } },
      onProgress: (j, i, n) => { bar.value = (done + i / n) / jobs.length; },
    });
    bar.value = 1;
    say("All " + done + " uploaded and verified.", "ok");
    jobs = [];
    $("planTable").innerHTML = "";
    $("files").value = "";
    $("filesLabel").textContent = "Choose audio files";
    await showSamples();
  }


  // ---- projects ----
  const kb = (n) => Math.round(n / 1024) + " KB";

  async function showProjects() {
    projectsPack = pack();
    let counts;
    projects = await T.withExchange(port, async () => {
      await T.openPack(port, projectsPack);
      const r = await T.readProjects(port, projectsPack, (s, name) => say("Reading project " + (s + 1) + ": " + name, "dim"));
      counts = await T.packCounts(port, projectsPack);
      return r;
    });
    setPackInfo(counts);
    drawTable("projects", ["Slot", "Name", "Size"], projects.map((p) => [[p.slot + 1, p.name, kb(p.data.length)], p.slot]), "Delete");
    $("projectsEmpty").textContent = projects.length ? "" : "This pack has no projects.";
    say("Pack " + projectsPack + ": " + projects.length + " project" + (projects.length === 1 ? "" : "s") + ".", "dim");
  }

  function download(name, bytes) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([bytes], { type: "application/octet-stream" }));
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  }

  // One file per project, named after the pack, the slot and the project: pack08_slot05_Session 1.bin
  async function saveProjects() {
    if (!projects || !projects.length) throw new Error("this pack has no projects to save");
    for (const p of projects) {
      const name = "pack" + String(projectsPack).padStart(2, "0") + "_slot" + String(p.slot + 1).padStart(2, "0") + "_" +
        p.name.replace(/[^A-Za-z0-9_.\- ]/g, "_") + ".bin";
      download(name, p.data);
      await new Promise((r) => setTimeout(r, 400));          // browsers drop downloads started too close together
    }
    say("Saved " + projects.length + " file" + (projects.length === 1 ? "" : "s") + ". Check your Downloads folder; the browser may ask to allow several downloads.", "ok");
  }

  async function deleteProject(slot) {
    const p = projects.find((x) => x.slot === slot);
    if (!confirm("Delete project " + (slot + 1) + " (" + p.name + ") from pack " + pack() + "? Save it first. This cannot be undone.")) return;
    await T.withExchange(port, async () => { await T.openPack(port, pack()); await T.deleteSlot(port, pack(), slot, T.PROJECT); });
    say("Deleted project " + (slot + 1) + " (" + p.name + ").", "ok");
    await showProjects();
  }

  async function restoreProject() {
    const s = +$("projSlot").value;
    if (!(s >= 1 && s <= 32)) throw new Error("project slot must be from 1 to 32");
    const slot = s - 1;
    const file = $("projFile").files[0];
    if (!file) throw new Error("choose a project file first");
    const data = new Uint8Array(await file.arrayBuffer());
    T.checkProject(data);                                   // refuses anything that is not a saved project, before the Tracks is touched
    const overwrite = $("projOverwrite").checked;
    if (!confirm("Write " + file.name + " (" + T.itemName(data) + ") into project slot " + (slot + 1) + " of pack " + pack() + "?" +
      (overwrite ? "\nThis REPLACES the project already there and cannot be undone." : ""))) return;
    const bar = $("bar");
    bar.hidden = false; bar.value = 0;
    await T.withExchange(port, () => T.uploadProject(port, pack(), slot, data, { overwrite, progress: (i, n) => { bar.value = i / n; } }));
    bar.value = 1;
    say("Project slot " + (slot + 1) + ": " + T.itemName(data) + " written and read back identical.", "ok");
    $("projFile").value = "";
    await showProjects();
  }

  // ---- whole packs: new, rename, empty ----
  let packInfo = null;                          // [projects, patches, samples] of the open pack, from the Tracks
  const plural = (n, w) => n + " " + w + (n === 1 ? "" : "s");

  function setPackInfo(counts) {
    packInfo = counts;
    $("packContents").textContent = "This pack holds " + plural(counts[2], "sample") + ", " + plural(counts[0], "project") +
      " and " + plural(counts[1], "synth patch").replace("patchs", "patches") + ".";
  }

  async function newPack() {
    const name = prompt("Name for the new empty pack (up to " + (T.MAX_PACK_NAME - 3) + " characters):", "New Pack");
    if (name === null) return;
    if (!name.trim()) throw new Error("a pack needs a name");
    const used = await T.withExchange(port, () => T.packNames(port));     // read fresh: the list on screen may be out of date
    let id = 0;
    while (id < 32 && used[id] !== undefined) id++;
    if (id >= 32) throw new Error("all 32 pack slots are in use: empty one you do not need and use that instead");
    if (!confirm('Create an empty pack called "' + name.trim() + '" as pack ' + id + " (slot " + (id + 1) + " on the Tracks)?")) return;
    const label = await T.withExchange(port, () => T.createPack(port, id, name));
    packList = await T.withExchange(port, () => T.packNames(port));
    showHome();
    say('Created pack ' + id + " as " + label + ". Tap Open to add samples and projects.", "ok");
  }

  async function renamePackAction() {
    const id = pack(), name = $("packName").value.trim();
    if (!name) throw new Error("type a name first");
    const label = await T.withExchange(port, async () => {
      const l = await T.renamePack(port, id, name);
      packList = await T.packNames(port);
      return l;
    });
    $("packTitle").textContent = "Pack " + id + ": " + label;
    say("Renamed pack " + id + " to " + label + ".", "ok");
  }

  // Emptying deletes everything in the pack and leaves an empty pack in the list (no remove-from-the-list message is known).
  // The pack keeps its name. The factory pack needs a longer phrase typed, so it cannot be done by habit.
  async function clearPackAction() {
    const id = pack(), label = packList[id], name = label.replace(/^\d+_/, "");
    const counts = await T.withExchange(port, async () => { await T.openPack(port, id); return T.packCounts(port, id); });
    setPackInfo(counts);
    const word = /factory/i.test(label) ? "EMPTY FACTORY" : "EMPTY";
    const typed = prompt("This permanently deletes " + plural(counts[2], "sample") + ", " + plural(counts[0], "project") + " and " +
      plural(counts[1], "synth patch").replace("patchs", "patches") + " from pack " + id + " (" + label + "). It cannot be undone, so save what you want first." +
      "\n\nType " + word + " to go ahead.");
    if (typed === null) return;
    if (typed.trim() !== word) throw new Error("not emptied: you did not type " + word);
    const bar = $("bar");
    bar.hidden = false; bar.value = 0;
    const res = await T.withExchange(port, async () => {
      const r = await T.clearPack(port, id, name, (d, n) => { bar.value = d / n; });
      packList = await T.packNames(port);
      return r;
    });
    bar.value = 1;
    $("packTitle").textContent = "Pack " + id + ": " + res.label;
    jobs = []; $("planTable").innerHTML = ""; $("files").value = ""; $("filesLabel").textContent = "Choose audio files";
    await refresh();
    say("Pack " + id + " is now empty (" + plural(res.removed, "item") + " deleted). It stays in the list as " + res.label + ".", "ok");
  }

  // ---- what the screen shows ----
  // Called after Connect, after the pack changes and after the tab changes: it reads only what the visible tab needs.
  async function refresh() {
    if (!connected() || currentPack === null) return;
    if (tab === "samples") { await showSamples(); if ($("files").files.length) await makePlan(); }
    else await showProjects();
  }

  // Which view is on screen: the list of packs, or one pack's Samples or Projects tab.
  function render() {
    const inPack = currentPack !== null;
    $("packsView").hidden = inPack;
    $("packBar").hidden = !inPack;
    $("tabs").hidden = !inPack;
    $("packTools").hidden = !inPack;
    $("samplesView").hidden = !inPack || tab !== "samples";
    $("projectsView").hidden = !inPack || tab !== "projects";
    $("tabSamples").classList.toggle("on", tab === "samples");
    $("tabProjects").classList.toggle("on", tab === "projects");
  }

  function showHome() {
    currentPack = null; jobs = []; projects = null; sampleNames = {};
    $("planTable").innerHTML = ""; $("files").value = ""; $("filesLabel").textContent = "Choose audio files";
    $("samples").innerHTML = ""; $("projects").innerHTML = ""; $("samplesSummary").textContent = "";
    const ids = Object.keys(packList).map(Number).sort((a, b) => a - b);
    drawTable("packs", ["ID", "Name"], ids.map((id) => [[id, packList[id]], id]), "Open", "open");
    $("packsEmpty").textContent = ids.length ? "" : "No packs found.";
    render();
    setButtons();
  }

  async function openPack(id) {
    currentPack = id; tab = "samples";
    $("packTitle").textContent = "Pack " + id + ": " + packList[id];
    $("packName").value = (packList[id] || "").replace(/^\d+_/, "");
    $("packContents").textContent = "";
    render();
    await refresh();
  }

  function setTab(name) {
    tab = name;
    render();
    if (connected() && currentPack !== null) run("show " + name, refresh);
  }

  const onRow = (id, fn, label) => $(id).addEventListener("click", (e) => {
    const b = e.target.closest("button[data-slot]");
    if (b) run(label, () => fn(+b.dataset.slot));
  });

  $("connect").onclick = () => run("connect", connect);
  $("back").onclick = () => { if (!busy) showHome(); };
  $("newPack").onclick = () => run("new pack", newPack);
  $("renamePack").onclick = () => run("rename pack", renamePackAction);
  $("clearPack").onclick = () => run("empty pack", clearPackAction);
  $("tabSamples").onclick = () => setTab("samples");
  $("tabProjects").onclick = () => setTab("projects");
  $("showFree").onchange = () => { if (currentPack !== null) drawSamples(); };
  $("files").onchange = () => run("plan", makePlan);
  for (const el of document.querySelectorAll("input[name=mode], #start")) el.onchange = () => { if ($("files").files.length && connected()) run("plan", makePlan); };
  $("upload").onclick = () => run("upload", upload);
  $("projSave").onclick = () => run("save projects", saveProjects);
  $("projRestore").onclick = () => run("restore", restoreProject);
  $("projFile").onchange = () => { $("projFileLabel").textContent = $("projFile").files.length ? $("projFile").files[0].name : "Choose a saved project file"; setButtons(); };
  $("files").addEventListener("change", () => { const n = $("files").files.length; $("filesLabel").textContent = n ? n + " file" + (n > 1 ? "s" : "") + " chosen (tap to change)" : "Choose audio files"; });
  onRow("packs", openPack, "open pack");
  onRow("samples", deleteSample, "delete sample");
  onRow("projects", deleteProject, "delete project");

  say("secure context: " + window.isSecureContext + "   WebMIDI: " + !!navigator.requestMIDIAccess, "dim", true);
  if (!navigator.requestMIDIAccess) say("This browser has no WebMIDI: use Chrome on Android or a computer.", "bad");
  render();
  setButtons();
})();

