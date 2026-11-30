from __future__ import annotations

import json
from pathlib import Path

import faiss
import numpy as np

from rag.models import Chunk, SearchHit


class FaissStore:
    """Thin wrapper around FAISS with chunk metadata persistence.

    English: Stores vectors in FAISS and chunk metadata in JSON.
    中文: 向量存到 FAISS，文字與來源 metadata 存到 JSON。
    """

    def __init__(self, dim: int) -> None:
        self.dim = dim
        self.index = faiss.IndexFlatIP(dim)
        self.chunks: list[Chunk] = []
        self._embeddings: np.ndarray | None = None

    @staticmethod
    def _normalize(vectors: np.ndarray) -> np.ndarray:
        """L2-normalize vectors for inner-product similarity search.

        English: With normalization, inner product approximates cosine similarity.
        中文: 正規化後用內積搜尋，可近似 cosine similarity。
        """

        norms = np.linalg.norm(vectors, axis=1, keepdims=True)
        norms[norms == 0] = 1e-12
        return vectors / norms

    def _rebuild_index(self) -> None:
        """Rebuild the FAISS index from stored embeddings."""

        self.index = faiss.IndexFlatIP(self.dim)
        if self._embeddings is None or len(self._embeddings) == 0:
            return
        normalized = self._normalize(self._embeddings.astype("float32"))
        self.index.add(normalized)

    def add(self, embeddings: list[list[float]], chunks: list[Chunk]) -> None:
        """Add embeddings and matching chunk metadata into the index.

        English: Embedding count must match chunk count one-to-one.
        中文: 向量數量必須與 chunk 數量一一對應。
        """

        if len(embeddings) != len(chunks):
            raise ValueError("embeddings and chunks length mismatch")
        if not embeddings:
            return

        arr = np.array(embeddings, dtype="float32")
        if arr.shape[1] != self.dim:
            raise ValueError(f"embedding dim {arr.shape[1]} does not match index dim {self.dim}")
        arr = self._normalize(arr)
        self.index.add(arr)
        self.chunks.extend(chunks)
        if self._embeddings is None:
            self._embeddings = arr.copy()
        else:
            self._embeddings = np.vstack([self._embeddings, arr])

    def list_sources(self) -> list[str]:
        """Return unique document source names in stable order."""

        seen: set[str] = set()
        sources: list[str] = []
        for chunk in self.chunks:
            if chunk.source not in seen:
                seen.add(chunk.source)
                sources.append(chunk.source)
        return sources

    def file_hashes(self) -> dict[str, str]:
        """Return `{file_hash: source}` for documents whose upload hash is known."""

        hashes: dict[str, str] = {}
        for chunk in self.chunks:
            if chunk.file_hash and chunk.file_hash not in hashes:
                hashes[chunk.file_hash] = chunk.source
        return hashes

    def remove_source(self, source: str) -> int:
        """Remove all chunks (and vectors) for one document source.

        English: Rebuilds FAISS index from remaining embeddings.
        中文: 移除指定來源後，會用剩餘向量重建 FAISS 索引。
        """

        if not self.chunks:
            return 0
        if self._embeddings is not None and len(self._embeddings) != len(self.chunks):
            raise ValueError(
                f"index is out of sync: {len(self.chunks)} chunks but {len(self._embeddings)} vectors. "
                "Re-ingest the PDFs to rebuild it."
            )

        keep_indices = [i for i, chunk in enumerate(self.chunks) if chunk.source != source]
        removed = len(self.chunks) - len(keep_indices)
        if removed == 0:
            return 0

        self.chunks = [self.chunks[i] for i in keep_indices]
        if self._embeddings is not None:
            self._embeddings = self._embeddings[keep_indices]
        self._rebuild_index()
        return removed

    def search(
        self,
        embedding: list[float],
        top_k: int = 5,
        source_filter: set[str] | None = None,
    ) -> list[SearchHit]:
        """Search top-k nearest chunks for a query embedding.

        English: Returns chunk objects plus similarity score.
        中文: 回傳包含 chunk 與相似度分數的搜尋結果。
        """

        if self.index.ntotal == 0:
            return []
        query = np.array([embedding], dtype="float32")
        if query.shape[1] != self.dim:
            raise ValueError(f"query dim {query.shape[1]} does not match index dim {self.dim}")
        query = self._normalize(query)

        if source_filter:
            return self._search_subset(query[0], top_k, source_filter)

        scores, ids = self.index.search(query, min(top_k, self.index.ntotal))
        return [
            SearchHit(chunk=self.chunks[idx], score=float(score))
            for score, idx in zip(scores[0], ids[0])
            if idx >= 0
        ]

    def _search_subset(self, query: np.ndarray, top_k: int, source_filter: set[str]) -> list[SearchHit]:
        """Exact search over only the chunks of the given documents.

        English: Searching the whole index and filtering afterwards can
        return too few hits (or none) for a small document in a large
        library, because its chunks never make the global top-N. Scoring
        just that document's vectors avoids that and is cheap at this size.
        中文: 先全域搜尋再過濾，小文件的 chunk 可能進不了前 N 名而被漏掉；
        直接只對指定文件的向量計分可避免這個問題。
        """

        ids = [i for i, chunk in enumerate(self.chunks) if chunk.source in source_filter]
        if not ids:
            return []
        if self._embeddings is None or len(self._embeddings) != len(self.chunks):
            self._embeddings = self.index.reconstruct_n(0, self.index.ntotal)
        vectors = self._normalize(np.asarray(self._embeddings[ids], dtype="float32"))
        scores = vectors @ query
        order = np.argsort(-scores)[:top_k]
        return [SearchHit(chunk=self.chunks[ids[i]], score=float(scores[i])) for i in order]

    def save(self, out_dir: str) -> None:
        """Persist FAISS index and metadata files.

        English: Writes `index.faiss`, `chunks.json`, and optional `embeddings.npy`.
        中文: 會輸出 `index.faiss`、`chunks.json`，以及可選的 `embeddings.npy`。
        """

        path = Path(out_dir)
        path.mkdir(parents=True, exist_ok=True)

        faiss.write_index(self.index, str(path / "index.faiss"))
        with (path / "chunks.json").open("w", encoding="utf-8") as f:
            json.dump([c.__dict__ for c in self.chunks], f, ensure_ascii=False, indent=2)
        if self._embeddings is not None and len(self._embeddings) > 0:
            np.save(path / "embeddings.npy", self._embeddings)

    @classmethod
    def load(cls, in_dir: str, dim: int) -> "FaissStore":
        """Load index and metadata from disk.

        English: Raises file errors when required files are missing.
        中文: 若必要檔案不存在，會拋出檔案錯誤。
        """

        path = Path(in_dir)
        if not (path / "index.faiss").exists():
            raise FileNotFoundError(f"Missing FAISS index at {(path / 'index.faiss')}")
        if not (path / "chunks.json").exists():
            raise FileNotFoundError(f"Missing chunks metadata at {(path / 'chunks.json')}")

        index = faiss.read_index(str(path / "index.faiss"))
        # Trust the dimension stored in the index over the configured one: an
        # index built with a different embedding model (e.g. 1024-d vs the
        # 768-d default) would otherwise crash FAISS on rebuild/delete.
        store = cls(dim=index.d)
        store.index = index
        with (path / "chunks.json").open("r", encoding="utf-8") as f:
            raw_chunks = json.load(f)
        store.chunks = [Chunk(**item) for item in raw_chunks]

        embeddings_path = path / "embeddings.npy"
        embeddings = np.load(embeddings_path) if embeddings_path.exists() else None
        if embeddings is None or len(embeddings) != index.ntotal or embeddings.shape[1] != index.d:
            # Missing or stale embeddings.npy (older indexes): recover the
            # vectors from the flat index itself so delete/rebuild keeps the
            # right vectors instead of dropping or mismatching them.
            embeddings = index.reconstruct_n(0, index.ntotal) if index.ntotal else None
        store._embeddings = embeddings
        return store
