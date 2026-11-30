import logging
from datetime import datetime, timezone

from sqlalchemy.orm import Session

from memoryvault_shared import models
from memoryvault_shared.embeddings import EMBEDDING_MODEL, embed_documents, encode_vector

logger = logging.getLogger(__name__)


def embed_chunks_for_video(video_id: int, db: Session) -> dict[str, int]:
    """
    Embeds all TranscriptChunk rows with embedding_status='pending' for video_id.
    Returns {"embedded": n, "errors": m}.
    """
    chunks = (
        db.query(models.TranscriptChunk)
        .filter(
            models.TranscriptChunk.video_id == video_id,
            models.TranscriptChunk.embedding_status == "pending",
        )
        .all()
    )

    if not chunks:
        return {"embedded": 0, "errors": 0}

    try:
        vectors = embed_documents([c.text for c in chunks])
    except Exception as exc:
        logger.exception("Batch encode failed for video %d: %s", video_id, exc)
        for chunk in chunks:
            chunk.embedding_status = "error"
        db.commit()
        return {"embedded": 0, "errors": len(chunks)}

    now = datetime.now(timezone.utc)
    for chunk, vec in zip(chunks, vectors):
        chunk.embedding_json = encode_vector(vec)
        chunk.embedding_model = EMBEDDING_MODEL
        chunk.embedding_dim = len(vec)
        chunk.embedding_status = "done"
        chunk.embedded_at = now

    db.commit()
    logger.info("video %d: embedded %d chunks", video_id, len(chunks))
    return {"embedded": len(chunks), "errors": 0}
