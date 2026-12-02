"""Semantic map layout.

The map runs no model of its own. Each video's vector is the normalised mean of
its transcript chunk embeddings (written by the embedding job, see
memoryvault_shared.embeddings), and those vectors are projected to 3D with PCA
and clustered with KMeans. Videos without embedded chunks are left off the map.

PCA and KMeans are fit on the whole set, so every run lays out every video;
`incremental` only skips recomputing vectors whose chunk embeddings are unchanged.
The worker queues an incremental run whenever embedding jobs finish.
"""

import hashlib
from collections import defaultdict
from datetime import datetime, timezone

import numpy as np
from sqlalchemy.orm import Session

from memoryvault_shared import models
from memoryvault_shared.embeddings import (
    EMBEDDING_MODEL,
    current_chunk_embeddings,
    decode_vector,
    encode_vector,
)

# Note: Increment the version when making changes that affect the geometry or embedding semantics, so every video's layout is recomputed.
PIPELINE_VERSION = "v2"


def _chunk_fingerprints(db: Session) -> dict[int, str]:
    """Per video, a hash of which chunk embeddings exist; changes whenever chunks are re-embedded."""
    rows = (
        current_chunk_embeddings(
            db,
            models.TranscriptChunk.video_id,
            models.TranscriptChunk.id,
            models.TranscriptChunk.embedded_at,
        )
        .order_by(models.TranscriptChunk.video_id, models.TranscriptChunk.chunk_index)
        .all()
    )
    parts: dict[int, list[str]] = defaultdict(list)
    for video_id, chunk_id, embedded_at in rows:
        parts[video_id].append(f"{chunk_id}@{embedded_at}")
    return {
        video_id: hashlib.sha256(f"{EMBEDDING_MODEL}|{','.join(p)}".encode()).hexdigest()
        for video_id, p in parts.items()
    }


def _video_vectors(db: Session, video_ids: list[int]) -> dict[int, np.ndarray]:
    """Normalised mean of each video's chunk embeddings."""
    if not video_ids:
        return {}
    rows = current_chunk_embeddings(
        db, models.TranscriptChunk.video_id, models.TranscriptChunk.embedding_json
    ).filter(models.TranscriptChunk.video_id.in_(video_ids))

    grouped: dict[int, list[np.ndarray]] = defaultdict(list)
    for video_id, raw in rows:
        vec = decode_vector(raw)
        if vec is not None:
            grouped[video_id].append(vec)

    result: dict[int, np.ndarray] = {}
    for video_id, vecs in grouped.items():
        mean = np.mean(vecs, axis=0)
        norm = np.linalg.norm(mean)
        if norm > 0:
            result[video_id] = mean / norm
    return result


def _project(vectors: np.ndarray) -> tuple[np.ndarray, list[int]]:
    """3D PCA coordinates and KMeans cluster labels for each row."""
    from sklearn.cluster import KMeans
    from sklearn.decomposition import PCA

    n_points = len(vectors)
    coords = np.zeros((n_points, 3))
    if n_points == 1:
        return coords, [0]

    # PCA can't produce more components than there are samples; pad the rest with zeros.
    n_components = min(3, n_points, vectors.shape[1])
    coords[:, :n_components] = PCA(n_components=n_components, random_state=42).fit_transform(vectors)

    if n_points < 4:
        return coords, [0] * n_points
    k = min(max(2, int(n_points ** 0.5)), 8, n_points)
    labels = KMeans(n_clusters=k, random_state=42, n_init="auto").fit_predict(vectors).tolist()
    return coords, labels


def compute_map_layout(db: Session, mode: str = "incremental") -> dict:
    full = mode == "full"
    fingerprints = _chunk_fingerprints(db)
    rows_by_video_id = {row.video_id: row for row in db.query(models.VideoSemanticIndex).all()}

    def is_current(video_id: int) -> bool:
        row = rows_by_video_id.get(video_id)
        return (
            row is not None
            and row.source_hash == fingerprints[video_id]
            and row.index_version == PIPELINE_VERSION
            and row.embedding_model == EMBEDDING_MODEL
            and row.map_z is not None
        )

    reused: dict[int, np.ndarray] = {}
    stale_ids: list[int] = []
    for video_id in fingerprints:
        vec = None if full or not is_current(video_id) else decode_vector(rows_by_video_id[video_id].embedding_json)
        if vec is None:
            stale_ids.append(video_id)
        else:
            reused[video_id] = vec
    removed_ids = [vid for vid in rows_by_video_id if vid not in fingerprints]
    now = datetime.now(timezone.utc)

    result = {
        "mode": "full" if full else "incremental",
        "total_videos_considered": len(fingerprints),
        "videos_recomputed": 0,
        "points_written": 0,
        "model_name": EMBEDDING_MODEL,
        "index_version": PIPELINE_VERSION,
        "computed_at": now.isoformat(),
    }
    if not stale_ids and not removed_ids:
        return result

    vectors = reused | _video_vectors(db, stale_ids)

    for video_id in removed_ids:
        db.delete(rows_by_video_id.pop(video_id))

    video_ids = sorted(vectors)
    if video_ids:
        coords, labels = _project(np.stack([vectors[vid] for vid in video_ids]))
        for i, video_id in enumerate(video_ids):
            row = rows_by_video_id.get(video_id)
            if row is None:
                row = models.VideoSemanticIndex(video_id=video_id)
                db.add(row)
            row.map_x, row.map_y, row.map_z = (float(c) for c in coords[i])
            row.cluster_id = int(labels[i])
            row.cluster_label = f"Cluster {int(labels[i])}"
            row.embedding_json = encode_vector(vectors[video_id])
            row.embedding_dim = len(vectors[video_id])
            row.embedding_model = EMBEDDING_MODEL
            row.summary_text = None
            row.source_hash = fingerprints[video_id]
            row.index_version = PIPELINE_VERSION
            row.indexed_at = now

    db.commit()

    result["videos_recomputed"] = len(stale_ids)
    result["points_written"] = len(video_ids)
    return result
