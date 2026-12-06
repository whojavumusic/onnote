# OnNote

A singing practice app for Mac, Windows and Linux. Give it a recording of a song: it separates the voice from the band, writes out the melody, and scrolls it past as notes while it listens to you sing. It tells you whether you are on the note, above it or below it, scores how much of the song you held in tune, keeps each singer's range, and ranks your songs by how well they sit in that range.

Everything runs on your own computer. The app opens in your web browser, but nothing is uploaded: the only thing it sends anywhere is a song's title, artist and length, to look up its lyrics.

## Download and start

1. Download `OnNote-<version>.zip` from the [Releases page](../../releases/latest) and unzip it anywhere (your Documents folder is fine).
2. Start it:
   - **Mac:** right-click `OnNote.command` and choose **Open**, then **Open** again. macOS asks this the first time because the file came from the internet. After that, a double-click is enough.
   - **Windows:** double-click `OnNote.bat`. If Windows shows "Windows protected your PC", choose **More info**, then **Run anyway**.
   - **Linux:** run `./run.sh` in a terminal.
3. The first start takes a few minutes and needs the internet. It sets up a private Python environment inside the OnNote folder (1 to 3 GB; nothing is installed elsewhere). If your computer has no Python 3.10 to 3.12, it offers to download a private copy into the same folder.
4. OnNote opens in your browser at http://127.0.0.1:8766. Keep the black terminal window open while you sing; close it to stop the app.

Use Chrome, Edge, Brave or Safari, allow the microphone when the browser asks, and **wear headphones**: if the microphone hears the song, it cannot tell your voice from the singer's.

The first song you analyse also downloads the 80 MB voice-separation model. After that, OnNote works offline (apart from lyrics).

### How fast is it?

Analysing a song (separating the voice and writing out the melody) takes about a minute on an Apple-silicon Mac or a PC with an NVIDIA graphics card. On other computers it uses the processor only and takes several minutes per song. Singing along is instant on any computer.

## Using it

1. **Library:** drag audio files onto the window, or use *Add songs* / *Add a folder*. MP3, M4A, FLAC, WAV and most other formats work. Use recordings you own; a song with a clear lead vocal works best.
2. **Practice:** press space. The roll shows the melody as notes on one octave of tall rows, with a sol-fa ladder (do re mi) on the left; your voice is the line drawn over it. A note fills with colour for exactly the part you hold in tune. Arrow keys move by phrase, `L` repeats a phrase.
3. **Fit to my range:** one press moves the song to the key where its melody sits best in your range. Press again to go back to the original key.
4. **Key:** moves the music and the notes up or down a semitone at a time.
5. **Guide vocal and Backing:** the guide vocal (the original singer) is off by default, so you sing over the band alone. Raise it to hear how the line goes.
6. **Voice:** run the range test, or set your range by hand. Add other singers here; they share the songs but keep their own range and history.
7. **Discover:** your analysed songs ranked by how well they fit your voice, with the key that fits best.

### How a take is judged

- **Any octave counts.** Singing the right note an octave lower or higher than the recording is fine.
- **Coming in a little late is forgiven.** A note sung for its full length up to a quarter of a second behind the music still counts in full.
- **Timing correction.** If a whole take runs consistently behind the music, the result page offers to correct for it. Most of that delay is usually the microphone and headphones, especially Bluetooth ones. It can be changed under Settings.
- **How close counts as in tune** (Relaxed, Normal, Strict) is under Settings.

### Lyrics

The first time a song is opened, OnNote looks up its lyrics on [LRCLIB](https://lrclib.net), a free, open lyrics database. When lyrics timed to the same recording exist, the current line is shown under the roll and follows the song; otherwise the words scroll along at the pace of the singing.

Lyrics are searched by the song's title and artist, so name your songs properly (the menu next to each song, or the file's own tags). You can also paste lyrics yourself from the menu at the right of the lyrics strip. A `.lrc` file with the same name as an audio file is used automatically when a folder is added.

## Your data

Songs, separated tracks, ranges and practice history are kept in:

- **Mac:** `~/Library/Application Support/OnNote`
- **Windows:** `%APPDATA%\OnNote`
- **Linux:** `~/.local/share/OnNote`

Deleting the OnNote folder you unzipped removes the app; your songs stay in the folder above until you delete it too.

## Troubleshooting

- **The setup stopped with an error.** Check the internet connection and start OnNote again; it picks up where it failed.
- **The page says OnNote is not running.** The terminal window was closed. Start OnNote again.
- **The microphone meter does not move.** Allow the microphone for 127.0.0.1 in the browser (the icon at the left of the address bar), and choose the right microphone under Settings.
- **My voice line is drawn late against the notes.** Use wired headphones, or raise *Timing correction* under Settings (Bluetooth headphones usually need +150 to +250 ms).
- **Port 8766 is taken by something else.** Start OnNote with another port: `ONNOTE_PORT=8800 ./run.sh` on Mac and Linux, or `set ONNOTE_PORT=8800` then `OnNote.bat` in a Windows command prompt.

## How it works

```
audio file ─ ffmpeg ─▶ Demucs (htdemucs) ─▶ vocals ─▶ CREPE pitch ─▶ note segmentation ─▶ melody.json + melody.mid
                              │                                              │
                              └▶ backing ─▶ key and tuning detection         └▶ range, fit to each singer
```

| Stage | Where | Notes |
| --- | --- | --- |
| Vocal extraction | `onnote/separate.py` | Demucs `htdemucs` on the GPU when there is one (NVIDIA or Apple), in 30 s blocks so memory stays near 1.2 GB |
| Melody | `onnote/melody.py` | CREPE (tiny) pitch every 10 ms, a Viterbi pass that turns the contour into semitone notes, and a spectral check that corrects notes tracked an octave off |
| Key, tuning | `onnote/keydetect.py` | chroma of the backing plus the melody's pitch classes against key profiles; songs not tuned to A440 are tracked on their own grid |
| Range and fit | `onnote/music.py`, `onnote/suggest.py` | seconds per note, compared with a singer's comfortable and full range, in every key |
| Key change | `onnote/pipeline.py` | stems re-rendered with Rubber Band (pedalboard), cached per key |
| Lyrics | `onnote/lyrics.py` | LRCLIB lookup; timed lyrics are used only when the matched recording has the same length |
| Server | `onnote/server.py` | FastAPI on 127.0.0.1 only; refuses requests from other sites |
| Live pitch | `onnote/static/js/pitch.js`, `mic.js` | YIN on a 64 ms window in the browser, with call processing turned off |
| Scoring | `onnote/static/js/scoring.js` | per note, in 20 ms cells; a note held in tune for 85% of its length scores full marks |

The interface is plain HTML, CSS and JavaScript with no build step.

## Development

```
./run.sh                                     # sets up .venv on the first run (OnNote.bat on Windows)
.venv/bin/python -m pip install pytest
.venv/bin/python -m pytest tests             # analysis, API, lyrics (the separation model is stubbed: no download)
node --test tests/js/frontend.test.mjs       # pitch detection, scoring, music theory
./package.sh                                 # builds dist/OnNote-<version>.zip
```

The tests run on Mac, Windows and Linux on every push (see `.github/workflows/tests.yml`). Publishing a GitHub release (a `v*` tag) builds the zip and attaches it to the release.

## Known limits

- The melody is the lead vocal as one line. Harmonies are ignored, and songs with dense backing vocals, heavy effects or rap give a rougher melody.
- Scoring judges pitch only, not the words.
- Tested by hand on Apple-silicon Macs. Windows and Linux are tested by the automated checks (setup and the test suite), not yet by hand with a microphone.

## Licence

GPL-3.0. See [LICENSE](LICENSE). OnNote installs PyTorch, Demucs, torchcrepe and pedalboard (which includes Rubber Band) when it first starts; each keeps its own licence. The Rubik font is under the SIL Open Font License (`onnote/static/fonts/LICENSE.txt`).
