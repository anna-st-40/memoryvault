# worker

Background processing service. Runs three independent loops, each polling the database (every `WORKER_POLL_INTERVAL` seconds, default 5):

| Loop | Thread | Handles |
|---|---|---|
| Ingest | main thread + pool of `SCAN_INGEST_CONCURRENCY` (default 4) | ScanJob ingest stage, in parallel |
| Transcription | `transcribe` | RetranscribeJob first, then ScanJob transcription, one at a time |
| Indexing | `indexing` | MapLayoutJob, EmbeddingJob |

### 1. ScanJob — Video Ingestion & Transcription

A ScanJob goes through two stages, so every new file appears in the library within seconds and only waits in line for its transcript:

```
pending → ingesting → queued → transcribing → done
              ↘ duplicate / error     ↘ error
```

**Ingest** (parallel):
1. **Stability check + hash** — skip files still being copied; content-based dedup (identical files ingested at the same time are serialized by a per-hash lock)
2. **Prepare** — remux MTS → MP4, move from `new/` to `raw/`, archive original to `originals/`
3. **DB insert** — create the `Video` record (duration and creation date via ffprobe), transcript left empty
4. **Thumbnail** — extract JPEG at 2.5s via ffmpeg

Each stage's timing is recorded on the job: ingest is `started_at → ingested_at`, waiting in the queue is `ingested_at → transcribe_started_at`, and transcription is `transcribe_started_at → finished_at`. The Jobs page shows all three.

**Transcription** (serial; shares one WhisperX large-v3 model, CPU by default):
5. **Transcribe** — fill in `transcript_text` and `TranscriptSegment` records, then queue an EmbeddingJob

### 2. MapLayoutJob — Semantic Map Layout

Queued automatically (as `incremental`) whenever a batch of embedding jobs finishes, at most one pending at a time; the sidebar's "Rebuild semantic map" queues a `full` one. For each pending `MapLayoutJob`:
- Build one vector per video by averaging its transcript chunk embeddings (from the EmbeddingJob; no model runs here). Videos without embedded chunks are left off the map
- Project the vectors to 3D with PCA and cluster them with KMeans
- Populate `VideoSemanticIndex` for the semantic map visualization

Every run lays out every video, since PCA and KMeans are fit on the whole set. `incremental` only skips recomputing vectors for videos whose chunk embeddings are unchanged; `full` recomputes all of them.

### 3. EmbeddingJob — Transcript Embedding

For each pending `EmbeddingJob`:
- **Chunking** — split video transcript into overlapping chunks
- **Embedding** — compute embeddings for each chunk via `memoryvault_shared.embeddings`, the only place documents are embedded. RAG search and the semantic map both read these vectors
- **Storage** — save chunks and embeddings to database for retrieval

On startup, jobs interrupted by a crash are reset: `ingesting` scan jobs go back to `pending` (ingest is safe to repeat), `transcribing` ones go back to `queued`.

## Key files

```
app/
  main.py                 — ingest dispatcher, transcription and indexing loops
  services/
    scanner.py            — ScanJob ingest/transcribe stages, re-transcription
    map_layout.py         — MapLayoutJob semantic map layout
    chunker.py            — transcript chunking
    chunk_embedder.py     — embedding generation for transcript chunks
```