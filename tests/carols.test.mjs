import test from "node:test";
import assert from "node:assert/strict";
import { CAROLS, CHORDS, BUILT, noteToMidi, buildSong } from "../src/carols.js";

test("noteToMidi", () => {
  assert.equal(noteToMidi("C4"), 60);
  assert.equal(noteToMidi("A4"), 69);
  assert.equal(noteToMidi("F#4"), 66);
  assert.equal(noteToMidi("r"), null);
  assert.ok(Number.isNaN(noteToMidi("H9")));
});

test("每首歌:小节长度、总拍数、音域、和弦完整", () => {
  assert.ok(BUILT.length >= 3);
  for (const s of BUILT) {
    const off = s.pickup > 0 ? 1 : 0;
    assert.equal(s.barLens.length, s.bars + off, s.id);
    if (off) assert.equal(s.barLens[0], s.pickup, s.id + " 弱起");
    s.barLens.slice(off).forEach((l, i) => assert.equal(l, s.beatsPerBar, `${s.id} 第${i + 1}小节拍数`));
    assert.equal(s.totalBeats, s.pickup + s.bars * s.beatsPerBar, s.id);
    assert.equal(s.chords.length, s.bars, s.id);
    for (const n of s.notes) {
      assert.ok(Number.isInteger(n.midi) && n.midi >= 55 && n.midi <= 84, `${s.id} 音高 ${n.midi}`);
      assert.ok(n.d > 0 && (n.d * 4) % 1 === 0, s.id + " 时值为 1/16 音符整数倍");
    }
    for (const c of s.chordSegs) assert.ok(CHORDS[c.name], `${s.id} 未知和弦 ${c.name}`);
    assert.ok(s.bpm >= 60 && s.bpm <= 200);
    // 音符不重叠
    for (let i = 1; i < s.notes.length; i++) assert.ok(s.notes[i].t >= s.notes[i - 1].t + s.notes[i - 1].d - 1e-9);
  }
});

const intervals = (s, n) => {
  const m = s.notes.slice(0, n + 1).map((x) => x.midi);
  return m.slice(1).map((x, i) => x - m[i]);
};
const get = (id) => BUILT.find((s) => s.id === id);

test("Jingle Bells 开头 E E E E E E E G C D E 的音程", () => {
  const s = get("jingle-bells");
  assert.deepEqual(s.notes.slice(0, 11).map((x) => x.midi), [76, 76, 76, 76, 76, 76, 76, 79, 72, 74, 76]);
  assert.deepEqual(intervals(s, 10), [0, 0, 0, 0, 0, 0, 3, -7, 2, 2]);
  assert.equal(s.totalBeats, 64);
  assert.equal(s.notes.at(-1).midi, 72); // 结束于主音 C
});

test("We Wish You a Merry Christmas 开头 D G G A G F# E 的音程", () => {
  const s = get("we-wish-you");
  assert.deepEqual(s.notes.slice(0, 7).map((x) => x.midi), [62, 67, 67, 69, 67, 66, 64]);
  assert.equal(s.notes.at(-1).midi, 67); // 结束于主音 G
});

test("Deck the Halls 开头 G F E D C D E C 的音程", () => {
  const s = get("deck-the-halls");
  assert.deepEqual(s.notes.slice(0, 8).map((x) => x.midi), [67, 65, 64, 62, 60, 62, 64, 60]);
  assert.equal(s.notes.at(-1).midi, 60);
});

test("每首歌带必要的元数据", () => {
  for (const c of CAROLS) {
    assert.ok(c.id && c.title && c.composer && c.beatsPerBar > 0);
  }
  assert.equal(buildSong(CAROLS[0]).title, "Jingle Bells");
});
