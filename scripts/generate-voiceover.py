import os
import sys
import json
import asyncio
import edge_tts
import edge_tts.constants
import edge_tts.communicate
import subprocess

# Resilient multi-endpoint candidate URLs to avoid datacenter 403 or server rotation
ENDPOINTS = [
    f"wss://api.msedgeservices.com/tts/cognitiveservices/websocket/v1?Ocp-Apim-Subscription-Key={edge_tts.constants.TRUSTED_CLIENT_TOKEN}",
    f"wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1?TrustedClientToken={edge_tts.constants.TRUSTED_CLIENT_TOKEN}",
]

def group_word_cues(words_timing, max_words=5):
    cues = []
    buf = []
    for w in words_timing:
        buf.append(w)
        if len(buf) >= max_words or w["text"].endswith((".", "!", "?")):
            cues.append({
                "start": round(buf[0]["start"], 2),
                "end": round(buf[-1]["end"], 2),
                "text": " ".join(x["text"] for x in buf),
            })
            buf = []
    if buf:
        cues.append({
            "start": round(buf[0]["start"], 2),
            "end": round(buf[-1]["end"], 2),
            "text": " ".join(x["text"] for x in buf),
        })
    return cues

async def synthesize(text, voice, output_path):
    raw_out = output_path + ".raw.mp3"
    for attempt in range(1, 5):
        target_url = ENDPOINTS[(attempt - 1) % len(ENDPOINTS)]
        edge_tts.constants.WSS_URL = target_url
        setattr(edge_tts.communicate, "WSS_URL", target_url)
        try:
            communicate = edge_tts.Communicate(text, voice, rate="+6%", boundary="WordBoundary")
            words_timing = []
            with open(raw_out, "wb") as af:
                async for chunk in communicate.stream():
                    if chunk.get("type") == "audio" and "data" in chunk:
                        af.write(chunk["data"])
                    elif chunk.get("type") == "WordBoundary":
                        st = chunk.get("offset", 0) / 10_000_000.0
                        du = chunk.get("duration", 0) / 10_000_000.0
                        txt = chunk.get("text", "").strip()
                        if txt:
                            words_timing.append({"start": st, "end": st + du, "text": txt})
            if os.path.exists(raw_out) and os.path.getsize(raw_out) > 5000:
                subprocess.run([
                    "ffmpeg", "-y", "-i", raw_out,
                    "-af", "silenceremove=stop_periods=-1:stop_duration=0.45:stop_threshold=-45dB",
                    "-c:a", "libmp3lame", "-q:a", "2", output_path
                ], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                os.remove(raw_out)
                return group_word_cues(words_timing, max_words=5)
        except Exception as e:
            print(f"⚠️ Synthesis attempt {attempt} failed via {target_url.split('?')[0]}: {e}")
            await asyncio.sleep(2.0 * attempt)
    raise RuntimeError(f"Failed to synthesize voiceover after 4 attempts.")

def get_audio_duration(file_path):
    try:
        cmd = [
            "ffprobe", "-v", "error", "-show_entries",
            "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", file_path
        ]
        res = subprocess.run(cmd, capture_output=True, text=True, check=True)
        return float(res.stdout.strip())
    except Exception as e:
        print(f"Warning: ffprobe failed ({e}), using fallback word-count duration")
        # Approximate: 130 words per minute
        words = len(text.split())
        return (words / 130) * 60

def main():
    packet_path = sys.argv[1] if len(sys.argv) > 1 else "curriculum/content_packet_day_001.json"
    output_audio = sys.argv[2] if len(sys.argv) > 2 else "public/voiceover.mp3"

    os.makedirs(os.path.dirname(os.path.abspath(output_audio)), exist_ok=True)

    if not os.path.exists(packet_path):
        print(f"Error: Packet file not found: {packet_path}")
        sys.exit(1)

    with open(packet_path, "r", encoding="utf-8") as f:
        data = json.load(f)

    script_text = (
        data.get("verbatim_script_master", {}).get("full_spoken_text_id")
        or data.get("script_text")
    )
    if not script_text:
        print("Error: No spoken script found in packet")
        sys.exit(1)

    # Dynamic voice resolution based on channel cluster / packet metadata
    voice_pref = data.get("voiceover_persona") or data.get("long_form_youtube", {}).get("voiceover_persona")
    if voice_pref and "Ardi" in str(voice_pref):
        voice = "id-ID-ArdiNeural"
    elif "NASH" in data.get("metadata", {}).get("channel_id", ""):
        voice = "id-ID-ArdiNeural"
    else:
        voice = "id-ID-GadisNeural"
    print(f"[TTS] Synthesizing voiceover with {voice} ({len(script_text.split())} words)...")
    timed_subtitles = asyncio.run(synthesize(script_text, voice, output_audio))
    print(f"[TTS] Audio saved to {output_audio} ({len(timed_subtitles)} subtitle cues)")

    duration = get_audio_duration(output_audio)
    duration_frames = int(duration * 24)

    result = {
        "audio_path": output_audio,
        "duration_seconds": round(duration, 2),
        "duration_frames": duration_frames,
        "fps": 24,
        "voice": voice,
        "timed_subtitles": timed_subtitles
    }

    # Save audio metadata for Remotion render
    meta_path = "public/audio_meta.json"
    with open(meta_path, "w", encoding="utf-8") as f:
        json.dump(result, f, indent=2)

    print(f"[TTS] Result: {duration:.2f}s ({duration_frames} frames @30fps)")
    print(json.dumps(result))

if __name__ == "__main__":
    main()
