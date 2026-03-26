const dropZone = document.getElementById("drop-zone");
const fileInput = document.getElementById("file-input");
const uploadScreen = document.getElementById("upload-screen");
const viewerScreen = document.getElementById("viewer-screen");
const uploadProgress = document.getElementById("upload-progress");
const uploadBar = document.getElementById("upload-bar");
const uploadStatus = document.getElementById("upload-status");
const mediaVideo = document.getElementById("media-video");
const mediaAudio = document.getElementById("media-audio");
const fileName = document.getElementById("file-name");
const jobProgress = document.getElementById("job-progress");
const jobBar = document.getElementById("job-bar");
const jobEta = document.getElementById("job-eta");
const transcriptBody = document.getElementById("transcript-body");
const copyBtn = document.getElementById("copy-btn");
const copyLabel = document.getElementById("copy-label");
const spinner = document.getElementById("spinner");
const newBtn = document.getElementById("new-btn");
const urlInput = document.getElementById("url-input");
const urlSubmit = document.getElementById("url-submit");
const urlDownload = document.getElementById("url-download");
const backToResultsBtn = document.getElementById("back-to-results-btn");
const txtBtn = document.getElementById("txt-btn");
const premiereBtn = document.getElementById("premiere-btn");

// Action picker elements
const actionScreen = document.getElementById("action-screen");
const actionFilename = document.getElementById("action-filename");
const actionFilesize = document.getElementById("action-filesize");
const actionTranscribe = document.getElementById("action-transcribe");
const actionCompress = document.getElementById("action-compress");
const actionBackBtn = document.getElementById("action-back-btn");

// Bulk elements
const bulkReviewScreen = document.getElementById("bulk-review-screen");
const bulkProgressScreen = document.getElementById("bulk-progress-screen");
const bulkFileList = document.getElementById("bulk-file-list");
const bulkCount = document.getElementById("bulk-count");
const bulkStartBtn = document.getElementById("bulk-start-btn");
const bulkCancelBtn = document.getElementById("bulk-cancel-btn");
const bulkDropZone = document.getElementById("bulk-drop-zone");
const bulkError = document.getElementById("bulk-error");
const bulkProgressList = document.getElementById("bulk-progress-list");
const bulkProgressStatus = document.getElementById("bulk-progress-status");
const bulkCancelAllBtn = document.getElementById("bulk-cancel-all-btn");

const compressBtn = document.getElementById("compress-btn");
const compressModal = document.getElementById("compress-modal");
const compressClose = document.getElementById("compress-close");
const compressOriginalSize = document.getElementById("compress-original-size");
const compressOptions = document.getElementById("compress-options");
const compressProgressSection = document.getElementById("compress-progress-section");
const compressProgressText = document.getElementById("compress-progress-text");
const compressProgressPct = document.getElementById("compress-progress-pct");
const compressBarEl = document.getElementById("compress-bar");
const compressCancelBtn = document.getElementById("compress-cancel-btn");
const compressDoneSection = document.getElementById("compress-done-section");
const compressResultText = document.getElementById("compress-result-text");
const compressDownloadBtn = document.getElementById("compress-download-btn");
const compressAnotherBtn = document.getElementById("compress-another-btn");

const MAX_BULK_FILES = 5;

let pollTimer = null;
let renderedCount = 0;
let currentMedia = null;
let allSegments = [];
let currentJobId = null;

// Bulk state
let bulkFiles = [];       // Files staged in review screen
let bulkJobs = [];        // { job_id, filename, is_video, status } after starting
let bulkPollTimer = null;
let cameFromBulk = false; // Track if viewer was opened from bulk progress
let currentCompId = null;
let compressPollTimer = null;

// --- Screen management ---
function showScreen(screen) {
    [uploadScreen, actionScreen, bulkReviewScreen, bulkProgressScreen, viewerScreen].forEach(
        (s) => s.classList.remove("active")
    );
    screen.classList.add("active");
}

// --- Drag and drop (upload screen) ---
dropZone.addEventListener("click", () => fileInput.click());

dropZone.addEventListener("dragover", (e) => {
    e.preventDefault();
    dropZone.classList.add("drag-over");
});

dropZone.addEventListener("dragleave", () => {
    dropZone.classList.remove("drag-over");
});

dropZone.addEventListener("drop", (e) => {
    e.preventDefault();
    dropZone.classList.remove("drag-over");
    const files = Array.from(e.dataTransfer.files);
    handleFiles(files);
});

fileInput.addEventListener("change", () => {
    if (fileInput.files.length) {
        handleFiles(Array.from(fileInput.files));
        fileInput.value = "";
    }
});

function handleFiles(files) {
    if (files.length === 1) {
        handleFile(files[0]);
    } else if (files.length > 1) {
        bulkFiles = [];
        addFilesToBulk(files);
        showBulkReview();
    }
}

function handleFile(file) {
    uploadProgress.classList.remove("hidden");
    uploadStatus.textContent = "Uploading...";
    uploadBar.style.width = "0%";

    const form = new FormData();
    form.append("file", file);

    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/upload");

    xhr.upload.addEventListener("progress", (e) => {
        if (e.lengthComputable) {
            const pct = Math.round((e.loaded / e.total) * 100);
            uploadBar.style.width = pct + "%";
            if (pct >= 100) uploadStatus.textContent = "Processing...";
        }
    });

    xhr.addEventListener("load", () => {
        if (xhr.status === 200) {
            const data = JSON.parse(xhr.responseText);
            cameFromBulk = false;
            if (data.is_video) {
                // Video: show action picker (transcribe or compress)
                currentJobId = data.job_id;
                showActionPicker(data.job_id, file.name, file.size);
            } else {
                // Audio: go straight to transcription
                showViewer(data.job_id, data.is_video, file.name);
            }
        } else {
            const err = JSON.parse(xhr.responseText);
            uploadStatus.textContent = "Error: " + (err.error || "Upload failed");
        }
    });

    xhr.addEventListener("error", () => {
        uploadStatus.textContent = "Upload failed — check connection";
    });

    xhr.send(form);
}

// --- Action Picker ---
let actionJobId = null;

function showActionPicker(jobId, name, fileSize) {
    actionJobId = jobId;
    actionFilename.textContent = name;
    actionFilesize.textContent = formatSize(fileSize);
    uploadProgress.classList.add("hidden");
    showScreen(actionScreen);
}

actionTranscribe.addEventListener("click", async () => {
    if (!actionJobId) return;
    // Tell backend to start transcription
    try {
        await fetch("/start-transcribe/" + actionJobId, { method: "POST" });
    } catch (e) {
        // will pick up error in polling
    }
    showViewer(actionJobId, true, actionFilename.textContent);
    actionJobId = null;
});

actionCompress.addEventListener("click", () => {
    if (!actionJobId) return;
    currentJobId = actionJobId;
    // Go to a minimal viewer just to host the compress modal
    showCompressDirectly(actionJobId, actionFilename.textContent);
    actionJobId = null;
});

actionBackBtn.addEventListener("click", () => {
    if (actionJobId) {
        fetch("/cleanup/" + actionJobId, { method: "POST" });
        actionJobId = null;
    }
    currentJobId = null;
    uploadProgress.classList.add("hidden");
    showScreen(uploadScreen);
});

function showCompressDirectly(jobId, name) {
    currentJobId = jobId;
    showScreen(viewerScreen);

    fileName.textContent = name;
    renderedCount = 0;
    allSegments = [];
    transcriptBody.innerHTML = "";
    copyBtn.classList.add("hidden");
    txtBtn.classList.add("hidden");
    premiereBtn.classList.add("hidden");
    compressBtn.classList.add("hidden");
    spinner.classList.add("hidden");
    backToResultsBtn.classList.add("hidden");
    newBtn.classList.remove("hidden");
    jobProgress.classList.add("hidden");

    // Show video
    const mediaUrl = "/media/" + jobId;
    mediaVideo.src = mediaUrl;
    mediaVideo.style.display = "block";
    mediaAudio.style.display = "none";
    currentMedia = mediaVideo;

    // Open compress modal immediately
    openCompressModal();
}

// --- URL handlers ---
urlSubmit.addEventListener("click", () => submitUrl("transcribe"));
urlDownload.addEventListener("click", () => submitUrl("download"));

urlInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") submitUrl("transcribe");
});

async function submitUrl(action) {
    const url = urlInput.value.trim();
    if (!url) return;

    uploadProgress.classList.remove("hidden");
    uploadStatus.textContent = action === "download" ? "Downloading video..." : "Downloading audio...";
    uploadBar.style.width = "0%";

    try {
        const res = await fetch("/download", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ url, action }),
        });
        const data = await res.json();

        if (!res.ok) {
            uploadStatus.textContent = "Error: " + (data.error || "Request failed");
            return;
        }

        currentJobId = data.job_id;

        if (action === "download") {
            pollDownload(data.job_id);
        } else {
            cameFromBulk = false;
            showViewer(data.job_id, false, "");
        }
    } catch (e) {
        uploadStatus.textContent = "Request failed — check connection";
    }
}

function pollDownload(jobId) {
    const timer = setInterval(async () => {
        try {
            const res = await fetch("/status/" + jobId);
            const data = await res.json();

            if (data.status === "done") {
                clearInterval(timer);
                uploadStatus.textContent = "Starting download...";
                const a = document.createElement("a");
                a.href = "/download-file/" + jobId;
                a.click();
                setTimeout(() => {
                    fetch("/cleanup/" + jobId, { method: "POST" });
                    uploadProgress.classList.add("hidden");
                    urlInput.value = "";
                }, 3000);
            } else if (data.status === "error") {
                clearInterval(timer);
                uploadStatus.textContent = "Error: " + (data.error || "Download failed");
            }
        } catch (e) {
            // retry
        }
    }, 2000);
}

// --- Single file viewer ---
function showViewer(jobId, isVideo, name) {
    currentJobId = jobId;
    showScreen(viewerScreen);

    fileName.textContent = name;
    renderedCount = 0;
    allSegments = [];
    transcriptBody.innerHTML = "";
    copyBtn.classList.add("hidden");
    txtBtn.classList.add("hidden");
    premiereBtn.classList.add("hidden");
    compressBtn.classList.add("hidden");
    newBtn.classList.add("hidden");
    spinner.classList.remove("hidden");

    // Show/hide back button based on whether we came from bulk
    if (cameFromBulk) {
        backToResultsBtn.classList.remove("hidden");
    } else {
        backToResultsBtn.classList.add("hidden");
    }

    const mediaUrl = "/media/" + jobId;
    if (isVideo) {
        mediaVideo.src = mediaUrl;
        mediaVideo.style.display = "block";
        mediaAudio.style.display = "none";
        currentMedia = mediaVideo;
    } else {
        mediaAudio.src = mediaUrl;
        mediaAudio.style.display = "block";
        mediaVideo.style.display = "none";
        currentMedia = mediaAudio;
    }

    jobProgress.classList.remove("hidden");
    jobBar.style.width = "0%";
    jobEta.textContent = "";

    pollTimer = setInterval(() => pollStatus(jobId), 2000);
    pollStatus(jobId);
}

async function pollStatus(jobId) {
    try {
        const res = await fetch("/status/" + jobId);
        const data = await res.json();

        if (data.status === "downloading") {
            jobEta.textContent = "Downloading audio...";
            return;
        }

        if (data.filename && fileName.textContent === "") {
            fileName.textContent = data.filename;
        }

        if (data.status === "transcribing" && currentMedia === null) {
            const mediaUrl = "/media/" + jobId;
            if (data.is_video) {
                mediaVideo.src = mediaUrl;
                mediaVideo.style.display = "block";
                currentMedia = mediaVideo;
            } else {
                mediaAudio.src = mediaUrl;
                mediaAudio.style.display = "block";
                currentMedia = mediaAudio;
            }
        }

        while (renderedCount < data.segments.length) {
            const seg = data.segments[renderedCount];
            appendSegment(seg);
            renderedCount++;
        }

        jobBar.style.width = data.progress + "%";
        if (data.eta !== null && data.status === "transcribing") {
            jobEta.textContent = "~" + formatEta(data.eta) + " remaining";
        }

        if (data.status === "done") {
            clearInterval(pollTimer);
            jobProgress.classList.add("hidden");
            spinner.classList.add("hidden");
            copyBtn.classList.remove("hidden");
            txtBtn.classList.remove("hidden");
            premiereBtn.classList.remove("hidden");
            newBtn.classList.remove("hidden");
            if (data.is_video) compressBtn.classList.remove("hidden");
        } else if (data.status === "error") {
            spinner.classList.add("hidden");
            clearInterval(pollTimer);
            jobEta.textContent = "Error: " + (data.error || "Transcription failed");
            newBtn.classList.remove("hidden");
        } else if (data.status === "cancelled") {
            spinner.classList.add("hidden");
            clearInterval(pollTimer);
            jobEta.textContent = "Cancelled";
            newBtn.classList.remove("hidden");
        }
    } catch (e) {
        // Retry on next tick
    }
}

// --- Navigation buttons ---
newBtn.addEventListener("click", resetToUpload);

backToResultsBtn.addEventListener("click", () => {
    // Stop single-file polling
    if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
    }
    // Reset media
    mediaVideo.src = "";
    mediaVideo.style.display = "none";
    mediaAudio.src = "";
    mediaAudio.style.display = "none";
    currentMedia = null;

    showScreen(bulkProgressScreen);
});

function resetToUpload() {
    if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
    }
    if (bulkPollTimer) {
        clearInterval(bulkPollTimer);
        bulkPollTimer = null;
    }

    // Cleanup single job
    if (currentJobId && !cameFromBulk) {
        fetch("/cleanup/" + currentJobId, { method: "POST" });
    }
    currentJobId = null;

    // Cleanup bulk jobs
    bulkJobs.forEach((j) => {
        if (j.job_id) fetch("/cleanup/" + j.job_id, { method: "POST" });
    });
    bulkJobs = [];
    bulkFiles = [];
    cameFromBulk = false;

    // Reset media
    mediaVideo.src = "";
    mediaVideo.style.display = "none";
    mediaAudio.src = "";
    mediaAudio.style.display = "none";
    currentMedia = null;

    // Reset transcript
    transcriptBody.innerHTML = "";
    allSegments = [];
    renderedCount = 0;

    // Reset UI
    fileName.textContent = "";
    copyBtn.classList.add("hidden");
    txtBtn.classList.add("hidden");
    premiereBtn.classList.add("hidden");
    compressBtn.classList.add("hidden");
    newBtn.classList.add("hidden");
    backToResultsBtn.classList.add("hidden");
    spinner.classList.add("hidden");
    jobProgress.classList.add("hidden");
    uploadProgress.classList.add("hidden");
    urlInput.value = "";
    fileInput.value = "";

    showScreen(uploadScreen);
}

// --- Download .txt ---
txtBtn.addEventListener("click", () => {
    if (currentJobId) {
        const a = document.createElement("a");
        a.href = "/transcript-txt/" + currentJobId;
        a.click();
    }
});

// --- Premiere JSON download ---
premiereBtn.addEventListener("click", () => {
    if (currentJobId) {
        const a = document.createElement("a");
        a.href = "/premiere-json/" + currentJobId;
        a.click();
    }
});

// --- Copy transcript ---
copyBtn.addEventListener("click", () => {
    const srt = allSegments
        .map((s, i) => {
            return (
                (i + 1) + "\n" +
                formatTime(s.start) + " --> " + formatTime(s.end) + "\n" +
                s.text + "\n"
            );
        })
        .join("\n");
    navigator.clipboard.writeText(srt).then(() => {
        copyLabel.textContent = "Copied!";
        copyBtn.classList.add("copied");
        setTimeout(() => {
            copyLabel.textContent = "Copy";
            copyBtn.classList.remove("copied");
        }, 2000);
    });
});

// --- Bulk Review Screen ---
function addFilesToBulk(files) {
    const allowed = new Set([
        "mp3", "wav", "m4a", "ogg", "flac", "mp4", "webm", "mkv", "mov",
    ]);
    for (const f of files) {
        if (bulkFiles.length >= MAX_BULK_FILES) {
            showBulkError("Maximum " + MAX_BULK_FILES + " files allowed");
            break;
        }
        const ext = f.name.split(".").pop().toLowerCase();
        if (!allowed.has(ext)) {
            showBulkError("Unsupported file type: ." + ext);
            continue;
        }
        bulkFiles.push(f);
    }
}

function showBulkError(msg) {
    bulkError.textContent = msg;
    bulkError.classList.remove("hidden");
    setTimeout(() => bulkError.classList.add("hidden"), 3000);
}

function showBulkReview() {
    showScreen(bulkReviewScreen);
    renderBulkFileList();
}

function renderBulkFileList() {
    bulkFileList.innerHTML = "";
    bulkCount.textContent = bulkFiles.length + " of " + MAX_BULK_FILES + " files";

    bulkFiles.forEach((f, i) => {
        const row = document.createElement("div");
        row.className = "bulk-file-row";
        row.innerHTML =
            '<div class="bulk-file-info">' +
            '<span class="bulk-file-name">' + escapeHtml(f.name) + "</span>" +
            '<span class="bulk-file-size">' + formatSize(f.size) + "</span>" +
            "</div>" +
            '<button class="bulk-remove-btn" data-index="' + i + '">&times;</button>';
        bulkFileList.appendChild(row);
    });

    // Attach remove handlers
    bulkFileList.querySelectorAll(".bulk-remove-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
            const idx = parseInt(btn.dataset.index);
            bulkFiles.splice(idx, 1);
            renderBulkFileList();
        });
    });

    bulkStartBtn.disabled = bulkFiles.length === 0;
}

// Drag more files onto bulk review
bulkDropZone.addEventListener("dragover", (e) => {
    e.preventDefault();
    bulkDropZone.classList.add("drag-over");
});
bulkDropZone.addEventListener("dragleave", () => {
    bulkDropZone.classList.remove("drag-over");
});
bulkDropZone.addEventListener("drop", (e) => {
    e.preventDefault();
    bulkDropZone.classList.remove("drag-over");
    addFilesToBulk(Array.from(e.dataTransfer.files));
    renderBulkFileList();
});

bulkCancelBtn.addEventListener("click", () => {
    bulkFiles = [];
    showScreen(uploadScreen);
});

bulkStartBtn.addEventListener("click", startBulkTranscription);

async function startBulkTranscription() {
    if (bulkFiles.length === 0) return;

    bulkStartBtn.disabled = true;
    bulkStartBtn.textContent = "Uploading...";

    const form = new FormData();
    bulkFiles.forEach((f) => form.append("files", f));

    try {
        const res = await fetch("/upload-bulk", { method: "POST", body: form });
        const data = await res.json();

        if (!res.ok) {
            showBulkError(data.error || "Upload failed");
            bulkStartBtn.disabled = false;
            bulkStartBtn.textContent = "Start Transcription";
            return;
        }

        bulkJobs = data.jobs.map((j) => ({
            job_id: j.job_id,
            filename: j.filename,
            is_video: j.is_video,
            error: j.error || null,
            status: j.error ? "error" : "transcribing",
            progress: 0,
            eta: null,
        }));

        showBulkProgress();
    } catch (e) {
        showBulkError("Upload failed — check connection");
        bulkStartBtn.disabled = false;
        bulkStartBtn.textContent = "Start Transcription";
    }
}

// --- Bulk Progress Screen ---
function showBulkProgress() {
    showScreen(bulkProgressScreen);
    renderBulkProgress();
    bulkPollTimer = setInterval(pollBulkStatus, 2000);
    pollBulkStatus();
}

function renderBulkProgress() {
    bulkProgressList.innerHTML = "";

    const doneCount = bulkJobs.filter(
        (j) => j.status === "done" || j.status === "cancelled" || j.status === "error"
    ).length;
    bulkProgressStatus.textContent = doneCount + " of " + bulkJobs.length + " complete";

    bulkJobs.forEach((j, i) => {
        const row = document.createElement("div");
        row.className = "bulk-progress-row";
        row.dataset.index = i;

        let statusHtml = "";
        if (j.status === "done") {
            statusHtml =
                '<button class="bulk-view-btn" data-index="' + i + '">View</button>';
        } else if (j.status === "cancelled") {
            statusHtml = '<span class="bulk-status-text cancelled">Cancelled</span>';
        } else if (j.status === "error") {
            statusHtml =
                '<span class="bulk-status-text error">' +
                escapeHtml(j.error || "Error") +
                "</span>";
        } else {
            statusHtml =
                '<div class="bulk-progress-info">' +
                '<div class="progress-bar"><div class="progress-fill" style="width:' +
                j.progress +
                '%"></div></div>' +
                '<span class="bulk-eta">' +
                (j.eta !== null ? "~" + formatEta(j.eta) : "") +
                "</span>" +
                "</div>" +
                '<button class="bulk-cancel-one-btn" data-index="' +
                i +
                '">Cancel</button>';
        }

        row.innerHTML =
            '<span class="bulk-file-name">' +
            escapeHtml(j.filename) +
            "</span>" +
            '<div class="bulk-row-right">' +
            statusHtml +
            "</div>";

        bulkProgressList.appendChild(row);
    });

    // Attach view handlers
    bulkProgressList.querySelectorAll(".bulk-view-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
            const idx = parseInt(btn.dataset.index);
            const j = bulkJobs[idx];
            cameFromBulk = true;
            showViewer(j.job_id, j.is_video, j.filename);
        });
    });

    // Attach cancel-one handlers
    bulkProgressList.querySelectorAll(".bulk-cancel-one-btn").forEach((btn) => {
        btn.addEventListener("click", async () => {
            const idx = parseInt(btn.dataset.index);
            const j = bulkJobs[idx];
            if (j.job_id) {
                await fetch("/cancel/" + j.job_id, { method: "POST" });
                j.status = "cancelled";
                renderBulkProgress();
            }
        });
    });

    // Hide cancel all if everything is done
    const allDone = bulkJobs.every(
        (j) => j.status === "done" || j.status === "cancelled" || j.status === "error"
    );
    if (allDone) {
        bulkCancelAllBtn.classList.add("hidden");
    } else {
        bulkCancelAllBtn.classList.remove("hidden");
    }
}

async function pollBulkStatus() {
    let changed = false;
    for (const j of bulkJobs) {
        if (!j.job_id) continue;
        if (j.status === "done" || j.status === "cancelled" || j.status === "error") continue;

        try {
            const res = await fetch("/status/" + j.job_id);
            const data = await res.json();

            if (data.status !== j.status || data.progress !== j.progress) {
                changed = true;
            }
            j.status = data.status;
            j.progress = data.progress;
            j.eta = data.eta;
            if (data.error) j.error = data.error;
        } catch (e) {
            // retry next tick
        }
    }

    if (changed) renderBulkProgress();

    // Stop polling when all done
    const allDone = bulkJobs.every(
        (j) => j.status === "done" || j.status === "cancelled" || j.status === "error"
    );
    if (allDone && bulkPollTimer) {
        clearInterval(bulkPollTimer);
        bulkPollTimer = null;
        renderBulkProgress();
    }
}

bulkCancelAllBtn.addEventListener("click", async () => {
    for (const j of bulkJobs) {
        if (
            j.job_id &&
            j.status !== "done" &&
            j.status !== "cancelled" &&
            j.status !== "error"
        ) {
            await fetch("/cancel/" + j.job_id, { method: "POST" });
        }
    }
    if (bulkPollTimer) {
        clearInterval(bulkPollTimer);
        bulkPollTimer = null;
    }
    // Cleanup all jobs
    for (const j of bulkJobs) {
        if (j.job_id) fetch("/cleanup/" + j.job_id, { method: "POST" });
    }
    bulkJobs = [];
    bulkFiles = [];
    cameFromBulk = false;
    showScreen(uploadScreen);
});

// --- Helpers ---
function appendSegment(seg) {
    allSegments.push(seg);
    const div = document.createElement("div");
    div.className = "segment";
    div.innerHTML =
        '<span class="segment-time">' + formatTimeDisplay(seg.start) + "</span>" +
        '<span class="segment-text">' + escapeHtml(seg.text) + "</span>";
    div.addEventListener("click", () => {
        if (currentMedia) {
            currentMedia.currentTime = seg.start;
            currentMedia.play();
        }
    });
    transcriptBody.appendChild(div);
    transcriptBody.scrollTop = transcriptBody.scrollHeight;
}

function formatTime(seconds) {
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = Math.floor(seconds % 60);
    const ms = Math.round((seconds % 1) * 1000);
    return (
        h.toString().padStart(2, "0") + ":" +
        m.toString().padStart(2, "0") + ":" +
        s.toString().padStart(2, "0") + "," +
        ms.toString().padStart(3, "0")
    );
}

function formatTimeDisplay(seconds) {
    const m = Math.floor(seconds / 60);
    const s = Math.floor(seconds % 60);
    const ms = Math.floor((seconds % 1) * 100);
    return (
        m.toString().padStart(2, "0") + ":" +
        s.toString().padStart(2, "0") + "." +
        ms.toString().padStart(2, "0")
    );
}

function formatEta(seconds) {
    if (seconds < 60) return Math.round(seconds) + "s";
    const m = Math.floor(seconds / 60);
    const s = Math.round(seconds % 60);
    return m + "m " + s + "s";
}

function formatSize(bytes) {
    if (bytes < 1024) return bytes + " B";
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
    return (bytes / (1024 * 1024)).toFixed(1) + " MB";
}

function escapeHtml(text) {
    const el = document.createElement("span");
    el.textContent = text;
    return el.innerHTML;
}

// --- Video Compression ---
compressBtn.addEventListener("click", openCompressModal);
compressClose.addEventListener("click", closeCompressModal);
compressModal.addEventListener("click", (e) => {
    if (e.target === compressModal) closeCompressModal();
});

async function openCompressModal() {
    if (!currentJobId) return;

    // Reset modal state
    compressOptions.classList.remove("hidden");
    compressProgressSection.classList.add("hidden");
    compressDoneSection.classList.add("hidden");
    compressOptions.innerHTML = '<p style="color:#888;font-size:0.85rem">Loading file info...</p>';
    compressModal.classList.remove("hidden");

    try {
        const res = await fetch("/file-info/" + currentJobId);
        const data = await res.json();
        if (!res.ok) {
            compressOptions.innerHTML = '<p style="color:#e74c3c;font-size:0.85rem">Could not load file info</p>';
            return;
        }

        const size = data.size;
        compressOriginalSize.textContent = "Original: " + formatSize(size);

        const options = [
            { label: "Compress to 1/2", ratio: 0.5, est: size * 0.5 },
            { label: "Compress to 1/3", ratio: 0.33, est: size * 0.33 },
            { label: "Compress to 1/4", ratio: 0.25, est: size * 0.25 },
        ];

        compressOptions.innerHTML = "";
        options.forEach((opt) => {
            const div = document.createElement("div");
            div.className = "compress-option";
            div.innerHTML =
                '<span class="compress-option-label">' + opt.label + "</span>" +
                '<span class="compress-option-size">~' + formatSize(opt.est) + "</span>";
            div.addEventListener("click", () => startCompression(opt.ratio, opt.label));
            compressOptions.appendChild(div);
        });
    } catch (e) {
        compressOptions.innerHTML = '<p style="color:#e74c3c;font-size:0.85rem">Failed to load file info</p>';
    }
}

function closeCompressModal() {
    compressModal.classList.add("hidden");
    if (compressPollTimer) {
        clearInterval(compressPollTimer);
        compressPollTimer = null;
    }
    // Cleanup if compression was in progress
    if (currentCompId) {
        fetch("/compress-cancel/" + currentCompId, { method: "POST" });
        fetch("/compress-cleanup/" + currentCompId, { method: "POST" });
        currentCompId = null;
    }
    // Show compress button so user can reopen
    if (currentJobId) {
        compressBtn.classList.remove("hidden");
    }
}

async function startCompression(ratio, label) {
    compressOptions.classList.add("hidden");
    compressProgressSection.classList.remove("hidden");
    compressDoneSection.classList.add("hidden");
    compressProgressText.textContent = label + "...";
    compressProgressPct.textContent = "0%";
    compressBarEl.style.width = "0%";

    try {
        const res = await fetch("/compress/" + currentJobId, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ratio }),
        });
        const data = await res.json();
        if (!res.ok) {
            compressProgressText.textContent = "Error: " + (data.error || "Failed");
            return;
        }

        currentCompId = data.comp_id;
        compressPollTimer = setInterval(() => pollCompressStatus(data.comp_id), 1000);
    } catch (e) {
        compressProgressText.textContent = "Compression failed";
    }
}

compressCancelBtn.addEventListener("click", () => {
    if (currentCompId) {
        fetch("/compress-cancel/" + currentCompId, { method: "POST" });
    }
    if (compressPollTimer) {
        clearInterval(compressPollTimer);
        compressPollTimer = null;
    }
    compressProgressText.textContent = "Cancelled";
    compressCancelBtn.classList.add("hidden");
    setTimeout(() => {
        if (currentCompId) {
            fetch("/compress-cleanup/" + currentCompId, { method: "POST" });
            currentCompId = null;
        }
        compressCancelBtn.classList.remove("hidden");
        compressOptions.classList.remove("hidden");
        compressProgressSection.classList.add("hidden");
    }, 1000);
});

async function pollCompressStatus(compId) {
    try {
        const res = await fetch("/compress-status/" + compId);
        const data = await res.json();

        compressBarEl.style.width = data.progress + "%";
        compressProgressPct.textContent = Math.round(data.progress) + "%";

        if (data.status === "done") {
            clearInterval(compressPollTimer);
            compressPollTimer = null;
            compressProgressSection.classList.add("hidden");
            compressDoneSection.classList.remove("hidden");
            compressResultText.textContent = "Compressed: " + formatSize(data.output_size);
        } else if (data.status === "error") {
            clearInterval(compressPollTimer);
            compressPollTimer = null;
            compressProgressText.textContent = "Error: " + (data.error || "Failed");
        } else if (data.status === "cancelled") {
            clearInterval(compressPollTimer);
            compressPollTimer = null;
            compressProgressText.textContent = "Cancelled";
        }
    } catch (e) {
        // retry next tick
    }
}

compressDownloadBtn.addEventListener("click", () => {
    if (currentCompId) {
        const a = document.createElement("a");
        a.href = "/download-compressed/" + currentCompId;
        a.click();
        // Cleanup after a delay
        setTimeout(() => {
            fetch("/compress-cleanup/" + currentCompId, { method: "POST" });
            currentCompId = null;
            compressModal.classList.add("hidden");
        }, 3000);
    }
});

compressAnotherBtn.addEventListener("click", () => {
    // Cleanup previous compression
    if (currentCompId) {
        fetch("/compress-cleanup/" + currentCompId, { method: "POST" });
        currentCompId = null;
    }
    compressDoneSection.classList.add("hidden");
    compressOptions.classList.remove("hidden");
    compressProgressSection.classList.add("hidden");
});
