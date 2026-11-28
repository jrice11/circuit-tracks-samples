# Circuit Tracks samples

Upload, list and delete samples on a **Novation Circuit Tracks** from a web page (Chrome on Android, or a computer), without
Novation Components. There are also command-line tools for Linux that can **back up every sample** first.

> **Unofficial.** This project is not made, endorsed or supported by Novation or Focusrite. "Novation", "Circuit" and
> "Circuit Tracks" belong to their owners and are used here only to say what the software works with. The messages it
> sends were worked out by observation, not from a specification. **A bug or a bad assumption could overwrite or delete
> samples on your device. Back up first and use it at your own risk.** See "How much has it been tested" below.
>
> The code was written with an AI coding assistant (Cline) working from captures and tests on the author's own Tracks, and
> reviewed and run by the author. Read it before you trust it.

## Use it

**Page:** once GitHub Pages is switched on for this repository it is served at
`https://jrice11.github.io/circuit-tracks-samples/`. Everything runs in your browser; the page makes no
network requests of its own, and your audio never leaves your device.

1. Use **Chrome** (or a Chromium browser). WebMIDI with sysex is needed: iPhone and iPad browsers do not have it, Firefox
   does not allow it by default.
2. Connect the Tracks by USB (on a phone, a data cable, with the phone acting as USB host) and close Novation Components.
3. Press **Connect** and allow MIDI and sysex when Chrome asks (and the USB permission box on Android, if it appears).
   The page lists the packs on the Tracks.
4. Tap **Open** on a pack. Its **Samples** and **Projects** tabs show what is inside, and **All packs** takes you back. Each row has
   its own Delete button. To add samples, choose your audio files: the plan (slot, name, length) appears at once and nothing is
   sent until you press **Upload**. The status line at the bottom of the screen always shows the last thing that happened; the
   Log keeps the history.

On the pack list, **New empty pack** makes a pack in the first unused number. Inside a pack, "This pack: rename or empty it" renames it, or **empties** it: every sample, project and synth patch is deleted and an empty pack stays in the list (no way to remove a pack from the list was found). Emptying asks you to type a word first, and the factory packs need a longer one. Creating a pack and renaming one were tested on a real Tracks; emptying was tested there on packs holding a sample and a project, and a pack with synth patches only against a simulation.

Any audio the browser can decode works (wav, flac, mp3, ogg...). Each file is converted in the browser to what the Tracks
stores: **16-bit, mono, 48 kHz** (stereo is averaged to mono). Slots are numbered 1-64 as the Tracks shows them.

Slot choice, three ways:
- **Any file names** (default): the first free slots, in file name order (`snare 2` before `snare 10`).
- **Koala names**: `A01`..`D16` map to slots 1..64. **This mapping is an assumption**, made from one Koala export named
  `A01.wav`; check the plan table.
- **Fill from slot N.**

Safety built in: nothing is sent while you plan; a slot that already holds a sample is refused unless you tick "Replace"
(and confirm); each sample is **read back from the Tracks and compared** with what was sent, and the upload stops at the
first problem; Exchange Mode (which locks the Tracks' controls) is always left again, also after errors.

**Projects (experimental).** The page can also save a pack's projects to files, restore a saved file into a project slot, and
delete a project. A project is a whole song (about 160 KB). The files are Novation's own format, kept byte for byte: they are
backups, not MIDI files, and nothing here converts them. Only restoring into an **empty** slot of another pack has been tested.
Overwriting a project, and restoring into a pack with different samples or patches (the project may depend on them), have not.

`diagnose.html` is a read-only page that connects, pings and lists packs. Use it first if Connect fails, and paste its log
into an issue.

## Command-line tools (Linux, needs `amidi` and `ffmpeg`)
```
python3 tools/tracks_samples.py backup  ~/tracks-backup        # every sample of every pack (read-only)
python3 tools/tracks_samples.py list    8                      # samples in pack 8
python3 tools/tracks_samples.py upload  8 30 kick.wav          # slot 30 of pack 8 (refuses a used slot)
python3 tools/tracks_samples.py bulk    8 ~/exports            # a folder, Koala names or --start N
python3 tools/tracks_samples.py delete  8 30 --yes
python3 tools/tracks_samples.py projects ~/tracks-projects         # every project and synth patch, byte for byte (read-only)
python3 tools/tracks_samples.py project-upload 8 5 some_project.bin    # into an EMPTY slot; --overwrite is untested
python3 tools/tracks_samples.py project-delete 8 5 --yes
python3 tools/tracks_samples.py pack-create 28 "My pack"             # an unused pack number
python3 tools/tracks_samples.py pack-clear 28 --yes                 # empties it; the pack stays in the list
python3 tools/tracks_probe.py ping                             # read-only checks
```
`backup` saves **samples only**; `projects` saves projects and synth patches. Nothing here saves the Tracks' settings, and the 2-byte pack item is not understood. Close Novation Components first, it holds the port.

## How much has it been tested

Be realistic about this before trusting it with samples you care about.
- Worked out on **one Circuit Tracks, firmware build 4486**. Other firmware, and the Circuit Rhythm, may differ.
- The upload messages were checked **byte for byte against a USB capture of Novation Components** uploading one sample, and the
  Python and JavaScript versions are checked against each other. Samples read back from the Tracks matched what was sent.
- The web page was developed against a **simulated Tracks** (`test/fake_tracks.js`), and the author has used it on one Android
  phone to upload a sample. It has **not** had wide testing: no other phones, Android versions or Tracks units.
- **Projects:** read twice with identical results, and one was restored into an empty slot of another pack and deleted again with
  every other item unchanged. Overwrite and cross-pack sound are untested; the page marks the feature experimental.
- **Packs:** create and rename were tried on one Tracks, as was emptying a pack that held one sample (the rest of the Tracks was unchanged afterwards). Emptying was tried on a pack holding one sample and then on one holding a sample and a project; a pack with synth patches has only run against the simulation.
- **Delete is not something Components was seen doing.** It was found by sending candidate messages to a throwaway sample.
  Nothing else in the pack changed (compared with a backup), but treat it as lightly tested.
- An early upload attempt left an **unexplained extra copy** of a sample in another slot. The cause was probably the name's
  slot number (see `docs/PROTOCOL.md`) combined with skipping some read-only queries, but that is not proven.
- The 196.6 s total sample time (firmware 1.1.5 and later, per Novation) is **not enforced** by the tools. The page only
  shows the length of what you are about to upload.

## Tests
`sh test/run.sh` (needs `python3` and Chrome or Chromium; set `CHROME=` for another binary). No Tracks is needed. It checks the
JavaScript against the Python tool and drives the page against the simulation, including failures such as a missing
acknowledgement, a corrupted read-back and a used slot.

## Credits and sources
- **The unofficial "Novation Circuit Tracks Sysex Commands" document**, a Google Doc by the author of a Novation Circuit patch
  editor for iPad (I did not find the author's name in the text I read; if you know it, please open an issue):
  <https://docs.google.com/document/d/1ekuIs-Vub3A7DnI7_xbXZs5n1kRAq2p6dVpjxEcmPFU/mobilebasic>. It gave the Exchange
  Mode commands, the pack listing, the ping and the sysex header. It said sample upload was still unknown.
- **[ZuluPro/companion](https://github.com/ZuluPro/companion)** by Anthony Monthe (BSD-style licence), a Python tool that
  downloads samples from a Circuit **Rhythm**. Reading it showed the sample download request and the 7-bit packing. The code
  here was written separately, but that work is what made the rest possible. Thank you.
- **Novation Components** was observed over USB while it uploaded one sample, on the author's own device. That is where
  the upload messages came from. Novation's own Programmer's Reference documents the Circuit's MIDI but not these messages.
- Sample time figures: Novation, "Increased Sample Time for Circuit Tracks".

If you are the author of one of these and would like the credit changed, please open an issue.

## Help wanted
Reports from other firmware versions and devices, a Circuit Rhythm check, what the `03 09` and `03 0A` messages mean, and
what Components does about the total sample time. See `docs/PROTOCOL.md` for what is known.

## Licence
MIT, see `LICENSE`.

