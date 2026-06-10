import { spawn } from 'node:child_process';
import path from 'node:path';
import { mkdir } from 'node:fs/promises';

export interface BurnOptions {
  inputVideo: string;
  assPath: string;
  outputPath: string;
  fontsDir: string;
}

export interface ProbeResult {
  width: number;
  height: number;
  durationSec: number;
  fps: number;
}

export async function probeVideo(input: string): Promise<ProbeResult> {
  return new Promise((resolve, reject) => {
    const ff = spawn('ffprobe', [
      '-v', 'error',
      '-select_streams', 'v:0',
      '-show_entries', 'stream=width,height,r_frame_rate:format=duration',
      '-of', 'json',
      input,
    ]);
    let out = '';
    let err = '';
    ff.stdout.on('data', (d) => (out += d.toString()));
    ff.stderr.on('data', (d) => (err += d.toString()));
    ff.on('close', (code) => {
      if (code !== 0) return reject(new Error(`ffprobe failed: ${err}`));
      try {
        const j = JSON.parse(out);
        const s = j.streams[0];
        const [num, den] = String(s.r_frame_rate).split('/').map(Number);
        resolve({
          width: s.width,
          height: s.height,
          durationSec: parseFloat(j.format.duration),
          fps: num / den,
        });
      } catch (e) {
        reject(e as Error);
      }
    });
  });
}

export async function extractAudio(inputVideo: string, outWav: string): Promise<void> {
  await mkdir(path.dirname(outWav), { recursive: true });
  await runFfmpeg([
    '-y', '-i', inputVideo,
    '-vn', '-ac', '1', '-ar', '16000',
    '-acodec', 'pcm_s16le',
    outWav,
  ]);
}

export async function burnSubtitles(opts: BurnOptions): Promise<void> {
  await mkdir(path.dirname(opts.outputPath), { recursive: true });
  // libass uses forward slashes; convert C:\ -> C\:/.../file.ass and escape for filter arg
  const assForFilter = opts.assPath.replace(/\\/g, '/').replace(/:/g, '\\:');
  const fontsForFilter = opts.fontsDir.replace(/\\/g, '/').replace(/:/g, '\\:');
  await runFfmpeg([
    '-y', '-i', opts.inputVideo,
    // Explicit stream mapping — required because the -vf filter graph defaults to selecting
    // only the video stream, dropping audio silently. The `?` makes audio optional so videos
    // without audio still process.
    '-map', '0:v:0',
    '-map', '0:a:0?',
    '-vf', `subtitles='${assForFilter}':fontsdir='${fontsForFilter}'`,
    '-c:v', 'libx264', '-preset', 'fast', '-crf', '20',
    '-c:a', 'aac', '-b:a', '192k',
    '-movflags', '+faststart',
    opts.outputPath,
  ]);
}

function runFfmpeg(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const ff = spawn('ffmpeg', args);
    let err = '';
    ff.stderr.on('data', (d) => (err += d.toString()));
    ff.on('close', (code) => {
      if (code !== 0) reject(new Error(`ffmpeg failed (${code}): ${err.slice(-2000)}`));
      else resolve();
    });
  });
}
