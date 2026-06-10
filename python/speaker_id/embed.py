"""Resemblyzer-based speaker embedding + cluster matching.

Usage:
    python embed.py reference <ref_audio> <out_npy>
    python embed.py match <video_audio> <ref_npy> <segments_json> <out_json>
    python embed.py turns <video_audio> <ref_npy> <turns_json> <out_json>

segments_json / turns_json: [{"id": int, "start": float, "end": float}, ...]
(match uses "speaker" instead of "id" for clustering)

Outputs a mapping speaker_id -> { "cosine": float } (match)
or { "<id>": {"cosine": float, "durationSec": float} } (turns)
"""
import json
import sys
from pathlib import Path
from typing import Dict, List

import numpy as np
from resemblyzer import VoiceEncoder, preprocess_wav  # type: ignore


def embed_file(path: str) -> np.ndarray:
    wav = preprocess_wav(Path(path))
    encoder = VoiceEncoder()
    return encoder.embed_utterance(wav)


def cmd_reference(ref_audio: str, out_npy: str) -> None:
    emb = embed_file(ref_audio)
    np.save(out_npy, emb)


def cmd_match(video_audio: str, ref_npy: str, segments_json: str, out_json: str) -> None:
    ref = np.load(ref_npy)
    segments: List[Dict] = json.loads(Path(segments_json).read_text())
    encoder = VoiceEncoder()
    wav = preprocess_wav(Path(video_audio))
    sr = 16000  # resemblyzer resamples to 16k

    # Group segments by speaker
    by_speaker: Dict[int, List[np.ndarray]] = {}
    for seg in segments:
        spk = int(seg["speaker"])
        start = int(seg["start"] * sr)
        end = int(seg["end"] * sr)
        if end - start < int(0.5 * sr):  # too short to embed reliably
            continue
        clip = wav[start:end]
        if len(clip) < int(0.5 * sr):
            continue
        emb = encoder.embed_utterance(clip)
        by_speaker.setdefault(spk, []).append(emb)

    result: Dict[str, Dict] = {}
    best_speaker = None
    best_score = -1.0
    for spk, embs in by_speaker.items():
        avg = np.mean(np.stack(embs), axis=0)
        cosine = float(np.dot(avg, ref) / (np.linalg.norm(avg) * np.linalg.norm(ref)))
        result[str(spk)] = {"cosine": cosine, "n_clips": len(embs)}
        if cosine > best_score:
            best_score = cosine
            best_speaker = spk

    Path(out_json).write_text(json.dumps({
        "mainSpeakerId": best_speaker,
        "score": best_score,
        "perSpeaker": result,
    }, indent=2))


def cmd_turns(video_audio: str, ref_npy: str, turns_json: str, out_json: str) -> None:
    ref = np.load(ref_npy)
    turns: List[Dict] = json.loads(Path(turns_json).read_text())
    encoder = VoiceEncoder()
    wav = preprocess_wav(Path(video_audio))
    sr = 16000
    ref_norm = float(np.linalg.norm(ref))

    out: Dict[str, Dict] = {}
    for t in turns:
        tid = str(t["id"])
        start = int(t["start"] * sr)
        end = int(t["end"] * sr)
        clip = wav[start:end] if end > start else np.zeros(0)
        dur_sec = max(0.0, len(clip) / sr)
        if len(clip) < int(0.35 * sr):
            out[tid] = {"cosine": None, "durationSec": dur_sec, "skipped": "too_short"}
            continue
        emb = encoder.embed_utterance(clip)
        cosine = float(np.dot(emb, ref) / (np.linalg.norm(emb) * ref_norm))
        out[tid] = {"cosine": cosine, "durationSec": dur_sec}

    Path(out_json).write_text(json.dumps(out, indent=2))


if __name__ == "__main__":
    cmd = sys.argv[1]
    if cmd == "reference":
        cmd_reference(sys.argv[2], sys.argv[3])
    elif cmd == "match":
        cmd_match(sys.argv[2], sys.argv[3], sys.argv[4], sys.argv[5])
    elif cmd == "turns":
        cmd_turns(sys.argv[2], sys.argv[3], sys.argv[4], sys.argv[5])
    else:
        sys.exit(f"unknown cmd {cmd}")
