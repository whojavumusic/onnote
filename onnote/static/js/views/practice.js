// Practice: the roll, the live pitch, the transport, and the result of a take.

import { api, prefs } from '../api.js';
import { clear, h, icon, slider, toast } from '../dom.js';
import { lineAt, nextWords, sungShare, toText } from '../lyrics.js';
import { Mic } from '../mic.js';
import { StemPlayer } from '../player.js';
import { drawSeek, Roll } from '../roll.js';
import { Take } from '../scoring.js';
import { degreeIndex, degreeLabel, describeShift, formatTime, keyName, phrases, pitchName, shiftKey, splitShift } from '../theory.js';
import { cover, errorPage, menu } from '../widgets.js';

export async function mount(root, app, params) {
  const id = params[0] || app.lastPracticed;
  if (!id) return picker(root, app);

  let song, melody;
  try {
    [song, melody] = await Promise.all([api.get(`/api/songs/${id}`), api.get(`/api/songs/${id}/melody`)]);
  } catch (err) {
    root.append(errorPage(err.status === 404 ? 'That song is not ready to sing yet.' : err.message));
    return;
  }
  if (!song.analysis?.has_melody) {
    root.append(errorPage(`No sung melody was found in “${song.title}”, so there is nothing to sing against.`));
    return;
  }
  app.lastPracticed = id;

  // ------------------------------------------------------------ state
  const ctx = new AudioContext({ latencyHint: 'interactive' });
  const mic = new Mic(ctx);
  const player = new StemPlayer(ctx);
  let semis = 0;                  // key change applied to the audio and the notes
  let notes = [], key = null, take = null, phraseList = [];
  let loop = null;
  let live = { midi: null, target: null, inTune: false, err: null };
  let lastMicAt = 0, micLevel = 0;
  let busy = false, finished = false, destroyed = false;
  let raf = 0, lastUi = 0;

  // "Fit to my range" goes to the key where the melody sits best in the singer's current range.
  // Only the key moves: which octave to sing in is the singer's own choice, and any octave counts.
  const ideal = { semis: splitShift(song.fit?.ideal?.shift ?? song.fit?.best.shift ?? 0).semis };
  const whose = app.state.profile.name === 'Me' ? 'my' : `${app.state.profile.name}'s`;

  // ------------------------------------------------------------ elements
  const canvas = h('canvas', { 'aria-label': 'Melody roll. Notes scroll from right to left; the line is your voice.' });
  const stageNote = h('div', { class: 'stage-note' });
  const rollWrap = h('div', { class: 'roll-wrap' }, canvas, stageNote);
  const roll = new Roll(canvas);

  const targetEl = h('div', { class: 'now-target' });
  const noteEl = h('div', { class: 'now-note silent', 'aria-hidden': 'true' });
  const dot = h('div', { class: 'gauge-dot' });
  const gaugeOk = h('div', { class: 'gauge-ok' });
  const hintEl = h('div', { class: 'hint', role: 'status' });
  const scoreEl = h('div', { class: 'now-score' });
  const now = h('aside', { class: 'now', 'aria-label': 'Your pitch now' },
    targetEl, noteEl,
    h('div', { class: 'gauge' }, h('div', { class: 'gauge-bar', 'aria-hidden': 'true' }, gaugeOk, h('div', { class: 'gauge-mid' }), dot), hintEl),
    scoreEl);
  const stage = h('div', { class: 'p-stage' }, rollWrap, now);

  const keyOut = h('output', {});
  const keyDown = h('button', { type: 'button', 'aria-label': 'Key down a semitone', onclick: () => setKey(semis - 1) }, icon('minus'));
  const keyUp = h('button', { type: 'button', 'aria-label': 'Key up a semitone', onclick: () => setKey(semis + 1) }, icon('plus'));
  const keyChip = h('span', { class: 'chip' });
  const fitBtn = h('button', { class: 'btn', type: 'button', 'aria-pressed': 'false', onclick: () => fitToRange() }, `Fit to ${whose} range`);
  const top = h('header', { class: 'p-top' },
    h('a', { class: 'btn quiet icon-only', href: '#/library', 'aria-label': 'Back to the library' }, icon('back')),
    h('div', { class: 'song-cell' }, cover(song),
      h('div', {}, h('div', { class: 't' }, song.title), h('div', { class: 'a' }, song.artist || 'Unknown artist'))),
    keyChip,
    fitBtn,
    h('div', { class: 'ctl' }, h('span', {}, 'Key'), h('div', { class: 'stepper' }, keyDown, keyOut, keyUp)),
  );

  const playBtn = h('button', { class: 'play', type: 'button', 'aria-label': 'Play', disabled: true, onclick: () => toggle() }, icon('play'));
  const timeEl = h('div', { class: 'time' }, '0:00 / 0:00');
  const seekCanvas = h('canvas', {});
  const seekEl = h('div', { class: 'seek', role: 'slider', tabindex: '0', 'aria-label': 'Position in the song', 'aria-valuemin': 0 }, seekCanvas);
  const loopBtn = h('button', { class: 'btn icon-only', type: 'button', 'aria-label': 'Repeat this phrase', 'aria-pressed': 'false', title: 'Repeat this phrase (L)', onclick: () => toggleLoop() }, icon('loop'));
  const vocalSlider = slider({ min: 0, max: 100, value: Math.round(prefs.vocal * 100), 'aria-label': 'Guide vocal level' }, (v) => { prefs.set('vocal', v / 100); player.setVocal(v / 100); });
  const backingSlider = slider({ min: 0, max: 100, value: Math.round(prefs.backing * 100), 'aria-label': 'Backing level' }, (v) => { prefs.set('backing', v / 100); player.setBacking(v / 100); });
  const meterFill = h('i', {});
  const bottom = h('footer', { class: 'p-bottom' },
    playBtn, timeEl, seekEl,
    h('div', { class: 'phrase-ctl' },
      h('button', { class: 'btn icon-only', type: 'button', 'aria-label': 'Previous phrase', title: 'Previous phrase (left arrow)', onclick: () => jumpPhrase(-1) }, icon('prev')),
      loopBtn,
      h('button', { class: 'btn icon-only', type: 'button', 'aria-label': 'Next phrase', title: 'Next phrase (right arrow)', onclick: () => jumpPhrase(1) }, icon('next'))),
    h('div', { class: 'levels' },
      h('span', {}, 'Guide vocal'), vocalSlider,
      h('span', {}, 'Backing'), backingSlider,
      h('span', {}, 'Microphone'), h('div', { class: 'meter', 'aria-hidden': 'true' }, meterFill)));

  const lyNow = h('p', { class: 'ly-now' });
  const lyNext = h('p', { class: 'ly-next' });
  const lyBody = h('div', { class: 'ly-body' });
  const lyTools = h('div', { class: 'ly-tools' });
  const lyricsEl = h('section', { class: 'lyrics', 'aria-label': 'Lyrics' }, lyBody, lyTools);

  const view = h('div', { class: 'practice' }, top, stage, lyricsEl, bottom);
  root.append(view);

  // ------------------------------------------------------------ lyrics
  let lyrics = null;              // null until the server has answered
  let lyShown = -2;               // index of the timed line on screen
  let lyScroll = null, lyHandsOff = 0;
  const share = sungShare(melody.notes);

  function renderLyrics() {
    clear(lyBody); clear(lyTools);
    lyShown = -2;
    lyScroll = null;
    const state = !prefs.lyrics ? 'hidden' : !lyrics ? 'loading' : lyrics.status;
    lyricsEl.dataset.state = state;
    if (state === 'hidden') {
      lyTools.append(h('button', { class: 'btn quiet small', type: 'button', onclick: () => { prefs.set('lyrics', true); renderLyrics(); } }, 'Show lyrics'));
      return;
    }
    if (state === 'loading') {
      lyBody.append(h('p', { class: 'ly-msg' }, 'Looking for lyrics…'));
      return;
    }
    if (state === 'synced') {
      lyBody.append(lyNow, lyNext);
    } else if (state === 'plain') {
      lyScroll = h('div', { class: 'ly-scroll', tabindex: '0', 'aria-label': 'Lyrics, not timed to this recording' },
        lyrics.lines.map((l) => h('p', {}, l.text || '\u00a0')));
      const hold = () => { lyHandsOff = performance.now() + 6000; };  // let the singer scroll by hand
      for (const ev of ['wheel', 'pointerdown', 'keydown', 'touchstart']) lyScroll.addEventListener(ev, hold, { passive: true });
      lyBody.append(lyScroll);
      lyTools.append(h('span', { class: 'small muted', title: 'The words were found, but without times that match this recording, so they scroll at the pace of the singing instead of line by line.' }, 'Not timed'));
    } else {
      lyBody.append(h('p', { class: 'ly-msg' }, lyrics.error
        || (lyrics.instrumental ? 'This song is listed as an instrumental, so it has no lyrics.' : `No lyrics were found for “${song.title}”.`)));
      lyTools.append(h('button', { class: 'btn small', type: 'button', onclick: () => pasteLyrics() }, 'Paste lyrics'));
    }
    const m = menu('Lyrics options', [
      state === 'synced' && { label: 'Lyrics a quarter second earlier', onClick: () => nudgeLyrics(-250) },
      state === 'synced' && { label: 'Lyrics a quarter second later', onClick: () => nudgeLyrics(250) },
      { label: 'Look them up again', onClick: () => lookUpLyrics() },
      { label: state === 'none' ? 'Paste lyrics' : 'Edit or paste lyrics', onClick: () => pasteLyrics() },
      { label: 'Hide lyrics', onClick: () => { prefs.set('lyrics', false); renderLyrics(); } },
    ]);
    m.classList.add('up');
    lyTools.append(m);
  }

  function paintLyrics(t) {
    if (!lyrics || !prefs.lyrics) return;
    if (lyrics.status === 'synced') {
      const i = lineAt(lyrics.lines, t - lyrics.offset_ms / 1000);
      if (i === lyShown) return;
      lyShown = i;
      lyNow.textContent = i >= 0 ? lyrics.lines[i].text : '';
      lyNext.textContent = nextWords(lyrics.lines, i)?.text || '';
    } else if (lyScroll && performance.now() > lyHandsOff) {
      const room = lyScroll.scrollHeight - lyScroll.clientHeight;
      const top = Math.round(share(t) * room);
      if (Math.abs(lyScroll.scrollTop - top) > 1) lyScroll.scrollTop = top;
    }
  }

  async function loadLyrics() {
    try { lyrics = await api.get(`/api/songs/${id}/lyrics`); } catch (err) { lyrics = { status: 'none', lines: [], error: err.message }; }
    if (!destroyed) renderLyrics();
  }

  async function lookUpLyrics() {
    lyrics = null;
    renderLyrics();
    try {
      lyrics = await api.post(`/api/songs/${id}/lyrics/lookup`);
      if (lyrics.status === 'none' && !lyrics.error) toast(`Nothing found under “${song.title}”${song.artist ? ` by ${song.artist}` : ''}. Lyrics are searched by the song's title and artist.`);
    } catch (err) { lyrics = { status: 'none', lines: [], error: err.message }; }
    if (!destroyed) renderLyrics();
  }

  let lySave;
  function nudgeLyrics(ms) {
    const off = lyrics.offset_ms = Math.max(-10000, Math.min(10000, lyrics.offset_ms + ms));
    lyShown = -2;
    toast(off === 0 ? 'Lyrics are back at their original timing.' : `Lyrics now come ${Math.abs(off) / 1000} s ${off < 0 ? 'earlier' : 'later'} than their original timing.`);
    clearTimeout(lySave);
    lySave = setTimeout(() => api.patch(`/api/songs/${id}`, { lyrics_offset_ms: off }).catch(() => {}), 600);
  }

  function pasteLyrics() {
    const area = h('textarea', { rows: '14', 'aria-label': 'Lyrics', spellcheck: 'false', placeholder: 'One line of the song on each line' });
    area.value = toText(lyrics);
    const save = async (e) => {
      e.preventDefault();
      try {
        lyrics = await api.put(`/api/songs/${id}/lyrics`, { text: area.value });
        dlg.close();
        renderLyrics();
      } catch (err) { toast(err.message); }
    };
    const dlg = h('dialog', { class: 'dialog', 'aria-labelledby': 'ly-dlg-title' },
      h('form', { onsubmit: save },
        h('h2', { id: 'ly-dlg-title' }, `Lyrics for “${song.title}”`),
        h('p', { class: 'muted' }, 'Plain words scroll at the pace of the singing. Lines that start with a time, such as [01:12.50], follow the song line by line (the .lrc format). Leave it empty to remove the lyrics.'),
        area,
        h('div', { class: 'dialog-actions' },
          h('button', { class: 'btn', type: 'button', onclick: () => dlg.close() }, 'Cancel'),
          h('button', { class: 'btn primary', type: 'submit' }, 'Use these lyrics'))));
    dlg.addEventListener('close', () => dlg.remove());
    view.append(dlg);
    dlg.showModal();
  }

  // ------------------------------------------------------------ building the take
  function rebuild() {
    notes = melody.notes.map((n) => ({ s: n.s, e: n.e, p: n.p + semis }));
    key = shiftKey(song.analysis.key, semis);
    take = new Take(notes, { tolCents: prefs.tolCents });
    phraseList = phrases(notes);
    loop = null;
    loopBtn.setAttribute('aria-pressed', 'false');
    roll.setSong(notes, key, prefs.labels, { tolCents: prefs.tolCents });
    live = { midi: null, target: null, inTune: false, err: null };
    gaugeOk.style.setProperty('--tol', `${Math.round((prefs.tolCents / 150) * 92)}%`);

    clear(keyChip).append(keyName(key.tonic, key.mode));
    keyChip.title = semis ? `Originally ${song.analysis.key.name}` : 'Detected from the recording';
    keyOut.textContent = semis === 0 ? 'Original' : `${semis > 0 ? '+' : '−'}${Math.abs(semis)}`;
    keyDown.disabled = semis <= -6;
    keyUp.disabled = semis >= 6;
    const fitted = semis === ideal.semis;
    fitBtn.setAttribute('aria-pressed', String(fitted));
    fitBtn.textContent = fitted ? `Fitted to ${whose} range` : `Fit to ${whose} range`;
    fitBtn.title = ideal.semis === 0
      ? 'This song already sits in this range in its original key'
      : fitted ? 'Press again to go back to the original key' : `Moves the song ${describeShift(ideal.semis, 0)}`;
    seekEl.setAttribute('aria-valuemax', Math.round(player.duration || song.duration));
    notices();
  }

  function notices() {
    clear(stageNote);
    const best = song.fit?.best;
    if (best && best.shift !== 0 && ideal.semis !== 0 && semis !== ideal.semis) {
      stageNote.append(h('div', { class: 'notice plain' },
        h('p', {}, `This song sits better in ${app.state.profile.name === 'Me' ? 'your' : `${app.state.profile.name}'s`} range ${describeShift(ideal.semis, 0)}.`),
        h('button', { class: 'btn small', type: 'button', onclick: () => fitToRange() }, `Fit to ${whose} range`)));
    }
    if (micError) stageNote.append(h('div', { class: 'notice' }, icon('warn'), h('p', {}, micError)));
  }
  let micError = '';

  // ------------------------------------------------------------ playback
  async function toggle() {
    if (busy || !player.duration) return;
    if (finished) return again();
    if (player.playing) { player.pause(); return paint(); }
    if (!mic.running && !micError) {
      try {
        if (ctx.state !== 'running') await ctx.resume();
        await mic.start(prefs.micId);
      } catch (err) { micError = `${err.message} The song will play, but nothing can be scored.`; notices(); }
    }
    try { await player.play(); } catch (err) { toast(err.message); }
    paint();
  }

  let shownPlaying = false;
  function paint() {
    const playing = shownPlaying = player.playing;
    clear(playBtn).append(icon(playing ? 'pause' : 'play'));
    playBtn.setAttribute('aria-label', playing ? 'Pause' : 'Play');
  }

  async function seekTo(t) {
    roll.clearLive();
    await player.seek(Math.max(0, Math.min((player.duration || 0) - 0.1, t)));
  }

  function currentPhrase(t) {
    let i = phraseList.findIndex((p) => t < p.e);
    if (i < 0) i = phraseList.length - 1;
    return i;
  }

  function jumpPhrase(dir) {
    if (!phraseList.length) return;
    const t = player.position();
    let i = currentPhrase(t);
    // "previous" restarts the phrase you are in unless you have only just entered it
    if (dir < 0) i = t - phraseList[i].s > 1.5 ? i : Math.max(0, i - 1);
    else i = t < phraseList[i].s ? i : Math.min(phraseList.length - 1, i + 1);
    if (loop) setLoop(phraseList[i]);
    seekTo(phraseList[i].s - 1.2);
  }

  function setLoop(p) {
    loop = p;
    loopBtn.setAttribute('aria-pressed', String(!!p));
  }

  function toggleLoop() {
    if (loop) return setLoop(null);
    if (phraseList.length) setLoop(phraseList[currentPhrase(player.position())]);
  }

  async function withBusy(message, fn) {
    busy = true;
    playBtn.disabled = true;
    hintEl.textContent = message;
    try { await fn(); } catch (err) { toast(err.message); } finally {
      busy = false;
      playBtn.disabled = !player.duration;
      paint();
    }
  }

  async function setKey(next) {
    next = Math.max(-6, Math.min(6, next));
    if (next === semis || busy) return;
    const at = player.position();
    player.pause();
    await withBusy(next === 0 ? 'Loading…' : 'Rendering this key. A few seconds the first time.', async () => {
      if (next !== 0) await api.post(`/api/songs/${id}/shift`, { semitones: next });
      await player.load(id, next);
      semis = next;
      await player.seek(at);
      rebuild();
    });
  }

  /** Move the song to where it sits best in the singer's range; pressed again, back to the original. */
  async function fitToRange() {
    if (busy) return;
    const fitted = semis === ideal.semis;
    if (ideal.semis === 0) {
      return toast('This song already sits in this range in its original key.');
    }
    const target = fitted ? { semis: 0 } : ideal;
    await setKey(target.semis);
    if (semis === target.semis) toast(fitted ? 'Back in the original key.' : `Moved ${describeShift(target.semis, 0)} to fit ${whose} range.`);
  }

  // ------------------------------------------------------------ microphone
  mic.onPitch = ({ t, midi, rms }) => {
    lastMicAt = performance.now();
    micLevel = Math.max(rms, micLevel * 0.85);
    if (!player.playing || finished) {
      live = { midi, target: null, inTune: false, err: null };
      return;
    }
    // The frame was sung one input delay ago, to the sound heard at that moment.
    const ts = player.position(t - mic.inputLatency - prefs.offsetMs / 1000);
    const judged = take.add(ts, midi);
    roll.pushLive(ts, midi);
    const at = take.targetAt(ts);
    live = {
      midi,
      target: judged ? notes[judged.index] : (at?.active ? at.note : null),
      inTune: !!judged?.inTune,
      err: judged ? judged.err : null,
    };
  };

  // ------------------------------------------------------------ drawing
  function frame() {
    if (destroyed) return;
    raf = requestAnimationFrame(frame);
    if (finished) return;
    player.tick();
    if (player.playing !== shownPlaying) paint();
    const t = player.position();
    if (loop && player.playing && t > loop.e + 0.25) {
      take.clearRange(loop.s - 0.05, loop.e + 0.05);
      seekTo(loop.s - 1.2);
    }
    const nowMs = performance.now();
    if (nowMs - lastMicAt > 200) live = { midi: null, target: null, inTune: false, err: null };
    roll.draw(t, take, live, loop);
    if (nowMs - lastUi > 70) { lastUi = nowMs; readouts(t); }
  }

  function readouts(t) {
    const dur = player.duration || song.duration;
    timeEl.textContent = `${formatTime(t)} / ${formatTime(dur)}`;
    seekEl.setAttribute('aria-valuenow', Math.round(t));
    seekEl.setAttribute('aria-valuetext', formatTime(t));
    drawSeek(seekCanvas, notes, dur, t, loop);
    meterFill.style.width = `${Math.min(100, Math.round(Math.sqrt(micLevel) * 220))}%`;
    paintLyrics(t);
    if (busy) return;

    // what to aim for
    const at = take.targetAt(t);
    clear(targetEl);
    if (at) {
      const wait = at.note.s - t;
      if (at.active || wait < 1.5) {
        const d = degreeIndex(at.note.p, key);
        targetEl.append('Aim for', h('span', { class: 'deg', dataset: { d } }, degreeLabel(at.note.p, key, prefs.labels) || pitchName(at.note.p, key)), h('b', {}, pitchName(at.note.p, key)));
      } else {
        targetEl.append(`Next note in ${Math.ceil(wait)} s`);
      }
    }

    // what is being sung
    const sung = live.midi !== null;
    noteEl.textContent = sung ? pitchName(live.midi, key) : '';
    noteEl.classList.toggle('silent', !sung);
    const judged = sung && live.err !== null;
    dot.classList.toggle('on', judged);
    if (judged) dot.style.top = `${50 - (Math.max(-1.5, Math.min(1.5, live.err)) / 1.5) * 46}%`;

    clear(hintEl);
    hintEl.classList.remove('good');
    if (!player.playing) {
      hintEl.append(t > 0.5 ? 'Paused' : 'Press space to start');
    } else if (!mic.running) {
      hintEl.append('Microphone off');
    } else if (judged && live.inTune) {
      hintEl.classList.add('good');
      hintEl.append(icon('check'), 'On the note');
    } else if (judged) {
      const far = Math.abs(live.err);
      const word = far < 1 ? 'A little ' : far > 4 ? 'Much ' : '';
      const dir = live.err < 0 ? 'higher' : 'lower';
      hintEl.append(icon(live.err < 0 ? 'up' : 'down'), word ? `${word}${dir}` : dir[0].toUpperCase() + dir.slice(1));
    } else if (at?.active) {
      hintEl.append('Sing');
    }

    const sum = take.summary(t);
    clear(scoreEl);
    if (sum.notesTotal > 0) {
      scoreEl.append(h('b', {}, `${Math.round(sum.score)}%`), h('span', { class: 'muted' }, 'held in tune so far'),
        h('div', { style: { marginTop: '10px' } }, h('button', { class: 'btn small', type: 'button', onclick: () => finish() }, 'End the take')));
    } else {
      scoreEl.append(h('span', { class: 'muted small' }, 'Space plays and pauses. Arrow keys move by phrase. L repeats a phrase.'));
    }
  }

  // ------------------------------------------------------------ the result
  async function finish() {
    if (finished) return;
    player.pause();
    paint();
    const until = Math.max(take.reached, player.position());
    const sum = take.summary(until, (n) => degreeIndex(n.p, key));
    const sang = take.cells.some((c) => c.some((v) => v > 0));
    finished = true;
    let saved = null;
    if (sang && sum.notesTotal >= 3) {
      try {
        saved = await api.post('/api/sessions', {
          song_id: id, score: Math.round(sum.score * 10) / 10, notes_hit: sum.notesHit, notes_total: sum.notesTotal,
          mean_cents: Math.round(sum.meanCents), semis, octave: 0, source: player.kind, seconds: Math.round(sum.seconds),
          by_pitch: Object.fromEntries(Object.entries(sum.byPitch).map(([m, v]) => [m, { total: +v.total.toFixed(2), hit: +v.hit.toFixed(2) }])),
        });
        app.refreshSongs().catch(() => {});
      } catch (err) { toast(`This take could not be saved: ${err.message}`); }
    }
    showResult(sum, until, sang, saved);
  }

  function showResult(sum, until, sang, saved) {
    const weak = take.phraseScores(phraseList, until).filter((p) => p.score < 85).sort((a, b) => a.score - b.score).slice(0, 4);
    const head = sang
      ? h('h1', {}, 'You held ', h('b', {}, `${Math.round(sum.score)}%`), ` of ${sum.notesTotal === notes.length ? '' : 'this part of '}“${song.title}” in tune.`)
      : h('h1', {}, 'No singing was picked up in this take.');
    const best = song.practice?.best;
    const facts = h('dl', { class: 'kv' },
      h('dt', {}, 'Notes held'), h('dd', {}, `${sum.notesHit} of ${sum.notesTotal}`),
      h('dt', {}, 'Tuning'), h('dd', {}, Math.abs(sum.meanCents) < 8 ? 'Centred' : `${Math.round(Math.abs(sum.meanCents))} cents ${sum.meanCents < 0 ? 'flat' : 'sharp'} on average`),
      h('dt', {}, 'Key'), h('dd', {}, `${keyName(key.tonic, key.mode)} (${describeShift(semis, 0)})`),
      best !== undefined && h('dt', {}, 'Your best before this'), best !== undefined && h('dd', {}, `${Math.round(best)}%`));

    const degrees = Object.entries(sum.byDegree).filter(([d]) => Number(d) >= 0).sort((a, b) => a[0] - b[0]);
    const bars = h('div', { class: 'bars' }, degrees.map(([d, v]) => {
      const pct = Math.round((100 * v.got) / v.total);
      const sample = notes.find((n) => degreeIndex(n.p, key) === Number(d));
      return h('div', { class: 'bar-row' },
        h('span', { class: 'deg', dataset: { d } }, degreeLabel(sample.p, key, prefs.labels)),
        h('div', { class: 'bar' }, h('i', { style: { width: `${pct}%`, background: `var(--d${Number(d) + 1})` } })),
        h('span', {}, `${pct}%`));
    }));

    const repeat = weak.length
      ? h('ul', { class: 'phrase-list' }, weak.map((p) => h('li', {},
          h('span', {}, `${formatTime(p.s)} to ${formatTime(p.e)}`, h('span', { class: 'muted' }, `  ${Math.round(p.score)}% held`)),
          h('button', { class: 'btn small', type: 'button', onclick: () => { again(false); setLoop(p); seekTo(p.s - 1.2).then(() => toggle()); } }, icon('loop'), 'Repeat it'))))
      : h('p', { class: 'muted' }, sang ? 'Every phrase you sang was at least 85% in tune.' : 'Check that the right microphone is chosen in Settings and that the meter moves when you sing.');

    // Sung consistently behind (or ahead of) the song: offer to line the judging up with it.
    const lag = sang ? take.timingOffset() : null;
    const lagMs = lag === null ? 0 : Math.round(lag * 1000);
    const corrected = Math.max(-150, Math.min(250, prefs.offsetMs + lagMs));
    const timing = lagMs !== 0 && corrected !== prefs.offsetMs && h('div', { class: 'notice plain', style: { marginTop: '20px', maxWidth: '1000px' } },
      h('p', {}, `Your notes arrived about ${Math.abs(lagMs)} ms ${lagMs > 0 ? 'after' : 'before'} the song's all through this take. Part of that is the delay of the microphone and headphones, which the app can cancel out.`),
      h('button', { class: 'btn small', type: 'button', onclick: (e) => {
        prefs.set('offsetMs', corrected);
        e.currentTarget.closest('.notice').replaceChildren(h('p', {}, 'Timing corrected for the next takes. It can be changed in Settings, How takes are judged.'));
      } }, `Correct the timing by ${Math.abs(lagMs)} ms`));

    const result = h('section', { class: 'take', 'aria-label': 'Result of this take' }, head, timing,
      !saved && sang && sum.notesTotal < 3 && h('p', { class: 'muted', style: { marginTop: '8px' } }, 'Too short to save: a take needs at least three notes.'),
      h('div', { class: 'take-grid' },
        h('div', {}, h('h2', {}, 'This take'), facts),
        sang && degrees.length > 0 && h('div', {}, h('h2', {}, 'By note of the scale'), bars),
        h('div', {}, h('h2', {}, 'Phrases to repeat'), repeat)),
      h('div', { class: 'take-actions' },
        h('button', { class: 'btn primary', type: 'button', onclick: () => again() }, 'Sing it again'),
        h('button', { class: 'btn', type: 'button', onclick: () => again(false) }, 'Back to the roll'),
        h('a', { class: 'btn quiet', href: '#/discover' }, 'Find the next song')));
    rollWrap.hidden = true;
    now.hidden = true;
    lyricsEl.hidden = true;
    stage.append(result);
    result.querySelector('.btn.primary').focus();
  }

  /** Leave the result. restart: begin a fresh take from the top. */
  async function again(restart = true) {
    stage.querySelector('.take')?.remove();
    rollWrap.hidden = false;
    now.hidden = false;
    lyricsEl.hidden = false;
    finished = false;
    roll.resize();
    if (restart) {
      rebuild();
      await seekTo(0);
      await toggle();
    }
  }

  // ------------------------------------------------------------ input
  function seekFromEvent(e) {
    const r = seekEl.getBoundingClientRect();
    seekTo(((e.clientX - r.left) / r.width) * (player.duration || song.duration));
  }
  seekEl.addEventListener('pointerdown', (e) => {
    seekEl.setPointerCapture(e.pointerId);
    seekFromEvent(e);
    const move = (ev) => seekFromEvent(ev);
    seekEl.addEventListener('pointermove', move);
    seekEl.addEventListener('pointerup', () => seekEl.removeEventListener('pointermove', move), { once: true });
  });
  seekEl.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      e.stopPropagation();
      seekTo(player.position() + (e.key === 'ArrowLeft' ? -5 : 5));
    }
  });

  function onKey(e) {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.target.closest?.('input, select, textarea, button, a, dialog, [role="slider"], .ly-scroll')) return;
    if (e.key === ' ') { e.preventDefault(); toggle(); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); jumpPhrase(-1); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); jumpPhrase(1); }
    else if (e.key.toLowerCase() === 'l') toggleLoop();
    else if (e.key === 'Escape' && finished) again(false);
  }
  document.addEventListener('keydown', onKey);
  const resizer = new ResizeObserver(() => roll.resize());
  resizer.observe(rollWrap);

  // A read-only handle for the automated browser tests.
  window.__onnote = { get player() { return player; }, get notes() { return notes; }, get take() { return take; }, get live() { return live; }, get lyrics() { return lyrics; } };

  // ------------------------------------------------------------ go
  player.onEnded = () => finish();
  player.setVocal(prefs.vocal);
  player.setBacking(prefs.backing);
  rebuild();
  renderLyrics();
  loadLyrics();
  hintEl.textContent = 'Loading the song…';
  raf = requestAnimationFrame(frame);
  try {
    await player.load(id, 0);
    if (destroyed) return;
    playBtn.disabled = false;
    rebuild();
    playBtn.focus();
  } catch (err) {
    stageNote.append(h('div', { class: 'notice' }, icon('warn'), h('p', {}, err.message)));
  }

  return () => {
    destroyed = true;
    delete window.__onnote;
    cancelAnimationFrame(raf);
    document.removeEventListener('keydown', onKey);
    resizer.disconnect();
    clearTimeout(lySave);
    mic.stop();
    player.destroy();
    ctx.close().catch(() => {});
  };
}

/** Practice without a song chosen: offer the ones that are ready. */
function picker(root, app) {
  const ready = app.songs.filter((s) => s.status === 'done' && s.analysis?.has_melody);
  const page = h('div', { class: 'page' }, h('div', { class: 'page-head' }, h('h1', {}, 'Practice')));
  if (!ready.length) {
    page.append(h('div', { class: 'panel empty' },
      h('h2', {}, 'No song is ready to sing yet'),
      h('p', { class: 'muted' }, app.songs.length ? 'Your songs are still being analysed. They appear here as soon as they are done.' : 'Add a recording in the Library first.'),
      h('div', {}, h('a', { class: 'btn primary', href: '#/library' }, 'Go to the Library'))));
  } else {
    ready.sort((a, b) => (b.fit?.best.score ?? 0) - (a.fit?.best.score ?? 0));
    page.append(h('p', { class: 'muted', style: { marginBottom: '12px' } }, 'Pick a song. Best fit for your voice first.'),
      h('ul', { class: 'panel results', style: { padding: '4px 14px', margin: 0 } }, ready.map((s) => h('li', {},
        cover(s),
        h('div', {}, h('div', { style: { fontWeight: 600 } }, s.title), h('div', { class: 'small muted' }, `${s.artist || 'Unknown artist'} · ${s.analysis.key.name}`)),
        h('a', { class: 'btn small primary', href: `#/practice/${s.id}` }, 'Sing')))));
  }
  root.append(page);
}
