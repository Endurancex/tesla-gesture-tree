// 圣诞歌曲数据(纯数据 + 纯函数,不依赖浏览器,可在 node 下单测)。
// 全部为公共领域传统曲目,旋律/和声由音符数据手写,不含任何音频文件。
// 旋律记法:小节以 "|" 分隔,音符 "音名八度:拍数",休止 "r:拍数";以拍(四分音符)为单位。
// 若 pickup>0,则第一个小节段是弱起(长度 = pickup 拍),其余每小节 = beatsPerBar 拍。
// chords:每小节一项,字符串内用空格分隔多个和弦(均分该小节)。
export const CHORDS = {
  // bass:低音(MIDI);tones:柔和拨奏的三和弦音(MIDI)
  C: { bass: 48, tones: [60, 64, 67] },
  F: { bass: 41, tones: [57, 60, 65] },
  G: { bass: 43, tones: [55, 59, 62] },
  D: { bass: 50, tones: [57, 62, 66] },
};

export const CAROLS = [
  {
    id: "jingle-bells",
    title: "Jingle Bells",
    // James Lord Pierpont,1857 年出版,作者 1893 年去世,公共领域
    composer: "J. L. Pierpont (1857)",
    bpm: 140,
    beatsPerBar: 4,
    pickup: 0,
    bells: true,
    melody: [
      "E5:1 E5:1 E5:2",
      "E5:1 E5:1 E5:2",
      "E5:1 G5:1 C5:1.5 D5:.5",
      "E5:4",
      "F5:1 F5:1 F5:1.5 F5:.5",
      "F5:1 E5:1 E5:1 E5:.5 E5:.5",
      "E5:1 D5:1 D5:1 E5:1",
      "D5:2 G5:2",
      "E5:1 E5:1 E5:2",
      "E5:1 E5:1 E5:2",
      "E5:1 G5:1 C5:1.5 D5:.5",
      "E5:4",
      "F5:1 F5:1 F5:1.5 F5:.5",
      "F5:1 E5:1 E5:1 E5:.5 E5:.5",
      "G5:1 G5:1 F5:1 D5:1",
      "C5:4",
    ].join(" | "),
    chords: ["C", "C", "C", "C", "F", "F C", "C G", "G", "C", "C", "C", "C", "F", "F C", "G", "C"],
  },
  {
    id: "we-wish-you",
    title: "We Wish You a Merry Christmas",
    // 英格兰西部传统颂歌(16 世纪起),编曲者 Arthur Warrell 1935 版本的旋律已属传统,公共领域
    composer: "Traditional (English, 16th c.)",
    bpm: 126,
    beatsPerBar: 3,
    pickup: 1,
    bells: false,
    melody: [
      "D4:1",
      "G4:1 G4:.5 A4:.5 G4:.5 F#4:.5",
      "E4:1 E4:1 E4:1",
      "A4:1 A4:.5 B4:.5 A4:.5 G4:.5",
      "F#4:1 D4:1 D4:1",
      "B4:1 B4:.5 C5:.5 B4:.5 A4:.5",
      "G4:1 E4:1 D4:.5 D4:.5",
      "E4:1 A4:1 F#4:1",
      "G4:3",
    ].join(" | "),
    chords: ["G", "C", "D", "D", "G", "C", "D", "G"],
  },
  {
    id: "deck-the-halls",
    title: "Deck the Halls",
    // 威尔士传统曲调 Nos Galan(16 世纪),英文歌词 1862,公共领域
    composer: "Traditional (Welsh, 16th c.)",
    bpm: 132,
    beatsPerBar: 4,
    pickup: 0,
    bells: false,
    melody: [
      "G4:1.5 F4:.5 E4:1 D4:1",
      "C4:1 D4:1 E4:1 C4:1",
      "D4:.5 E4:.5 F4:.5 D4:.5 E4:1.5 D4:.5",
      "C4:1 D4:1 G3:2",
      "G4:1.5 F4:.5 E4:1 D4:1",
      "C4:1 D4:1 E4:1 C4:1",
      "D4:.5 E4:.5 F4:.5 D4:.5 E4:1.5 D4:.5",
      "C4:1 B3:1 C4:2",
    ].join(" | "),
    chords: ["C", "C", "G", "C G", "C", "C", "G", "G C"],
  },
];

const SEMI = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

// "F#4" -> 66;休止 "r" -> null;非法返回 NaN
export function noteToMidi(name) {
  if (name === "r") return null;
  const m = /^([A-G])([#b]?)(-?\d)$/.exec(name);
  if (!m) return NaN;
  return (Number(m[3]) + 1) * 12 + SEMI[m[1]] + (m[2] === "#" ? 1 : m[2] === "b" ? -1 : 0);
}

// 把一个小节段 "E5:1 G5:.5" 解析成 [{midi,d}]
export function parseBar(str) {
  return str
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((tok) => {
      const [n, d] = tok.split(":");
      return { midi: noteToMidi(n), d: Number(d) };
    });
}

// 展开为可调度的事件(单位:拍)。t 从歌曲开头(含弱起)算起。
export function buildSong(song) {
  const barStrs = song.melody.split("|");
  const bars = barStrs.map(parseBar);
  const notes = [];
  const barLens = [];
  let t = 0;
  for (const bar of bars) {
    let len = 0;
    for (const n of bar) {
      if (n.midi !== null) notes.push({ t: t + len, d: n.d, midi: n.midi });
      len += n.d;
    }
    barLens.push(len);
    t += len;
  }
  const chords = [];
  const bpb = song.beatsPerBar;
  song.chords.forEach((str, i) => {
    const names = str.trim().split(/\s+/);
    const seg = bpb / names.length;
    names.forEach((name, k) => chords.push({ t: song.pickup + i * bpb + k * seg, d: seg, name, ...CHORDS[name] }));
  });
  return { ...song, notes, chordSegs: chords, barLens, totalBeats: t, bars: song.chords.length };
}

export const BUILT = CAROLS.map(buildSong);
