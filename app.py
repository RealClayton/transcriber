import os
import re
import json
import uuid
import time
import threading
import tempfile
from flask import Flask, request, jsonify, render_template, send_file, Response

app = Flask(__name__)

UPLOAD_DIR = os.path.join(tempfile.gettempdir(), "transcriber_uploads")
os.makedirs(UPLOAD_DIR, exist_ok=True)

MAX_BULK_FILES = 5
transcription_semaphore = threading.Semaphore(MAX_BULK_FILES)

ALLOWED_EXTENSIONS = {
    "mp3", "wav", "m4a", "ogg", "flac",  # audio
    "mp4", "webm", "mkv", "mov",          # video
}

VIDEO_EXTENSIONS = {"mp4", "webm", "mkv", "mov"}

URL_DOMAIN_RE = re.compile(
    r"https?://(?:www\.)?"
    r"(?:youtube\.com|youtu\.be|instagram\.com|tiktok\.com|vm\.tiktok\.com"
    r"|facebook\.com|fb\.watch|m\.facebook\.com"
    r"|vimeo\.com|player\.vimeo\.com)"
    r"/",
    re.IGNORECASE,
)

# job_id -> job state
jobs = {}


def get_extension(filename):
    return filename.rsplit(".", 1)[-1].lower() if "." in filename else ""


def transcribe_worker(job_id, filepath, audio_duration):
    """Run faster-whisper transcription in a background thread."""
    from faster_whisper import WhisperModel

    job = jobs[job_id]
    transcription_semaphore.acquire()
    try:
        if job.get("cancelled"):
            job["status"] = "cancelled"
            return

        model = WhisperModel("small", device="cpu", compute_type="int8")
        segments_iter, info = model.transcribe(filepath, beam_size=5, word_timestamps=True)
        audio_duration_actual = info.duration or audio_duration or 1.0

        start_time = time.time()
        for seg in segments_iter:
            if job.get("cancelled"):
                job["status"] = "cancelled"
                return

            words = []
            if seg.words:
                for w in seg.words:
                    words.append({
                        "start": round(w.start, 4),
                        "end": round(w.end, 4),
                        "text": w.word.strip(),
                        "confidence": round(w.probability, 4),
                    })

            job["segments"].append({
                "start": round(seg.start, 4),
                "end": round(seg.end, 4),
                "text": seg.text.strip(),
                "words": words,
            })
            progress = min(seg.end / audio_duration_actual, 1.0)
            job["progress"] = round(progress * 100, 1)

            elapsed = time.time() - start_time
            if progress > 0:
                eta = elapsed / progress * (1 - progress)
                job["eta"] = max(0, round(eta, 1))

        job["status"] = "done"
        job["progress"] = 100
        job["eta"] = 0
    except Exception as e:
        job["status"] = "error"
        job["error"] = str(e)
    finally:
        transcription_semaphore.release()


def download_and_transcribe(job_id, url):
    """Download audio via yt-dlp then transcribe."""
    import yt_dlp

    job = jobs[job_id]
    output_path = os.path.join(UPLOAD_DIR, f"{job_id}.%(ext)s")

    ydl_opts = {
        "format": "bestaudio/best",
        "outtmpl": output_path,
        "quiet": True,
        "no_warnings": True,
        "postprocessors": [{
            "key": "FFmpegExtractAudio",
            "preferredcodec": "m4a",
        }],
    }

    try:
        with yt_dlp.YoutubeDL(ydl_opts) as ydl:
            info = ydl.extract_info(url, download=True)
            title = info.get("title", "download")

        # Find the downloaded file
        filepath = os.path.join(UPLOAD_DIR, f"{job_id}.m4a")
        if not os.path.exists(filepath):
            # Fallback: find any file with this job_id prefix
            for f in os.listdir(UPLOAD_DIR):
                if f.startswith(job_id) and f != f"{job_id}.%(ext)s":
                    filepath = os.path.join(UPLOAD_DIR, f)
                    break

        job["filepath"] = filepath
        job["filename"] = title
        job["ext"] = get_extension(filepath)
        job["is_video"] = False  # audio-only download
        job["status"] = "transcribing"

        duration = get_audio_duration(filepath)
        transcribe_worker(job_id, filepath, duration)
    except Exception as e:
        job["status"] = "error"
        job["error"] = str(e)


def download_video(job_id, url):
    """Download full video via yt-dlp (no transcription)."""
    import yt_dlp

    job = jobs[job_id]
    output_path = os.path.join(UPLOAD_DIR, f"{job_id}.%(ext)s")

    ydl_opts = {
        "format": "best",
        "outtmpl": output_path,
        "quiet": True,
        "no_warnings": True,
    }

    try:
        with yt_dlp.YoutubeDL(ydl_opts) as ydl:
            info = ydl.extract_info(url, download=True)
            title = info.get("title", "download")
            ext = info.get("ext", "mp4")

        filepath = os.path.join(UPLOAD_DIR, f"{job_id}.{ext}")
        if not os.path.exists(filepath):
            for f in os.listdir(UPLOAD_DIR):
                if f.startswith(job_id):
                    filepath = os.path.join(UPLOAD_DIR, f)
                    break

        job["filepath"] = filepath
        job["filename"] = title
        job["ext"] = get_extension(filepath)
        job["is_video"] = True
        job["status"] = "done"
    except Exception as e:
        job["status"] = "error"
        job["error"] = str(e)


def get_audio_duration(filepath):
    """Try to get duration via ffprobe, return None on failure."""
    import subprocess

    # Method 1: format-level duration (fast, works for most files)
    try:
        result = subprocess.run(
            ["ffprobe", "-v", "error", "-show_entries", "format=duration",
             "-of", "csv=p=0", filepath],
            capture_output=True, text=True, timeout=30,
        )
        val = result.stdout.strip()
        if val and val != "N/A":
            return float(val)
    except Exception:
        pass

    # Method 2: stream-level duration (works when format duration is missing)
    try:
        result = subprocess.run(
            ["ffprobe", "-v", "error", "-select_streams", "v:0",
             "-show_entries", "stream=duration",
             "-of", "csv=p=0", filepath],
            capture_output=True, text=True, timeout=30,
        )
        val = result.stdout.strip()
        if val and val != "N/A":
            return float(val)
    except Exception:
        pass

    # Method 3: decode to get duration (slowest but most reliable)
    try:
        result = subprocess.run(
            ["ffprobe", "-v", "error", "-show_entries", "format=duration",
             "-of", "csv=p=0", "-analyzeduration", "100000000",
             "-probesize", "100000000", filepath],
            capture_output=True, text=True, timeout=60,
        )
        val = result.stdout.strip()
        if val and val != "N/A":
            return float(val)
    except Exception:
        pass

    return None


@app.route("/")
def index():
    return render_template("index.html")


@app.route("/upload", methods=["POST"])
def upload():
    f = request.files.get("file")
    if not f or not f.filename:
        return jsonify({"error": "No file provided"}), 400

    ext = get_extension(f.filename)
    if ext not in ALLOWED_EXTENSIONS:
        return jsonify({"error": f"Unsupported file type: .{ext}"}), 400

    job_id = uuid.uuid4().hex[:12]
    filename = f"{job_id}.{ext}"
    filepath = os.path.join(UPLOAD_DIR, filename)
    f.save(filepath)

    is_video = ext in VIDEO_EXTENSIONS
    auto_transcribe = not is_video  # audio files transcribe immediately

    duration = get_audio_duration(filepath)

    jobs[job_id] = {
        "status": "transcribing" if auto_transcribe else "uploaded",
        "progress": 0,
        "eta": None,
        "segments": [],
        "filepath": filepath,
        "filename": f.filename,
        "ext": ext,
        "is_video": is_video,
        "cancelled": False,
    }

    if auto_transcribe:
        thread = threading.Thread(target=transcribe_worker, args=(job_id, filepath, duration))
        thread.daemon = True
        thread.start()

    return jsonify({"job_id": job_id, "is_video": is_video})


@app.route("/start-transcribe/<job_id>", methods=["POST"])
def start_transcribe(job_id):
    """Start transcription for an already-uploaded file."""
    job = jobs.get(job_id)
    if not job:
        return jsonify({"error": "Job not found"}), 404
    if job["status"] not in ("uploaded",):
        return jsonify({"error": "Job already started"}), 400

    job["status"] = "transcribing"
    duration = get_audio_duration(job["filepath"])
    thread = threading.Thread(target=transcribe_worker, args=(job_id, job["filepath"], duration))
    thread.daemon = True
    thread.start()

    return jsonify({"ok": True})


@app.route("/download", methods=["POST"])
def download_url():
    data = request.get_json()
    url = (data or {}).get("url", "").strip()
    action = (data or {}).get("action", "transcribe")

    if not url:
        return jsonify({"error": "No URL provided"}), 400
    if not URL_DOMAIN_RE.match(url):
        return jsonify({"error": "Only YouTube, Instagram, TikTok, Facebook, and Vimeo URLs are supported"}), 400

    job_id = uuid.uuid4().hex[:12]
    jobs[job_id] = {
        "status": "downloading",
        "progress": 0,
        "eta": None,
        "segments": [],
        "filepath": None,
        "filename": None,
        "ext": None,
        "is_video": False,
        "cancelled": False,
    }

    if action == "download":
        target = download_video
    else:
        target = download_and_transcribe

    thread = threading.Thread(target=target, args=(job_id, url))
    thread.daemon = True
    thread.start()

    return jsonify({"job_id": job_id})


@app.route("/download-file/<job_id>")
def download_file(job_id):
    job = jobs.get(job_id)
    if not job or not job.get("filepath"):
        return "Not found", 404
    safe_title = re.sub(r'[^\w\s\-.]', '', job.get("filename", "download"))
    ext = job.get("ext", "mp4")
    return send_file(job["filepath"], as_attachment=True,
                     download_name=f"{safe_title}.{ext}")


@app.route("/status/<job_id>")
def status(job_id):
    job = jobs.get(job_id)
    if not job:
        return jsonify({"error": "Job not found"}), 404

    return jsonify({
        "status": job["status"],
        "progress": job["progress"],
        "eta": job["eta"],
        "segments": job["segments"],
        "is_video": job.get("is_video", False),
        "filename": job.get("filename"),
        "error": job.get("error"),
    })


@app.route("/media/<job_id>")
def media(job_id):
    job = jobs.get(job_id)
    if not job:
        return "Not found", 404
    return send_file(job["filepath"])


DISFLUENCY_WORDS = {
    # English
    "um", "uh", "uhh", "umm", "hmm", "hm", "er", "ah", "eh",
    "like", "you know", "i mean", "right", "so", "well", "actually",
    # Spanish
    "eh", "este", "este…", "em", "pues", "bueno", "o sea",
    "¿verdad?", "verdad", "¿no?", "no?", "digamos", "mira",
    "a ver", "entonces", "tipo", "osea",
}


@app.route("/premiere-json/<job_id>")
def premiere_json(job_id):
    """Export transcript as Premiere Pro-compatible JSON with word-level timestamps."""
    job = jobs.get(job_id)
    if not job:
        return jsonify({"error": "Job not found"}), 404
    if job["status"] != "done":
        return jsonify({"error": "Transcription not finished"}), 400

    speaker_id = str(uuid.uuid4())
    segments_out = []

    for seg in job["segments"]:
        words_out = []
        for w in seg.get("words", []):
            word_obj = {
                "confidence": w["confidence"],
                "duration": round(w["end"] - w["start"], 4),
                "start": w["start"],
                "text": w["text"],
                "type": "word",
            }
            if w["text"].lower().strip("¿?.,!") in DISFLUENCY_WORDS:
                word_obj["tags"] = ["disfluency"]
            words_out.append(word_obj)

        segments_out.append({
            "speaker": speaker_id,
            "start": seg["start"],
            "duration": round(seg["end"] - seg["start"], 4),
            "words": words_out,
        })

    premiere_data = {
        "language": "es-es",
        "segments": segments_out,
    }

    safe_title = re.sub(r'[^\w\s\-.]', '', job.get("filename", "transcript"))
    minified = json.dumps(premiere_data, ensure_ascii=False, separators=(",", ":"))

    return Response(
        minified,
        mimetype="application/json",
        headers={
            "Content-Disposition": f'attachment; filename="{safe_title}_premiere.json"'
        },
    )


@app.route("/transcript-txt/<job_id>")
def transcript_txt(job_id):
    """Export transcript as a plain .txt file."""
    job = jobs.get(job_id)
    if not job:
        return jsonify({"error": "Job not found"}), 404
    if job["status"] != "done":
        return jsonify({"error": "Transcription not finished"}), 400

    text = "\n".join(seg["text"] for seg in job["segments"])
    safe_title = re.sub(r'[^\w\s\-.]', '', job.get("filename", "transcript"))

    return Response(
        text,
        mimetype="text/plain",
        headers={
            "Content-Disposition": f'attachment; filename="{safe_title}.txt"'
        },
    )


@app.route("/cancel/<job_id>", methods=["POST"])
def cancel_job(job_id):
    job = jobs.get(job_id)
    if not job:
        return jsonify({"error": "Job not found"}), 404
    job["cancelled"] = True
    return jsonify({"ok": True})


@app.route("/upload-bulk", methods=["POST"])
def upload_bulk():
    files = request.files.getlist("files")
    if not files:
        return jsonify({"error": "No files provided"}), 400
    if len(files) > MAX_BULK_FILES:
        return jsonify({"error": f"Maximum {MAX_BULK_FILES} files allowed"}), 400

    results = []
    for f in files:
        ext = get_extension(f.filename)
        if ext not in ALLOWED_EXTENSIONS:
            results.append({"filename": f.filename, "error": f"Unsupported file type: .{ext}"})
            continue

        job_id = uuid.uuid4().hex[:12]
        filename = f"{job_id}.{ext}"
        filepath = os.path.join(UPLOAD_DIR, filename)
        f.save(filepath)

        duration = get_audio_duration(filepath)

        jobs[job_id] = {
            "status": "transcribing",
            "progress": 0,
            "eta": None,
            "segments": [],
            "filepath": filepath,
            "filename": f.filename,
            "ext": ext,
            "is_video": ext in VIDEO_EXTENSIONS,
            "cancelled": False,
        }

        thread = threading.Thread(target=transcribe_worker, args=(job_id, filepath, duration))
        thread.daemon = True
        thread.start()

        results.append({
            "job_id": job_id,
            "filename": f.filename,
            "is_video": ext in VIDEO_EXTENSIONS,
        })

    return jsonify({"jobs": results})


@app.route("/file-info/<job_id>")
def file_info(job_id):
    """Return file size and duration for compression estimates."""
    job = jobs.get(job_id)
    if not job or not job.get("filepath"):
        return jsonify({"error": "Job not found"}), 404
    try:
        size = os.path.getsize(job["filepath"])
    except OSError:
        return jsonify({"error": "File not found"}), 404
    return jsonify({
        "size": size,
        "is_video": job.get("is_video", False),
    })


# compression_id -> compression state
compressions = {}


def compress_worker(comp_id, input_path, output_path, target_bitrate_kbps, crf_value):
    """Run FFmpeg compression in a background thread."""
    import subprocess

    comp = compressions[comp_id]
    try:
        # Get duration for progress tracking
        duration = get_audio_duration(input_path) or 0

        if target_bitrate_kbps is not None:
            # Bitrate-targeting mode (when we know the duration)
            cmd = [
                "ffmpeg", "-y", "-i", input_path,
                "-c:v", "libx264",
                "-b:v", f"{target_bitrate_kbps}k",
                "-maxrate", f"{int(target_bitrate_kbps * 1.5)}k",
                "-bufsize", f"{target_bitrate_kbps * 2}k",
                "-c:a", "aac", "-b:a", "128k",
                "-progress", "pipe:1",
                output_path,
            ]
        else:
            # CRF mode (fallback when duration is unknown)
            cmd = [
                "ffmpeg", "-y", "-i", input_path,
                "-c:v", "libx264",
                "-crf", str(crf_value),
                "-preset", "medium",
                "-c:a", "aac", "-b:a", "128k",
                "-progress", "pipe:1",
                output_path,
            ]

        proc = subprocess.Popen(
            cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            universal_newlines=True,
        )
        comp["pid"] = proc.pid

        for line in proc.stdout:
            if comp.get("cancelled"):
                proc.kill()
                proc.wait()
                comp["status"] = "cancelled"
                return
            if line.startswith("out_time_us="):
                try:
                    us = int(line.split("=")[1].strip())
                    if duration > 0:
                        progress = min(us / (duration * 1_000_000), 1.0)
                        comp["progress"] = round(progress * 100, 1)
                except (ValueError, ZeroDivisionError):
                    pass

        proc.wait()
        if proc.returncode != 0:
            comp["status"] = "error"
            comp["error"] = "FFmpeg compression failed"
            return

        comp["status"] = "done"
        comp["progress"] = 100
        comp["output_size"] = os.path.getsize(output_path)
    except Exception as e:
        comp["status"] = "error"
        comp["error"] = str(e)


@app.route("/compress/<job_id>", methods=["POST"])
def compress_video(job_id):
    """Start video compression at a target ratio."""
    job = jobs.get(job_id)
    if not job or not job.get("filepath"):
        return jsonify({"error": "Job not found"}), 404
    if not job.get("is_video"):
        return jsonify({"error": "Not a video file"}), 400

    data = request.get_json() or {}
    ratio = data.get("ratio")
    if ratio not in [0.5, 0.33, 0.25]:
        return jsonify({"error": "Invalid ratio"}), 400

    input_path = job["filepath"]
    try:
        file_size = os.path.getsize(input_path)
    except OSError:
        return jsonify({"error": "Source file not found"}), 404

    duration = get_audio_duration(input_path)
    if not duration or duration <= 0:
        # Last-resort fallback: use CRF-based compression instead of bitrate targeting
        # This avoids needing duration entirely
        crf_map = {0.5: 28, 0.33: 32, 0.25: 35}
        target_video_kbps = None
        crf_value = crf_map[ratio]
    else:
        crf_value = None
        # Calculate target video bitrate (kbps)
        # Target total size minus audio (~128kbps)
        target_size_bytes = file_size * ratio
        target_total_kbps = (target_size_bytes * 8) / (duration * 1000)
        target_video_kbps = max(100, int(target_total_kbps - 128))

    comp_id = uuid.uuid4().hex[:12]
    ext = job.get("ext", "mp4")
    output_path = os.path.join(UPLOAD_DIR, f"{comp_id}_compressed.{ext}")

    compressions[comp_id] = {
        "status": "compressing",
        "progress": 0,
        "error": None,
        "output_path": output_path,
        "output_size": None,
        "job_id": job_id,
        "filename": job.get("filename", "video"),
        "ext": ext,
        "cancelled": False,
        "pid": None,
    }

    thread = threading.Thread(
        target=compress_worker,
        args=(comp_id, input_path, output_path, target_video_kbps, crf_value),
    )
    thread.daemon = True
    thread.start()

    return jsonify({"comp_id": comp_id})


@app.route("/compress-status/<comp_id>")
def compress_status(comp_id):
    comp = compressions.get(comp_id)
    if not comp:
        return jsonify({"error": "Not found"}), 404
    return jsonify({
        "status": comp["status"],
        "progress": comp["progress"],
        "error": comp["error"],
        "output_size": comp["output_size"],
    })


@app.route("/download-compressed/<comp_id>")
def download_compressed(comp_id):
    comp = compressions.get(comp_id)
    if not comp or comp["status"] != "done":
        return "Not found", 404
    safe_title = re.sub(r'[^\w\s\-.]', '', comp.get("filename", "video"))
    ext = comp.get("ext", "mp4")
    return send_file(comp["output_path"], as_attachment=True,
                     download_name=f"{safe_title}_compressed.{ext}")


@app.route("/compress-cancel/<comp_id>", methods=["POST"])
def compress_cancel(comp_id):
    comp = compressions.get(comp_id)
    if not comp:
        return jsonify({"error": "Not found"}), 404
    comp["cancelled"] = True
    return jsonify({"ok": True})


@app.route("/compress-cleanup/<comp_id>", methods=["POST"])
def compress_cleanup(comp_id):
    comp = compressions.pop(comp_id, None)
    if comp and comp.get("output_path"):
        try:
            os.remove(comp["output_path"])
        except OSError:
            pass
    return jsonify({"ok": True})


@app.route("/cleanup/<job_id>", methods=["POST"])
def cleanup(job_id):
    job = jobs.pop(job_id, None)
    if job and job.get("filepath"):
        try:
            os.remove(job["filepath"])
        except OSError:
            pass
    return jsonify({"ok": True})


if __name__ == "__main__":
    app.run(debug=True, port=5000)
