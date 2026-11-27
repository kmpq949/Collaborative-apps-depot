"""Local SSD project workspace, DuckDB session helper, atomic Parquet cache publishing, and lineage."""

from __future__ import annotations

import hashlib
import json
import os
import platform
import shutil
import sys
import tempfile
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Optional

import duckdb

from hci_profiler import APP_NAME, __version__
from hci_profiler.core.models import FeatureMetadata, ProjectConfig


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def estimate_matrix_memory_mb(n_rows: int, n_features: int, bytes_per_val: int = 8) -> float:
    """Estimate dense matrix RAM footprint in MiB."""
    return (max(0, int(n_rows)) * max(0, int(n_features)) * bytes_per_val) / (1024.0 * 1024.0)


def collect_software_versions() -> dict[str, str]:
    """Record runtime and key library versions for reproducible manifests."""
    versions = {
        "app_name": APP_NAME,
        "app_version": __version__,
        "python": sys.version.split()[0],
        "platform": platform.platform(),
    }
    for pkg in ("duckdb", "pyarrow", "numpy", "scipy", "sklearn", "matplotlib", "openpyxl", "umap", "PySide6", "phate"):
        try:
            mod = __import__(pkg)
            versions[pkg] = getattr(mod, "__version__", "installed")
        except Exception:
            versions[pkg] = "not_installed"
    return versions


def atomic_write_json(target: Path, payload: Any) -> Path:
    """Atomically write JSON via temporary file in the same directory and os.replace."""
    target.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=f".{target.name}.", suffix=".tmp", dir=str(target.parent))
    tmp_path = Path(tmp_name)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(payload, fh, indent=2, default=str)
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp_path, target)
    except Exception:
        if tmp_path.exists():
            tmp_path.unlink(missing_ok=True)
        raise
    return target


def atomic_publish_file(staging_path: Path, target_path: Path) -> Path:
    """Atomically replace target_path with staging_path only after complete generation."""
    target_path.parent.mkdir(parents=True, exist_ok=True)
    os.replace(staging_path, target_path)
    return target_path


class ProjectWorkspace:
    """Manages a local SSD workspace directory for caching Parquet tables, DuckDB queries, and project state."""

    def __init__(self, workspace_dir: str | Path, config: Optional[ProjectConfig] = None):
        self.root = Path(workspace_dir).expanduser().resolve()
        self.cache_dir = self.root / "cache"
        self.staging_dir = self.root / "staging"
        self.exports_dir = self.root / "exports"
        self.temp_dir = self.root / "duckdb_tmp"
        self.presets_dir = self.root / "presets"

        for d in (self.root, self.cache_dir, self.staging_dir, self.exports_dir, self.temp_dir, self.presets_dir):
            d.mkdir(parents=True, exist_ok=True)

        if config is not None:
            self.config = config
            self.config.workspace_dir = str(self.root)
            if not self.config.created_at:
                self.config.created_at = utc_now_iso()
        elif self.project_file.exists():
            self.config = self.load_config()
            self.config.workspace_dir = str(self.root)
        else:
            self.config = ProjectConfig(
                workspace_dir=str(self.root),
                created_at=utc_now_iso(),
                updated_at=utc_now_iso(),
            )

    @property
    def project_file(self) -> Path:
        return self.root / "project.json"

    @property
    def cache_state_file(self) -> Path:
        return self.cache_dir / "cache_state.json"

    @property
    def feature_metadata_file(self) -> Path:
        return self.cache_dir / "feature_metadata.json"

    @property
    def raw_objects_parquet(self) -> Path:
        return self.cache_dir / "raw_objects.parquet"

    @property
    def plate_map_parquet(self) -> Path:
        return self.cache_dir / "plate_map.parquet"

    @property
    def normalized_objects_parquet(self) -> Path:
        return self.cache_dir / "normalized_objects.parquet"

    @property
    def clusters_parquet(self) -> Path:
        return self.cache_dir / "object_clusters.parquet"

    @property
    def embedding_parquet(self) -> Path:
        return self.cache_dir / "embedding_sample.parquet"

    @property
    def well_profiles_parquet(self) -> Path:
        return self.cache_dir / "well_profiles.parquet"

    @property
    def analysis_state_file(self) -> Path:
        return self.cache_dir / "analysis_state.json"

    def new_staging_path(self, suffix: str = ".parquet") -> Path:
        self.staging_dir.mkdir(parents=True, exist_ok=True)
        return self.staging_dir / f"stage_{uuid.uuid4().hex}{suffix}"

    def cleanup_staging(self) -> None:
        if self.staging_dir.exists():
            for child in self.staging_dir.iterdir():
                try:
                    if child.is_dir():
                        shutil.rmtree(child, ignore_errors=True)
                    else:
                        child.unlink(missing_ok=True)
                except OSError:
                    pass

    def save_config(self) -> Path:
        self.config.workspace_dir = str(self.root)
        self.config.updated_at = utc_now_iso()
        return atomic_write_json(self.project_file, self.config.to_dict())

    def load_config(self) -> ProjectConfig:
        data = json.loads(self.project_file.read_text(encoding="utf-8"))
        return ProjectConfig.from_dict(data)

    def save_feature_metadata(self, features: list[FeatureMetadata]) -> Path:
        return atomic_write_json(self.feature_metadata_file, [f.to_dict() for f in features])

    def load_feature_metadata(self) -> list[FeatureMetadata]:
        if not self.feature_metadata_file.exists():
            return []
        data = json.loads(self.feature_metadata_file.read_text(encoding="utf-8"))
        return [FeatureMetadata.from_dict(x) for x in data]

    def load_cache_state(self) -> dict[str, Any]:
        if not self.cache_state_file.exists():
            return {}
        return json.loads(self.cache_state_file.read_text(encoding="utf-8"))

    def save_cache_state(self, state: dict[str, Any]) -> Path:
        return atomic_write_json(self.cache_state_file, state)

    def load_analysis_state(self) -> dict[str, Any]:
        if not self.analysis_state_file.exists():
            return {}
        return json.loads(self.analysis_state_file.read_text(encoding="utf-8"))

    def save_analysis_state(self, state: dict[str, Any]) -> Path:
        return atomic_write_json(self.analysis_state_file, state)

    def update_analysis_state(self, key: str, value: Any) -> dict[str, Any]:
        state = self.load_analysis_state()
        state[key] = value
        state["updated_at"] = utc_now_iso()
        self.save_analysis_state(state)
        return state

    def compute_ingest_signature(self) -> str:
        """Deterministic hash of measurement files, CSV settings, plate assignments, and column mapping."""
        payload = {
            "measurement_files": [f.to_dict() for f in self.config.measurement_files],
            "column_mapping": self.config.column_mapping.to_dict(),
        }
        raw = json.dumps(payload, sort_keys=True).encode("utf-8")
        return hashlib.sha256(raw).hexdigest()

    def is_raw_cache_valid(self) -> bool:
        """Check whether published raw_objects.parquet matches current unchanged sources & mapping."""
        if not self.raw_objects_parquet.exists() or not self.cache_state_file.exists():
            return False
        state = self.load_cache_state()
        if state.get("ingest_signature") != self.compute_ingest_signature():
            return False
        # Verify each source file still exists with same size and mtime
        for entry in self.config.measurement_files:
            p = Path(entry.path)
            if not p.exists():
                return False
            st = os.stat(p)
            if entry.file_size_bytes and st.st_size != entry.file_size_bytes:
                return False
            if entry.mtime_ns and st.st_mtime_ns != entry.mtime_ns:
                return False
        return True

    def connect_duckdb(self, memory_limit_gb: float = 2.0, threads: Optional[int] = None) -> duckdb.DuckDBPyConnection:
        """Open a disk-spilling DuckDB connection configured for this workspace."""
        con = duckdb.connect(database=":memory:")
        self.temp_dir.mkdir(parents=True, exist_ok=True)
        tmp_escaped = str(self.temp_dir).replace("'", "''")
        con.execute(f"PRAGMA temp_directory='{tmp_escaped}'")
        con.execute(f"PRAGMA memory_limit='{max(0.5, memory_limit_gb):.1f}GB'")
        if threads is not None and threads >= 1:
            con.execute(f"PRAGMA threads={int(threads)}")
        return con

    def cache_size_bytes(self) -> int:
        total = 0
        for p in self.cache_dir.rglob("*"):
            if p.is_file():
                total += p.stat().st_size
        return total

    def query_objects_page(
        self,
        plate_id: Optional[str] = None,
        well: Optional[str] = None,
        page: int = 0,
        page_size: int = 100,
        use_normalized: bool = False,
        extra_where: str = "",
        columns: Optional[list[str]] = None,
    ) -> tuple[list[str], list[tuple[Any, ...]], int]:
        """Disk-backed paginated query against Parquet objects without loading full dataset."""
        target = self.normalized_objects_parquet if (use_normalized and self.normalized_objects_parquet.exists()) else self.raw_objects_parquet
        if not target.exists():
            return [], [], 0

        parquet_sql = str(target).replace("'", "''")
        clauses = []
        params: list[Any] = []
        if plate_id is not None:
            clauses.append('"__plate_id" = ?')
            params.append(str(plate_id))
        if well is not None:
            clauses.append('"__well" = ?')
            params.append(str(well))
        if extra_where.strip():
            clauses.append(f"({extra_where})")
        where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""

        col_sql = "*" if not columns else ", ".join(f'"{c}"' for c in columns)
        offset = max(0, page) * max(1, page_size)

        con = self.connect_duckdb()
        try:
            total = con.execute(
                f"SELECT COUNT(*) FROM read_parquet('{parquet_sql}') {where_sql}",
                params,
            ).fetchone()[0]
            rel = con.execute(
                f"SELECT {col_sql} FROM read_parquet('{parquet_sql}') {where_sql} "
                f"LIMIT {int(page_size)} OFFSET {int(offset)}",
                params,
            )
            col_names = [desc[0] for desc in rel.description]
            rows = rel.fetchall()
            return col_names, rows, int(total)
        finally:
            con.close()

    def trace_objects_by_row_keys(self, keys: list[tuple[str, int]]) -> tuple[list[str], list[tuple[Any, ...]]]:
        """Trace selected cells back to exact source rows by (__source_file_id, __source_row_number)."""
        if not keys or not self.raw_objects_parquet.exists():
            return [], []
        parquet_sql = str(self.raw_objects_parquet).replace("'", "''")
        con = self.connect_duckdb()
        try:
            con.execute("CREATE TEMP TABLE _trace_keys (fid VARCHAR, rnum BIGINT)")
            con.executemany("INSERT INTO _trace_keys VALUES (?, ?)", keys)
            rel = con.execute(
                f"""
                SELECT r.*
                FROM read_parquet('{parquet_sql}') r
                INNER JOIN _trace_keys k
                  ON r."__source_file_id" = k.fid AND r."__source_row_number" = k.rnum
                """
            )
            cols = [d[0] for d in rel.description]
            rows = rel.fetchall()
            return cols, rows
        finally:
            con.close()
