// תמלול קובץ קול בעברית, מקומית במחשב, עם Node בלבד (בלי Python).
//
// שימוש:
//   node transcribe.js "C:\path\to\file.ogg"
//
// אופציונלי: מודל אחר (ברירת מחדל: whisper-medium, מאוזן בין דיוק למהירות)
//   set MODEL=Xenova/whisper-small   (מהיר יותר, פחות מדויק בעברית)
//
// הפלט נשמר כקובץ .txt באותה תיקייה, עם אותו שם. כל שורה מתחילה בזמן שבו היא נאמרת בהקלטה,
// למשל "[12:34] ..." (ובהקלטה של שעה ומעלה: "[1:02:03] ...").

const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");

const MODEL = process.env.MODEL || "Xenova/whisper-medium";

function getFfmpegPath() {
  try {
    const p = require("ffmpeg-static");
    if (p && fs.existsSync(p)) return p;
  } catch (_) {}
  return "ffmpeg"; // אם ffmpeg מותקן במערכת
}

// ממיר כל קובץ אודיו ל-PCM מונו 16kHz (הפורמט ש-Whisper דורש)
function decodeWithFfmpeg(file) {
  return new Promise((resolve, reject) => {
    const ff = spawn(getFfmpegPath(), [
      "-v", "error",
      "-i", file,
      "-f", "f32le",
      "-acodec", "pcm_f32le",
      "-ac", "1",
      "-ar", "16000",
      "-",
    ]);
    const chunks = [];
    let err = "";
    ff.stdout.on("data", (c) => chunks.push(c));
    ff.stderr.on("data", (d) => (err += d));
    ff.on("error", (e) => reject(new Error("לא הצלחתי להפעיל ffmpeg: " + e.message)));
    ff.on("close", (code) => {
      if (code !== 0) return reject(new Error("ffmpeg נכשל: " + err.slice(-500)));
      const buf = Buffer.concat(chunks);
      const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
      resolve(new Float32Array(ab));
    });
  });
}

// הורדה ל-16kHz בממוצע חלונות (מסנן פשוט שמונע עיוותים)
function resampleTo16k(input, rate) {
  if (rate === 16000) return input;
  const ratio = rate / 16000;
  const outLen = Math.floor(input.length / ratio);
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.min(Math.max(Math.floor((i + 1) * ratio), start + 1), input.length);
    let sum = 0;
    for (let j = start; j < end; j++) sum += input[j];
    out[i] = sum / (end - start);
  }
  return out;
}

// פענוח Ogg/Opus (הפורמט של הודעות קוליות בוואטסאפ) ישירות ב-JS, בלי ffmpeg
async function decodeOggOpus(file) {
  const mod = await import("ogg-opus-decoder");
  const OggOpusDecoder = mod.OggOpusDecoder || (mod.default && mod.default.OggOpusDecoder);
  const decoder = new OggOpusDecoder();
  await decoder.ready;
  const { channelData, sampleRate } = await decoder.decodeFile(new Uint8Array(fs.readFileSync(file)));
  await decoder.free();

  const n = channelData[0].length;
  const mono = new Float32Array(n);
  for (const ch of channelData) {
    for (let i = 0; i < n; i++) mono[i] += ch[i] / channelData.length;
  }
  return resampleTo16k(mono, sampleRate);
}

async function decodeAudio(file) {
  if (/\.(ogg|oga|opus)$/i.test(file)) {
    try {
      return await decodeOggOpus(file);
    } catch (e) {
      console.warn("פענוח ישיר נכשל, מנסה עם ffmpeg:", e.message);
    }
  }
  return decodeWithFfmpeg(file);
}

function mmss(sec) {
  const s = Math.max(0, Math.floor(sec || 0));
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

// זמן בתחילת שורה בתמלול: mm:ss, או h:mm:ss כשההקלטה באורך שעה ומעלה
function clock(sec, withHours) {
  if (!withHours) return mmss(sec);
  const s = Math.max(0, Math.floor(sec));
  const pad = (n) => String(n).padStart(2, "0");
  return `${Math.floor(s / 3600)}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`;
}

// שורות התמלול, כל אחת עם הזמן שבו היא מתחילה בהקלטה: "[mm:ss] טקסט"
function timedLines(chunks, totalSec) {
  const withHours = totalSec >= 3600;
  const lines = [];
  let at = 0;
  for (const c of chunks || []) {
    const text = (c.text || "").trim();
    if (!text) continue;
    const start = c.timestamp?.[0];
    if (Number.isFinite(start)) at = start; // אם חסר זמן, נשאר הזמן של השורה הקודמת
    lines.push(`[${clock(at, withHours)}] ${text}`);
  }
  return lines;
}

const CHUNK_S = 30; // אורך כל קטע ש-Whisper מתמלל
const STRIDE_S = 5; // חפיפה בין קטעים, כדי שמילים לא ייחתכו

// כמה קטעים יתומללו: אותו חישוב שהספרייה עושה כשהיא מחלקת את האודיו
function countChunks(samples, rate = 16000) {
  const window = rate * CHUNK_S;
  const jump = window - 2 * rate * STRIDE_S;
  let n = 1;
  for (let offset = 0; offset + window < samples; offset += jump) n++;
  return n;
}

// מד התקדמות. הספרייה קוראת ל-end() של ה-streamer בסוף כל קטע.
// בטרמינל השורה מתעדכנת במקום; כשהפלט נכתב לקובץ, נכתבת שורה כל 5%.
function makeProgress(total) {
  const start = Date.now();
  let done = 0;
  let lastPct = -5;
  return {
    put() {},
    end() {
      done++;
      const pct = Math.floor((done / total) * 100);
      const elapsed = (Date.now() - start) / 1000;
      const eta = (elapsed / done) * (total - done);
      const width = 25;
      const fill = Math.round((done / total) * width);
      const bar = "█".repeat(fill) + "░".repeat(width - fill);
      const line = `  [${bar}] ${pct}%  קטע ${done}/${total}  עבר ${mmss(elapsed)}  נותר בערך ${mmss(eta)}`;
      if (process.stdout.isTTY) {
        process.stdout.write("\r" + line.padEnd(80) + (done === total ? "\n" : ""));
      } else if (pct >= lastPct + 5 || done === total) {
        lastPct = pct;
        console.log(line);
      }
    },
  };
}

async function main() {
  const input = process.argv[2];
  if (!input) {
    console.error('שימוש: node transcribe.js "נתיב\\לקובץ.ogg"');
    process.exit(1);
  }
  const audioPath = path.resolve(input);
  if (!fs.existsSync(audioPath)) {
    console.error("הקובץ לא נמצא:", audioPath);
    process.exit(1);
  }

  console.log("ממיר את הקובץ...");
  const audio = await decodeAudio(audioPath);
  console.log(`אורך האודיו: ${mmss(audio.length / 16000)} דקות`);

  const { pipeline, env } = await import("@huggingface/transformers");
  env.cacheDir = path.join(__dirname, ".model-cache");

  console.log(`טוען מודל ${MODEL} (בפעם הראשונה הוא יורד מהרשת, זה עלול לקחת כמה דקות)...`);
  let lastPct = -10;
  const asr = await pipeline("automatic-speech-recognition", MODEL, {
    dtype: "q8",
    progress_callback: (p) => {
      if (p.status === "progress" && p.progress >= lastPct + 10) {
        lastPct = Math.floor(p.progress / 10) * 10;
        console.log(`  הורדה: ${lastPct}%`);
      }
    },
  });

  console.log("מתמלל... על קובץ ארוך זה יכול לקחת זמן רב, אפשר להמשיך לעבוד בינתיים.");
  const result = await asr(audio, {
    language: "hebrew",
    task: "transcribe",
    chunk_length_s: CHUNK_S,
    stride_length_s: STRIDE_S,
    return_timestamps: true,
    streamer: makeProgress(countChunks(audio.length)),
  });

  const lines = timedLines(result.chunks, audio.length / 16000);
  if (!lines.length && result.text) lines.push(result.text.trim());
  for (const line of lines) console.log(line);

  const out = audioPath.replace(/\.[^.]+$/, "") + ".txt";
  fs.writeFileSync(out, lines.join("\n"), "utf8");
  console.log(`\nהתמלול נשמר ב: ${out}`);
}

if (require.main === module) {
  main().catch((e) => {
    console.error("שגיאה:", e.message);
    process.exit(1);
  });
}

module.exports = { countChunks, makeProgress, decodeAudio, timedLines, CHUNK_S, STRIDE_S };
