import fs from "fs";
import path from "path";
import { execFileSync, execSync } from "child_process";
import { bundle } from "@remotion/bundler";
import { renderMedia, selectComposition } from "@remotion/renderer";

async function main() {
  const args = process.argv.slice(2);
  let dayNum = 1;
  let outputPath = "output/dita_wellness_day_001_master.mp4";

  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--day" && args[i + 1]) dayNum = Number(args[i + 1]);
    if (args[i] === "--out" && args[i + 1]) outputPath = args[i + 1];
  }

  const packetFile = path.resolve(`curriculum/content_packet_day_${String(dayNum).padStart(3, "0")}.json`);
  if (!fs.existsSync(packetFile)) {
    console.error(`Error: Packet file not found: ${packetFile}`);
    process.exit(1);
  }

  const packet = JSON.parse(fs.readFileSync(packetFile, "utf-8"));
  fs.mkdirSync(path.dirname(path.resolve(outputPath)), { recursive: true });

  const script =
    packet.verbatim_script_master?.full_spoken_text_id ||
    packet.script_text ||
    "";

  const dayStr = String(dayNum).padStart(3, "0");
  const dayBrollDir = path.resolve(`public/broll/day_${dayStr}`);

  // Dynamic sequence configuration based on packet anatomy & unique day B-roll
  const anatomy = packet.script_architecture_breakdown?.anatomy;
  const numScenes = Array.isArray(anatomy) && anatomy.length > 0 ? anatomy.length : 5;
  let curTime = 0;
  const scenes = [];

  for (let idx = 0; idx < numScenes; idx++) {
    const scNum = String(idx + 1).padStart(2, "0");
    const dur = anatomy && anatomy[idx]?.duration_seconds ? anatomy[idx].duration_seconds : 10;
    const start = curTime;
    const end = curTime + dur;
    curTime = end;

    // Check if day-specific unique B-roll exists
    const dayClip = path.join(dayBrollDir, `scene_${scNum}.mp4`);
    let videoSrc = `broll/day_${dayStr}/scene_${scNum}.mp4`;
    if (!fs.existsSync(dayClip)) {
      const brollPool = [
        "wellness/scene1_bedroom.mp4",
        "wellness/scene3_sunlight.mp4",
        "wellness/hyperframes_circadian.mp4",
        "wellness/scene4_tea.mp4",
        "wellness/scene5_nature.mp4"
      ];
      videoSrc = brollPool[idx % brollPool.length];
    }

    scenes.push({
      scene_id: anatomy && anatomy[idx]?.segment_id ? anatomy[idx].segment_id : `SCENE_${scNum}`,
      timeStart: start,
      timeEnd: end,
      videoSrc,
    });
  }

  // Precise Audio Duration Resolution via ffprobe to prevent cutoffs or dead silence
  const audioRelPath = `voiceover_day_${dayStr}.mp3`;
  const audioDiskPath = path.resolve(`public/${audioRelPath}`);
  let exactAudioDuration = 0;
  if (fs.existsSync(audioDiskPath)) {
    try {
      const probeOut = execSync(
        `ffprobe -v error -show_entries format=duration -of default=noprint_wrappers=1:nokey=1 "${audioDiskPath}"`,
        { encoding: "utf-8" }
      ).trim();
      const dur = parseFloat(probeOut);
      if (!isNaN(dur) && dur > 10) {
        exactAudioDuration = dur;
        console.log(`[Audio Probe] Exact voiceover audio duration: ${exactAudioDuration.toFixed(2)}s`);
      }
    } catch (e) {
      console.warn("[Audio Probe] ffprobe failed, using fallback packet timing:", e);
    }
  }

  // If exact audio duration is known, align scene durations proportionally
  if (exactAudioDuration > 0 && scenes.length > 0) {
    const plannedTotal = scenes[scenes.length - 1].timeEnd || 50;
    const factor = exactAudioDuration / plannedTotal;
    let runTime = 0;
    for (let i = 0; i < scenes.length; i++) {
      const segLength = (scenes[i].timeEnd - scenes[i].timeStart) * factor;
      scenes[i].timeStart = runTime;
      scenes[i].timeEnd = i === scenes.length - 1 ? exactAudioDuration : runTime + segLength;
      runTime = scenes[i].timeEnd;
    }
  }

  const hookHeadline =
    packet.social_fleet_distribution_metadata?.title?.replace(/#\w+/g, "").trim() ||
    packet.scientific_research_dossier?.core_topic?.split("!")[0]?.trim() ||
    "RITME TUBUH ALAMI";

  const hookCategory =
    packet.metadata?.topic_pillar_name ||
    "GENTLE WELLNESS & PENYEJUK HATI";

  let timedSubtitles: any[] = [];
  const audioMetaPath = path.resolve("public/audio_meta.json");
  if (fs.existsSync(audioMetaPath)) {
    try {
      const am = JSON.parse(fs.readFileSync(audioMetaPath, "utf-8"));
      if (Array.isArray(am.timed_subtitles)) timedSubtitles = am.timed_subtitles;
    } catch {}
  }

  const inputProps = {
    channelName: "Dita Gentle Wellness",
    channelHandle: "@ditawellness",
    title: packet.social_fleet_distribution_metadata?.title || "Ritme Sirkadian: Jam Master Tubuh",
    hookHeadline,
    hookCategory,
    script,
    audioFile: audioRelPath,
    timedSubtitles,
    scenes,
  };

  const totalDuration = exactAudioDuration > 0
    ? exactAudioDuration
    : (scenes.length > 0 ? scenes[scenes.length - 1].timeEnd : 55.0);
  const durationInFrames = Math.round(totalDuration * 24) + 4; // +0.16s safety frames (no dead air)

  console.log(`[Remotion + HyperFrames] Bundling composition entry...`);
  const bundleLocation = await bundle({
    entryPoint: path.resolve("remotion/index.ts"),
    webpackOverride: (config) => config,
  });

  console.log(`[Remotion + HyperFrames] Selecting composition 'WellnessShorts'...`);
  const composition = await selectComposition({
    serveUrl: bundleLocation,
    id: "WellnessShorts",
    inputProps,
  });

  const CHROME =
    process.env.REMOTION_BROWSER_EXECUTABLE ||
    process.env.REMOTION_CHROMIUM_EXECUTABLE ||
    undefined;

  console.log(`[Remotion + HyperFrames] Rendering ${durationInFrames} frames (${totalDuration}s) at 720x1280 @24fps to ${outputPath}...`);

  await renderMedia({
    composition: {
      ...composition,
      durationInFrames,
      fps: 24,
      width: 720,
      height: 1280,
    },
    serveUrl: bundleLocation,
    codec: "h264",
    imageFormat: "jpeg",
    jpegQuality: 70,
    crf: 23,
    outputLocation: path.resolve(outputPath),
    inputProps,
    browserExecutable: CHROME,
    chromiumOptions: (process.platform === "linux"
      ? {
          gl: "swiftshader",
          args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage"],
        }
      : {
          gl: "angle",
          args: ["--no-sandbox", "--disable-setuid-sandbox", "--use-gl=angle", "--use-angle=d3d11", "--enable-gpu-rasterization"],
        }) as any,
    concurrency: 4,
    onProgress: ({ progress }) => {
      process.stdout.write(`\r[Remotion] Progress: ${(progress * 100).toFixed(0)}%`);
    },
  });

  console.log(`\n[Remotion] Render complete -> ${outputPath}`);
  const normPath = `${outputPath}.norm.mp4`;
  execFileSync("ffmpeg", [
    "-y", "-i", path.resolve(outputPath),
    "-c:v", "copy",
    "-af", "silenceremove=stop_periods=-1:stop_duration=0.6:stop_threshold=-45dB,loudnorm=I=-14:TP=-1.5:LRA=9",
    "-c:a", "aac", "-ar", "48000", "-ac", "2", "-b:a", "192k",
    path.resolve(normPath),
  ], { stdio: "pipe" });
  fs.renameSync(path.resolve(normPath), path.resolve(outputPath));
  const stat = fs.statSync(outputPath);
  console.log(`[Remotion + Audio -14 LUFS] Final MP4 Size: ${(stat.size / (1024 * 1024)).toFixed(2)} MB`);
}

main().catch((err) => {
  console.error("[Remotion] Render failure:", err);
  process.exit(1);
});
