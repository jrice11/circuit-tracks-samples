# Circuit Tracks sample messages (as observed)

Everything here was read from a USB capture of Novation Components uploading one sample to a Circuit Tracks
(firmware build 4486), plus read-only requests sent to that same unit, plus the sources credited in the README.
**It is not an official specification.** Fields marked "unknown" were copied as seen and not understood. Other
firmware versions, and the Circuit Rhythm, may differ.

All messages start `F0 00 20 29 01 64` (Novation, synth, Circuit Tracks) and end `F7`. Below, `H` is that start and
`SEL` is `05 <pack> <slot>`: pack id 0-31, slot 0-63 (the Tracks shows slot + 1). `nib(v, 8)` is a number as eight
4-bit nibbles, most significant first. Data bytes are 7-bit packed (see the end).

## Device
| Request | Reply |
|---|---|
| `F0 00 20 29 00 70 F7` (ping) | `F0 00 20 29 00 70 00 04 ...`: byte 7 is `04` for a Tracks (`03` for a Circuit); bytes 14 and 15 are the firmware build, `b14 * 128 + b15` (`23 06` = 4486) |

## Exchange Mode
Samples can only be read or written inside Exchange Mode, which locks the Tracks' controls and shows an exchange
screen. Always leave it again.
- Enter: `H 03 40 F7`, leave: `H 03 41 F7`. Each is answered by `H 08 00 F7` and an `H 03 04 00...` message.

## Listing
- Packs: `H 03 0B 02 F7`, answered by `H 03 0B 02 <count> F7` and one `H 03 0C 02 <pack id> <ASCII name> F7` per pack.
- Sample names in a pack: `H 03 0B 05 <pack> F7`, answered by one `H 03 0C 05 <pack> <slot> <ASCII name> F7` per named slot.

## Reading a sample
Request: `H 03 01 00 00 00 00 00 00 00 00 SEL 02 F7`.
- Empty slot: `H 03 06 SEL F7`.
- Otherwise: a start message `H 03 01 00*8 SEL 01 nib(size, 8) F7`, then data messages
  `H 03 02 nib(n, 8) SEL <7-bit data> F7` for n = 1, 2, ... (8192 raw bytes each, the last one shorter), then an end
  message `H 03 03 nib(last n + 1, 8) SEL nib(crc32, 8) F7`. `size` is the length of the WAV file, `crc32` is the
  standard CRC-32 of the whole WAV file.
- The WAV is 16-bit mono 48000 Hz with a plain 44-byte header.

## Writing a sample
The host sends the same three kinds of message, and waits for an acknowledgement after each one:

| Host sends | Tracks replies |
|---|---|
| start: `H 03 01 00*8 SEL 01 nib(size, 8) F7` | `H 03 04 00*8 SEL F7` |
| data n (n = 1...): `H 03 02 nib(n, 8) SEL <7-bit data> F7` | `H 03 04 nib(n, 8) SEL F7` |
| end: `H 03 03 nib(last n + 1, 8) SEL nib(crc32, 8) F7` | `H 03 04 nib(last n + 1, 8) SEL F7` |
| name: `H 03 07 SEL <ASCII name> F7` | `H 03 04 00*8 SEL F7` |

- The name seen from Components is `<slot>_<file name>`, at most 22 characters. **The number in the name seems to decide
  which slot the sample ends up in**: sending the name `26_...` to slot 25 left the sample in slot 26.
- Before writing, Components enters Exchange Mode and sends these read-only queries, which this project repeats:
  `H 03 0B 01 F7`, `H 03 09 01 00 F7`, `H 03 09 01 01 F7`, `H 03 0B 02 F7`, `H 03 0B 05 <pack> F7`. Their meaning is
  unknown. An early attempt without them reported the slot empty straight after the upload, and later left an unexplained
  extra copy of the sample in another slot. I do not have a clean explanation for that.

## Deleting a sample
`H 03 08 SEL F7` is answered by `H 03 04 00*8 SEL F7` and the slot reads as empty afterwards. **Components was not seen
doing this.** It was found by sending candidate messages one at a time to a throwaway test sample and checking the
slot after each. Nothing else in the pack changed (compared against a backup), but treat it as lightly tested.

## Projects and synth patches
Projects and patches move with the same start / data / end / name messages as samples. Only the item type in `SEL`
changes: `SEL` is `<type> <pack> <slot>`, with type `05` for samples, **`03` for projects** and **`04` for synth patches**. These were
seen in a USB capture of Novation Components copying one pack into another, which also carried one 2-byte item of
type `07` (not used here; its meaning is unknown).

| Type | Slots | Size | Notes |
|---|---|---|---|
| `03` project | 0-31 | 160780 bytes, always, on this unit | starts with the ASCII text `USER`; the project's name is 16 ASCII characters at byte 16 |
| `04` patch | 0-15 | 3924 bytes (one of 1876 seen) | the patch name is the first 16 ASCII characters |

Read them exactly like a sample (`H 03 01 00*8 SEL 02 F7`); an empty slot is answered with `H 03 06 SEL F7`. The size and CRC-32
in the start and end messages are checked in the tools. **The bytes are Novation's own format and have not been decoded**;
the tools only store and return them unchanged.

Writing a project differs from a sample in two ways seen in the capture:
- Before the start message Components sends `H 03 0D SEL F7`, answered by `H 03 05 00*8 00 00 00 07 F7` (meaning unknown).
- The name sent last is `<slot>_<project name>.ncs`, for example `04_User Session.ncs`.

What was tested: two reads of the same pack gave identical bytes; one project was written into an empty slot of another pack,
read back identical, and then deleted with `H 03 08 SEL F7`; all 210 items on the unit were identical to a backup taken before
that test. **Not tested:** overwriting an existing project, restoring into a pack whose samples and patches differ from the
pack the project came from, other firmware versions.

## Whole packs
A pack is a number (0-31), a name, and the items inside it. There is no "create" or "delete pack" message. What was seen:
- **The name:** `H 03 07 02 <pack> <ASCII name> F7`, answered `H 03 04 00*8 02 <pack> 00 F7`. The text is `<pack - 1, two digits>_<name>`, so pack 29 is `28_name`; the longest seen is 30 characters. Packs are listed with `03 0B 02`, and the Tracks adds one to the number when it shows a slot (pack 29 is "slot 30" in Novation Components).
- **A 2-byte item** of type `07`, slot 0, with the data `00 00`, written like a sample (start, one data message, end). Its meaning is unknown. A pack made in Components read back as `01 00` for a moment after being named, then `00 00`.
- **Contents:** `H 03 0B 03|04|05 <pack> F7` is answered `H 03 0B <03|04|05> <pack> <count> 00 F7`: projects, patches, samples.
- **`H 03 0D <type> <pack> <slot> F7`** asks about one slot. An empty slot is answered `H 03 05 00*8 00 00 00 07 F7`. An occupied slot is answered `H 03 0D <type> <pack> <slot> <the item's CRC-32 as 8 nibbles> F7`. **It erases nothing**: an early guess that it did was wrong, and was found out by testing.

Novation Components sends `0D` for all 64 project, 16 patch and 64 sample slots when you send a blank pack over an existing one. In the capture the destination was already empty, so no deletes appear in it.

**What the tools do, which Components was not seen doing:**
- *Create*: write the 2-byte item and the name to an unused pack number. A name sent alone was ignored. Tested on one Tracks.
- *Empty a pack*: ask about every slot with `0D`, delete each occupied one with `03 08`, rewrite the 2-byte item and the name, and check that the counts read 0/0/0. Tested on a pack holding one sample and on one holding a sample and a project; synth patches have been tested only against the simulator.
- *Rename*: the name message alone. Tested on one Tracks.
- There is **no way found to remove a pack from the list**: an emptied pack stays, empty.

## 7-bit packing
Raw bytes go out in groups of 7. Each group is preceded by one byte whose bit j holds the top bit of byte j of the
group; the 7 bytes that follow have their top bit cleared. The last group may be shorter. Decoding reverses this.

## Not understood
`H 03 0A SEL F7` (sent by Components for each slot while listing) is answered with what looks like a size in nibbles.
It is not used here. The extra bytes in the `03 09` replies are unknown too.
