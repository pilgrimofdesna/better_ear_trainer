# Recorded notes

One Ogg Opus file per note, `<set>-<MIDI number>.ogg`, played by `../strings.ts` and built into the
page (`?inline`). About 1.7 MB in all. Made on 2026-12-23 from these recordings:

| set | what | source | licence |
|---|---|---|---|
| `cello` | solo cello, no vibrato, C2-C6 | Karoryfer / Bigcat cello, `sfzinstruments/karoryfer-bigcat.cello`, `Samples/sus/*_mf_d.wav`. Its file names are one octave below the real pitch | CC0 1.0 |
| `violin` | solo violin, hardly any vibrato (measured), G3-A#5 | University of Iowa Musical Instrument Samples, violin 2012, arco mf, mono | "may be downloaded and used for any projects, without restrictions" |
| `vibrato` | solo violin with vibrato, G3-A5 | VS Chamber Orchestra 2 Community Edition, `sgossner/VSCO-2-CE`, `Strings/Solo Violin/Arco Vib`, f | CC0 1.0 |
| `guitar` | classical guitar, fingers, E2-A#5 | Meta Open Sound, `facebookincubator/Meta-open-sound`, nylon guitar v1.0.1, layer `Vel01Finger` | CC0 1.0 |

What was done to each, so another note can be made the same way:

1. Mono, 48 kHz. High-pass (two second-order filters) at 0.6 of the pitch, at most 160 Hz; for the
   guitar at 0.55 of the pitch, because the body's thump drowned the quiet high notes.
2. The pitch was tracked every 10 ms and the note resampled along that curve, so its centre stays on
   the equal-tempered pitch (A = 440). The curve was smoothed over 0.12 s (0.3 s for `vibrato`, to
   keep the vibrato itself). The guitar got one constant correction. The sources were up to 26 cents
   off; the results average within 0.5 cents bowed, and 1.5 cents for the guitar.
3. Slow swells of the bow were evened out (at most 8 dB), slow starts trimmed to about 70 ms, and
   guitar notes that die too fast (G2, G3: resonances of the body) held up a little.
4. Same strength for all: RMS 0.14 over 0.15-1.2 s, for the guitar over the first 0.35 s.
5. `ffmpeg -af alimiter=limit=0.84:level=false:attack=1:release=30 -c:a libopus -b:a 64k -vbr on`.
