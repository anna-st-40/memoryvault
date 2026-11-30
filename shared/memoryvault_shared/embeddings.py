"""The single embedding pathway shared by RAG and the semantic map.

Transcript chunks are the only documents that get embedded (by the worker's
embedding job). Everything else derives from those stored vectors: RAG retrieval searches
them directly, and the semantic map averages them into one vector per video.
Queries are embedded here too, so every vector in the system comes from the same
model with the same settings.

Callers need sentence-transformers and numpy installed; both are imported lazily
so importing this module stays cheap.
"""

from __future__ import annotations

import json
import logging
import os
from typing import TYPE_CHECKING

from sqlalchemy.orm import Query, Session

from memoryvault_shared import models

if TYPE_CHECKING:
    import numpy as np
    from sentence_transformers import SentenceTransformer

logger = logging.getLogger(__name__)

EMBEDDING_MODEL = os.getenv("EMBEDDING_MODEL") or "microsoft/harrier-oss-v1-0.6b"

# Asymmetric models expect an instruction on the query side; documents get no prefix.
_QUERY_PREFIXES = {
    "harrier": "Instruct: Retrieve semantically similar text\nQuery: ",
    "BAAI/bge": "Represent this sentence for searching relevant passages: ",
}

_model_cache: dict[str, SentenceTransformer] = {}


def get_model(model_name: str = EMBEDDING_MODEL) -> SentenceTransformer:
    if model_name not in _model_cache:
        from sentence_transformers import SentenceTransformer  # noqa: PLC0415

        logger.info("Loading embedding model '%s'...", model_name)
        _model_cache[model_name] = SentenceTransformer(
            model_name, model_kwargs={"dtype": "auto"}
        )
    return _model_cache[model_name]


def embed_documents(texts: list[str], batch_size: int = 32) -> np.ndarray:
    """Embed document texts. Returns an L2-normalised float32 matrix, one row per text."""
    import numpy as np  # noqa: PLC0415

    vectors = get_model().encode(
        texts,
        batch_size=batch_size,
        normalize_embeddings=True,
        convert_to_numpy=True,
        show_progress_bar=False,
    )
    return vectors.astype(np.float32, copy=False)


def embed_query(text: str) -> np.ndarray:
    """Embed a search query with the model's query instruction. Returns an L2-normalised vector."""
    prefix = next(
        (p for key, p in _QUERY_PREFIXES.items() if key in EMBEDDING_MODEL), ""
    )
    return embed_documents([prefix + text])[0]


def encode_vector(vector: np.ndarray | list[float]) -> str:
    values = vector.tolist() if hasattr(vector, "tolist") else list(vector)
    return json.dumps(values)


def decode_vector(raw: str | None) -> np.ndarray | None:
    """Parse a stored JSON vector; None when missing or malformed."""
    import numpy as np  # noqa: PLC0415

    if not raw:
        return None
    try:
        return np.asarray(json.loads(raw), dtype=np.float32)
    except (ValueError, TypeError):
        return None


def current_chunk_embeddings(db: Session, *columns) -> Query:
    """Query TranscriptChunk rows (or the given columns) embedded with the active model."""
    return db.query(*(columns or (models.TranscriptChunk,))).filter(
        models.TranscriptChunk.embedding_status == "done",
        models.TranscriptChunk.embedding_model == EMBEDDING_MODEL,
    )
