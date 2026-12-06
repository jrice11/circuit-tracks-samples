<!-- A ready-to-paste Reddit post. In Reddit's editor, switch to Markdown Mode first. Check the sub's self-promotion rules before posting. -->

## Title

Free web tool to manage Circuit Tracks samples, projects and packs without Components (works from an Android phone)

## Body

I got tired of Novation Components not working well on my phone, so I made a web page that talks to the Circuit Tracks directly over USB (WebMIDI, Chrome).

**Link:** https://jrice11.github.io/circuit-tracks-samples/
**Source, tests and protocol notes:** https://github.com/jrice11/circuit-tracks-samples

## What it does

- **Samples:** upload any audio files (converted in your browser to 16-bit mono 48 kHz), see what's in each pack, delete from a row
- **Projects (experimental):** save them to files, restore them, delete them
- **Packs:** create an empty pack, rename it, or empty it
- Uploads are read back from the Tracks and checked against what was sent
- Nothing leaves your device. It all runs in the browser.

## Please read this first

- It's **unofficial**, not from Novation
- I've only tested it on **one Tracks, firmware 4486**
- The messages were worked out by watching Components over USB, so a bug could overwrite or delete things. **Back up first.**
- Projects are saved as raw files, **not MIDI**, so you can't open them in a DAW
- Overwriting a project, and emptying a pack that holds synth patches, are untested
- An emptied pack stays in the list. I found no way to remove it.
- iPhone/iPad browsers can't do this (no WebMIDI). Use Chrome on Android or a computer.
- The code was written with an AI assistant and I tested it against my own Tracks

## Thanks

This builds on the unofficial Circuit Tracks sysex document and on ZuluPro's [companion](https://github.com/ZuluPro/companion) repo, which showed how sample download works.

Please tell me what breaks, especially on other firmware. Issues are open on GitHub.
