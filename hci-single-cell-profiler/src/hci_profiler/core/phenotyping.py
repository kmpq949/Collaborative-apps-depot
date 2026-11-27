"""Disk-backed batched PCA, stratified sampling, UMAP/optional PHATE, full-data clustering, gates & 3D organoid rollup."""

from __future__ import annotations

import math
from typing import Any, Callable, Optional

import numpy as np
import pyarrow as pa
import pyarrow.parquet as pq
from scipy.spatial.distance import cdist
from sklearn.cluster import AgglomerativeClustering, KMeans
from sklearn.decomposition import IncrementalPCA

from hci_profiler.core.models import EmbeddingConfig, FeatureMetadata, GateRule
from hci_profiler.core.workspace import (
    ProjectWorkspace,
    atomic_publish_file,
    estimate_matrix_memory_mb,
    utc_now_iso,
)


def _select_active_norm_features(
    workspace: ProjectWorkspace,
    max_features: int = 200,
) -> list[str]:
    """Return list of `norm__<feat>` columns present in normalized_objects.parquet up to max_features."""
    if not workspace.normalized_objects_parquet.exists():
        raise FileNotFoundError("Normalized Parquet cache missing. Run QC & Normalization first.")
    schema = pq.read_schema(str(workspace.normalized_objects_parquet))
    norm_cols = [name for name in schema.names if name.startswith("norm__")]
    return norm_cols[: max(1, int(max_features))]


def _clean_batch_matrix(arr: np.ndarray, clip_abs: float = 25.0) -> np.ndarray:
    """Replace non-finite values with 0.0 (centered normalized space) and softly clip extreme numeric artifacts."""
    x = np.where(np.isfinite(arr), arr, 0.0)
    if clip_abs > 0:
        x = np.clip(x, -clip_abs, clip_abs)
    return x


def run_batched_pca(
    workspace: ProjectWorkspace,
    config: Optional[EmbeddingConfig] = None,
    feature_cols: Optional[list[str]] = None,
    progress_cb: Optional[Callable[[float, str], None]] = None,
    cancel_check: Optional[Callable[[], bool]] = None,
) -> dict[str, Any]:
    """Fit IncrementalPCA in bounded streaming batches directly over normalized_objects.parquet."""
    cfg = config or workspace.config.embedding
    norm_cols = feature_cols or _select_active_norm_features(workspace, max_features=cfg.max_features)
    if len(norm_cols) < 2:
        raise ValueError("At least 2 normalized numeric features are required for PCA.")

    pf = pq.ParquetFile(str(workspace.normalized_objects_parquet))
    total_rows = pf.metadata.num_rows
    if total_rows < 3:
        raise ValueError(f"At least 3 objects are required for PCA (found {total_rows}).")

    n_components = min(int(cfg.pca_components), len(norm_cols), total_rows - 1)
    batch_size = max(n_components + 10, int(cfg.pca_batch_size))
    est_batch_mb = estimate_matrix_memory_mb(min(batch_size, total_rows), len(norm_cols))

    ipca = IncrementalPCA(n_components=n_components)
    seen = 0
    for rb in pf.iter_batches(batch_size=batch_size, columns=norm_cols):
        if cancel_check and cancel_check():
            raise RuntimeError("PCA cancelled.")
        if rb.num_rows < n_components and seen > 0:
            # Skip tiny tail batch smaller than n_components for IncrementalPCA stability
            seen += rb.num_rows
            continue
        mat = np.column_stack(
            [rb.column(i).to_numpy(zero_copy_only=False).astype(np.float64, copy=False) for i in range(rb.num_columns)]
        )
        mat = _clean_batch_matrix(mat)
        if mat.shape[0] >= n_components:
            ipca.partial_fit(mat)
        seen += rb.num_rows
        if progress_cb and total_rows > 0:
            progress_cb(min(0.95, seen / total_rows), f"Batched PCA: processed {seen:,} / {total_rows:,} objects...")

    # Feature loadings: components_.T * sqrt(explained_variance_)
    loadings_raw = ipca.components_.T * np.sqrt(np.maximum(ipca.explained_variance_, 0.0))[None, :]
    clean_feature_names = [c.removeprefix("norm__") for c in norm_cols]

    top_loadings: dict[str, list[dict[str, Any]]] = {}
    for pc_idx in range(min(5, n_components)):
        order = np.argsort(np.abs(loadings_raw[:, pc_idx]))[::-1][:10]
        top_loadings[f"PC{pc_idx + 1}"] = [
            {
                "feature": clean_feature_names[idx],
                "loading": float(loadings_raw[idx, pc_idx]),
                "weight": float(ipca.components_[pc_idx, idx]),
            }
            for idx in order
        ]

    pca_result = {
        "n_objects_fitted": int(ipca.n_samples_seen_),
        "total_eligible_objects": int(total_rows),
        "n_features": len(norm_cols),
        "feature_columns": norm_cols,
        "feature_names": clean_feature_names,
        "n_components": int(n_components),
        "batch_size": int(batch_size),
        "estimated_batch_memory_mb": round(est_batch_mb, 2),
        "explained_variance": [float(v) for v in ipca.explained_variance_],
        "explained_variance_ratio": [float(v) for v in ipca.explained_variance_ratio_],
        "cumulative_variance_ratio": [float(v) for v in np.cumsum(ipca.explained_variance_ratio_)],
        "mean": [float(v) for v in ipca.mean_],
        "components": [[float(v) for v in row] for row in ipca.components_],
        "top_loadings": top_loadings,
        "random_seed": int(cfg.random_seed),
        "fitted_at": utc_now_iso(),
    }
    workspace.update_analysis_state("pca", pca_result)
    if progress_cb:
        progress_cb(1.0, f"Batched PCA complete ({n_components} PCs explaining {pca_result['cumulative_variance_ratio'][-1]:.1%}).")
    return pca_result


def _project_pca(mat: np.ndarray, pca_result: dict[str, Any]) -> np.ndarray:
    mean = np.asarray(pca_result["mean"], dtype=np.float64)
    comps = np.asarray(pca_result["components"], dtype=np.float64)
    return (_clean_batch_matrix(mat) - mean[None, :]) @ comps.T


def draw_reproducible_sample(
    workspace: ProjectWorkspace,
    config: Optional[EmbeddingConfig] = None,
    feature_cols: Optional[list[str]] = None,
) -> tuple[pa.Table, dict[str, Any]]:
    """Draw a deterministic, bounded sample from normalized_objects.parquet and report per-group coverage.

    Supported methods:
    - `stratified_well`: balanced per (plate_id, well)
    - `stratified_condition`: balanced per (plate_id, compound, concentration_molar, control_type)
    - `uniform_random`: uniform deterministic hash-sorted sample across all eligible objects
    """
    cfg = config or workspace.config.embedding
    norm_cols = feature_cols or _select_active_norm_features(workspace, max_features=cfg.max_features)
    norm_sql = str(workspace.normalized_objects_parquet).replace("'", "''")

    meta_cols = [
        "__source_file_id",
        "__source_file",
        "__source_row_number",
        "__plate_id",
        "__well",
        "__field_id",
        "__object_id",
        "__parent_organoid_id",
        "__compound",
        "__concentration",
        "__unit",
        "__concentration_molar",
        "__control_type",
        "__cell_model",
        "__resolved_time_point",
        "__replicate",
        "__batch",
    ]
    available_schema = set(pq.read_schema(str(workspace.normalized_objects_parquet)).names)
    select_cols = [c for c in meta_cols if c in available_schema] + [c for c in norm_cols if c in available_schema]
    cols_sql = ", ".join(f'"{c}"' for c in select_cols)

    con = workspace.connect_duckdb()
    try:
        total_eligible = int(con.execute(f"SELECT COUNT(*) FROM read_parquet('{norm_sql}')").fetchone()[0])
        seed = int(cfg.random_seed)
        max_n = max(10, int(cfg.max_sample_objects))

        # Deterministic pseudo-random ordering via hash of (seed, source_file_id, source_row_number)
        order_expr = f"hash({seed}, \"__source_file_id\", \"__source_row_number\")"

        if cfg.sampling_method == "stratified_well":
            group_cols = ['"__plate_id"', '"__well"']
            group_label_expr = "\"__plate_id\" || ':' || \"__well\""
        elif cfg.sampling_method == "stratified_condition":
            group_cols = ['"__plate_id"', '"__compound"', 'COALESCE(CAST("__concentration_molar" AS VARCHAR), \'NA\')', '"__control_type"']
            group_label_expr = "\"__plate_id\" || ':' || COALESCE(\"__compound\", '') || ':' || COALESCE(CAST(\"__concentration_molar\" AS VARCHAR), 'NA')"
        else:
            group_cols = []
            group_label_expr = "'all'"

        if group_cols:
            part_sql = ", ".join(group_cols)
            n_groups = int(
                con.execute(
                    f"SELECT COUNT(*) FROM (SELECT DISTINCT {part_sql} FROM read_parquet('{norm_sql}'))"
                ).fetchone()[0]
            )
            per_group_cap = max(1, int(math.ceil(max_n / max(1, n_groups))))
            query = f"""
                WITH ranked AS (
                    SELECT {cols_sql},
                           {group_label_expr} AS __sample_group,
                           ROW_NUMBER() OVER (PARTITION BY {part_sql} ORDER BY {order_expr}) AS __rn
                    FROM read_parquet('{norm_sql}')
                )
                SELECT {cols_sql}
                FROM ranked
                WHERE __rn <= {per_group_cap}
                ORDER BY {order_expr}
                LIMIT {max_n}
            """
            cov_query = f"""
                WITH base AS (
                    SELECT {group_label_expr} AS grp,
                           ROW_NUMBER() OVER (PARTITION BY {part_sql} ORDER BY {order_expr}) AS __rn
                    FROM read_parquet('{norm_sql}')
                )
                SELECT grp,
                       COUNT(*) AS eligible_count,
                       SUM(CASE WHEN __rn <= {per_group_cap} THEN 1 ELSE 0 END) AS pre_cap_sampled
                FROM base
                GROUP BY grp
                ORDER BY grp
            """
            cov_rows = con.execute(cov_query).fetchall()
        else:
            query = f"""
                SELECT {cols_sql}
                FROM read_parquet('{norm_sql}')
                ORDER BY {order_expr}
                LIMIT {max_n}
            """
            cov_rows = [("all", total_eligible, min(total_eligible, max_n))]

        rel = con.cursor().sql(query)
        sample_table = rel.to_arrow_table() if hasattr(rel, "to_arrow_table") else rel.fetch_arrow_table()

        coverage = [
            {
                "group": str(r[0]),
                "eligible_objects": int(r[1]),
                "sampled_objects": int(r[2]),
                "coverage_fraction": round(float(r[2]) / max(1, int(r[1])), 4),
            }
            for r in cov_rows[:500]
        ]

        sample_meta = {
            "sampling_method": cfg.sampling_method,
            "random_seed": seed,
            "max_sample_objects": max_n,
            "total_eligible_objects": total_eligible,
            "displayed_objects": sample_table.num_rows,
            "n_groups": len(cov_rows),
            "coverage": coverage,
            "warning": (
                "Balanced sample proportions do NOT equal full-data population proportions; "
                "use full-data cluster projection for population estimates."
                if cfg.sampling_method != "uniform_random"
                else ""
            ),
        }
        return sample_table, sample_meta
    finally:
        con.close()


def _compute_phate_coords(pca_coords: np.ndarray, seed: int = 42) -> tuple[np.ndarray, str]:
    """Run native PHATE if installed; otherwise run a documented diffusion-potential PHATE fallback."""
    try:
        import phate  # type: ignore

        op = phate.PHATE(n_components=2, random_state=seed, verbose=0)
        coords = op.fit_transform(pca_coords)
        return np.asarray(coords, dtype=np.float64), "phate_native"
    except ImportError:
        pass

    # Documented diffusion-potential embedding fallback (Gaussian affinity -> Markov P -> P^t -> log-potential -> SVD)
    from sklearn.manifold import MDS
    from sklearn.neighbors import NearestNeighbors

    n = pca_coords.shape[0]
    k = min(15, max(2, n - 1))
    nn = NearestNeighbors(n_neighbors=k + 1).fit(pca_coords)
    dists, indices = nn.kneighbors(pca_coords)
    sigma = np.maximum(dists[:, -1], 1e-6)
    aff = np.zeros((n, n), dtype=np.float64)
    for i in range(n):
        d = dists[i, 1:]
        w = np.exp(-((d / sigma[i]) ** 2))
        aff[i, indices[i, 1:]] = w
    aff = 0.5 * (aff + aff.T)
    row_sums = np.maximum(aff.sum(axis=1, keepdims=True), 1e-12)
    P = aff / row_sums
    Pt = np.linalg.matrix_power(P, 4)
    potential = -np.log(np.maximum(Pt, 1e-7))
    # Pairwise potential distance -> 2D metric MDS (deterministic)
    pdist = cdist(potential, potential, metric="euclidean")
    mds = MDS(n_components=2, dissimilarity="precomputed", random_state=seed, n_init=1, max_iter=150)
    coords = mds.fit_transform(pdist)
    return np.asarray(coords, dtype=np.float64), "diffusion_potential_fallback"


def run_embedding_and_clustering(
    workspace: ProjectWorkspace,
    config: Optional[EmbeddingConfig] = None,
    progress_cb: Optional[Callable[[float, str], None]] = None,
    cancel_check: Optional[Callable[[], bool]] = None,
) -> dict[str, Any]:
    """Run batched PCA, reproducible stratified sampling, UMAP, optional PHATE, and full-data clustering."""
    cfg = config or workspace.config.embedding
    norm_cols = _select_active_norm_features(workspace, max_features=cfg.max_features)

    # 1. Batched PCA across all eligible objects
    pca_result = run_batched_pca(
        workspace,
        config=cfg,
        feature_cols=norm_cols,
        progress_cb=(lambda p, m: progress_cb(0.30 * p, m)) if progress_cb else None,
        cancel_check=cancel_check,
    )

    if cancel_check and cancel_check():
        raise RuntimeError("Phenotyping cancelled.")

    # 2. Reproducible stratified sample
    if progress_cb:
        progress_cb(0.35, f"Drawing reproducible {cfg.sampling_method} sample (max {cfg.max_sample_objects:,})...")
    sample_table, sample_meta = draw_reproducible_sample(workspace, config=cfg, feature_cols=norm_cols)
    n_samp = sample_table.num_rows
    if n_samp < 4:
        raise ValueError(f"Not enough sampled objects ({n_samp}) for embedding.")

    samp_mat = np.column_stack(
        [sample_table.column(c).to_numpy(zero_copy_only=False).astype(np.float64, copy=False) for c in norm_cols]
    )
    samp_mat_clean = _clean_batch_matrix(samp_mat)
    pca_coords = _project_pca(samp_mat_clean, pca_result)

    # 3. UMAP exploratory embedding
    if progress_cb:
        progress_cb(0.50, f"Running UMAP on {n_samp:,} sampled objects (seed={cfg.random_seed})...")
    import umap  # type: ignore

    n_neighbors = min(int(cfg.umap_n_neighbors), max(2, n_samp - 1))
    reducer = umap.UMAP(
        n_components=2,
        n_neighbors=n_neighbors,
        min_dist=float(cfg.umap_min_dist),
        random_state=int(cfg.random_seed),
        n_jobs=1,  # deterministic across runs with same seed
    )
    umap_coords = np.asarray(reducer.fit_transform(pca_coords), dtype=np.float64)

    # 4. Optional PHATE on tractable subset
    phate_coords = np.full((n_samp, 2), np.nan, dtype=np.float64)
    phate_method = "not_run"
    phate_n = 0
    if cfg.run_phate:
        if progress_cb:
            progress_cb(0.65, "Running optional PHATE embedding on tractable subset...")
        phate_cap = min(n_samp, max(10, int(cfg.phate_max_objects)))
        rng = np.random.default_rng(int(cfg.random_seed))
        sub_idx = np.sort(rng.choice(n_samp, size=phate_cap, replace=False)) if phate_cap < n_samp else np.arange(n_samp)
        p_xy, phate_method = _compute_phate_coords(pca_coords[sub_idx], seed=int(cfg.random_seed))
        phate_coords[sub_idx] = p_xy
        phate_n = int(phate_cap)

    # 5. Optional clustering in documented PCA or normalized feature space
    cluster_space_name = "pca" if cfg.clustering_space == "pca" else "normalized_features"
    X_cluster = pca_coords if cfg.clustering_space == "pca" else samp_mat_clean
    sample_clusters = np.full(n_samp, -1, dtype=np.int32)
    centroids: Optional[np.ndarray] = None
    assignment_method = "none"
    full_data_cluster_assigned = False

    if cfg.clustering_method != "none":
        k = min(max(2, int(cfg.n_clusters)), n_samp - 1)
        if progress_cb:
            progress_cb(0.75, f"Clustering in {cluster_space_name} space ({cfg.clustering_method}, k={k})...")
        if cfg.clustering_method == "agglomerative" and n_samp <= 4000:
            model = AgglomerativeClustering(n_clusters=k)
            sample_clusters = model.fit_predict(X_cluster).astype(np.int32)
            centroids = np.vstack([X_cluster[sample_clusters == c].mean(axis=0) for c in range(k)])
        else:
            km = KMeans(n_clusters=k, random_state=int(cfg.random_seed), n_init=10)
            sample_clusters = km.fit_predict(X_cluster).astype(np.int32)
            centroids = np.asarray(km.cluster_centers_, dtype=np.float64)

        # Full-data projection so population proportions are computed from ALL eligible objects!
        if cfg.assign_full_data and centroids is not None:
            assignment_method = f"nearest_centroid_projection_in_{cluster_space_name}_space"
            full_data_cluster_assigned = True
            if progress_cb:
                progress_cb(0.82, "Projecting clusters onto all eligible objects from disk...")
            pf = pq.ParquetFile(str(workspace.normalized_objects_parquet))
            proj_cols = [
                "__source_file_id",
                "__source_row_number",
                "__plate_id",
                "__well",
                "__compound",
                "__concentration_molar",
                "__control_type",
                "__cell_model",
                "__resolved_time_point",
                "__replicate",
                "__batch",
            ]
            avail = set(pf.schema_arrow.names)
            keep_meta = [c for c in proj_cols if c in avail]
            read_cols = keep_meta + norm_cols

            cluster_stage = workspace.new_staging_path(".parquet")
            c_writer: Optional[pq.ParquetWriter] = None
            try:
                for rb in pf.iter_batches(batch_size=int(cfg.pca_batch_size), columns=read_cols):
                    if cancel_check and cancel_check():
                        raise RuntimeError("Cluster full-data projection cancelled.")
                    b_mat = np.column_stack(
                        [rb.column(c).to_numpy(zero_copy_only=False).astype(np.float64, copy=False) for c in norm_cols]
                    )
                    b_space = _project_pca(b_mat, pca_result) if cfg.clustering_space == "pca" else _clean_batch_matrix(b_mat)
                    dists = cdist(b_space, centroids, metric="euclidean")
                    labels = np.argmin(dists, axis=1).astype(np.int32)
                    out_arrays = [rb.column(c) for c in keep_meta] + [pa.array(labels, type=pa.int32())]
                    out_fields = [rb.schema.field(c) for c in keep_meta] + [pa.field("cluster_id", pa.int32())]
                    out_schema = pa.schema(out_fields)
                    if c_writer is None:
                        c_writer = pq.ParquetWriter(str(cluster_stage), schema=out_schema, compression="snappy")
                    c_writer.write_batch(pa.RecordBatch.from_arrays(out_arrays, schema=out_schema))
                if c_writer is not None:
                    c_writer.close()
                    c_writer = None
                atomic_publish_file(cluster_stage, workspace.clusters_parquet)
            except Exception:
                if c_writer is not None:
                    try:
                        c_writer.close()
                    except Exception:
                        pass
                if cluster_stage.exists():
                    cluster_stage.unlink(missing_ok=True)
                raise
        else:
            assignment_method = f"sample_only_{cfg.clustering_method}_in_{cluster_space_name}_space"

    # 6. Save embedding sample table (with source row keys for interactive click-to-trace!)
    emb_arrays = [sample_table.column(i) for i in range(sample_table.num_columns)]
    emb_fields = list(sample_table.schema)
    for pc_i in range(min(5, pca_coords.shape[1])):
        emb_arrays.append(pa.array(pca_coords[:, pc_i], type=pa.float64()))
        emb_fields.append(pa.field(f"PC{pc_i + 1}", pa.float64()))
    emb_arrays.extend(
        [
            pa.array(umap_coords[:, 0], type=pa.float64()),
            pa.array(umap_coords[:, 1], type=pa.float64()),
            pa.array(phate_coords[:, 0], type=pa.float64()),
            pa.array(phate_coords[:, 1], type=pa.float64()),
            pa.array(sample_clusters, type=pa.int32()),
        ]
    )
    emb_fields.extend(
        [
            pa.field("UMAP1", pa.float64()),
            pa.field("UMAP2", pa.float64()),
            pa.field("PHATE1", pa.float64()),
            pa.field("PHATE2", pa.float64()),
            pa.field("cluster_id", pa.int32()),
        ]
    )
    emb_table = pa.table(emb_arrays, schema=pa.schema(emb_fields))
    emb_stage = workspace.new_staging_path(".parquet")
    pq.write_table(emb_table, str(emb_stage), compression="snappy")
    atomic_publish_file(emb_stage, workspace.embedding_parquet)

    # 7. Compute cluster marker summaries, condition proportions, and well distributions
    cluster_summaries: list[dict[str, Any]] = []
    condition_proportions: list[dict[str, Any]] = []
    well_distributions: list[dict[str, Any]] = []

    if cfg.clustering_method != "none":
        # Per-cluster marker summaries on sample (top enriched normalized features)
        unique_cl = sorted(int(c) for c in np.unique(sample_clusters) if c >= 0)
        for cid in unique_cl:
            mask = sample_clusters == cid
            meds = np.nanmedian(samp_mat_clean[mask], axis=0)
            top_idx = np.argsort(np.abs(meds))[::-1][:8]
            cluster_summaries.append(
                {
                    "cluster_id": cid,
                    "sample_count": int(np.sum(mask)),
                    "top_markers": [
                        {"feature": norm_cols[i].removeprefix("norm__"), "median_norm": round(float(meds[i]), 4)}
                        for i in top_idx
                    ],
                }
            )

        # Population proportions from ALL eligible objects when full_data_cluster_assigned=True
        if full_data_cluster_assigned and workspace.clusters_parquet.exists():
            con = workspace.connect_duckdb()
            try:
                cl_sql = str(workspace.clusters_parquet).replace("'", "''")
                # Full-data counts per cluster
                full_cl_counts = dict(
                    con.execute(
                        f"SELECT cluster_id, COUNT(*) FROM read_parquet('{cl_sql}') GROUP BY cluster_id"
                    ).fetchall()
                )
                for cs in cluster_summaries:
                    cs["full_data_count"] = int(full_cl_counts.get(cs["cluster_id"], 0))

                # Condition-level proportions (from all eligible objects)
                cond_rows = con.execute(
                    f"""
                    WITH c_tot AS (
                        SELECT "__compound" AS compound,
                               "__concentration_molar" AS conc_m,
                               "__control_type" AS ctrl,
                               COUNT(*) AS total_n
                        FROM read_parquet('{cl_sql}')
                        GROUP BY 1, 2, 3
                    )
                    SELECT c."__compound", c."__concentration_molar", c."__control_type",
                           c.cluster_id, COUNT(*) AS n_cluster, t.total_n,
                           CAST(COUNT(*) AS DOUBLE) / t.total_n AS proportion
                    FROM read_parquet('{cl_sql}') c
                    JOIN c_tot t
                      ON c."__compound" = t.compound
                     AND (c."__concentration_molar" = t.conc_m OR (c."__concentration_molar" IS NULL AND t.conc_m IS NULL))
                     AND c."__control_type" = t.ctrl
                    GROUP BY 1, 2, 3, 4, 6
                    ORDER BY 1, 2, 4
                    """
                ).fetchall()
                condition_proportions = [
                    {
                        "compound": r[0],
                        "concentration_molar": r[1],
                        "control_type": r[2],
                        "cluster_id": int(r[3]),
                        "object_count": int(r[4]),
                        "condition_total": int(r[5]),
                        "proportion": round(float(r[6]), 5),
                        "basis": "all_eligible_objects",
                        "assignment_method": assignment_method,
                    }
                    for r in cond_rows
                ]

                # Per-well population distributions (from all eligible objects)
                well_rows = con.execute(
                    f"""
                    WITH w_tot AS (
                        SELECT "__plate_id" AS pid, "__well" AS well, COUNT(*) AS total_n
                        FROM read_parquet('{cl_sql}')
                        GROUP BY 1, 2
                    )
                    SELECT c."__plate_id", c."__well", c.cluster_id, COUNT(*) AS n_cluster,
                           t.total_n, CAST(COUNT(*) AS DOUBLE) / t.total_n AS proportion
                    FROM read_parquet('{cl_sql}') c
                    JOIN w_tot t ON c."__plate_id" = t.pid AND c."__well" = t.well
                    GROUP BY 1, 2, 3, 5
                    ORDER BY 1, 2, 3
                    """
                ).fetchall()
                well_distributions = [
                    {
                        "plate_id": r[0],
                        "well": r[1],
                        "cluster_id": int(r[2]),
                        "object_count": int(r[3]),
                        "well_total": int(r[4]),
                        "proportion": round(float(r[5]), 5),
                        "basis": "all_eligible_objects",
                    }
                    for r in well_rows
                ]
            finally:
                con.close()
        else:
            # Explicitly mark proportions as sample-only (never silently claim full-data!)
            for cs in cluster_summaries:
                cs["full_data_count"] = None
                cs["proportion_basis"] = "sample_only_not_full_data"

    result = {
        "pca": pca_result,
        "sampling": sample_meta,
        "umap": {
            "n_neighbors": n_neighbors,
            "min_dist": float(cfg.umap_min_dist),
            "displayed_objects": n_samp,
            "random_seed": int(cfg.random_seed),
            "note": "Exploratory visualization only; UMAP coordinates must NOT be used as potency endpoints.",
        },
        "phate": {
            "enabled": bool(cfg.run_phate),
            "method": phate_method,
            "displayed_objects": phate_n,
        },
        "clustering": {
            "method": cfg.clustering_method,
            "space": cluster_space_name,
            "n_clusters": int(cfg.n_clusters) if cfg.clustering_method != "none" else 0,
            "assignment_method": assignment_method,
            "full_data_assigned": full_data_cluster_assigned,
            "cluster_summaries": cluster_summaries,
            "condition_proportions": condition_proportions,
            "well_distributions": well_distributions,
        },
        "published_at": utc_now_iso(),
    }
    workspace.update_analysis_state("phenotyping", result)
    if progress_cb:
        progress_cb(1.0, f"Phenotyping complete ({n_samp:,} embedded; full-data clusters={full_data_cluster_assigned}).")
    return result


def detect_biology_gates(
    workspace: ProjectWorkspace,
    feature_metadata: Optional[list[FeatureMetadata]] = None,
) -> list[GateRule]:
    """Auto-suggest biology-driven endpoint gates (EdU+, Ki67+, pH3+, γH2AX, 53BP1) when matching features exist."""
    feats = feature_metadata if feature_metadata is not None else workspace.load_feature_metadata()
    if not workspace.normalized_objects_parquet.exists():
        return []

    norm_sql = str(workspace.normalized_objects_parquet).replace("'", "''")
    schema_names = set(pq.read_schema(str(workspace.normalized_objects_parquet)).names)
    con = workspace.connect_duckdb()
    suggested: list[GateRule] = []
    try:
        role_to_feat: dict[str, FeatureMetadata] = {}
        for fm in feats:
            if fm.biological_role and fm.biological_role not in role_to_feat and fm.sanitized_name in schema_names:
                role_to_feat[fm.biological_role] = fm

        # Threshold defaults: vehicle robust 75th/90th percentile or sensible biological cutoffs
        role_specs = [
            ("edu", "EdU_positive_fraction", 0.65, "EdU-positive S-phase fraction (raw intensity gate)"),
            ("ki67", "Ki67_positive_fraction", 0.50, "Ki67-positive proliferating fraction (raw intensity gate)"),
            ("ph3", "pH3_positive_fraction", 0.92, "pH3-positive mitotic fraction (raw intensity gate)"),
            ("53bp1", "53BP1_high_puncta_fraction", 0.85, "High 53BP1 DNA-damage foci fraction"),
        ]
        for role, gate_name, veh_quantile, desc in role_specs:
            fm = role_to_feat.get(role)
            if fm is None:
                continue
            row = con.execute(
                f"""
                SELECT QUANTILE_CONT("{fm.sanitized_name}", {veh_quantile}),
                       QUANTILE_CONT("{fm.sanitized_name}", 0.50)
                FROM read_parquet('{norm_sql}')
                WHERE "__control_type" = 'vehicle' AND isfinite("{fm.sanitized_name}")
                """
            ).fetchone()
            thr = float(row[0]) if row and row[0] is not None else 0.0
            suggested.append(
                GateRule(
                    name=gate_name,
                    feature=fm.sanitized_name,
                    operator=">=",
                    threshold=round(thr, 4),
                    use_normalized=False,
                    description=f"{desc} on {fm.original_header}",
                )
            )
    finally:
        con.close()
    return suggested


def compute_organoid_well_summaries(
    workspace: ProjectWorkspace,
    features: list[str],
    weighting: str = "equal_organoid",
) -> list[dict[str, Any]]:
    """For 3D assays with parent_organoid_id, roll up cell -> organoid -> well summaries.

    Explicitly reports organoid counts, cells per organoid, and weighting scheme:
    - `equal_organoid`: each organoid contributes equally to the well summary (median across organoids)
    - `cell_weighted`: organoid medians weighted by their cell count
    """
    if not workspace.normalized_objects_parquet.exists():
        return []
    norm_sql = str(workspace.normalized_objects_parquet).replace("'", "''")
    con = workspace.connect_duckdb()
    try:
        n_org_rows = int(
            con.execute(
                f"""
                SELECT COUNT(*) FROM read_parquet('{norm_sql}')
                WHERE "__parent_organoid_id" IS NOT NULL AND TRIM("__parent_organoid_id") <> ''
                """
            ).fetchone()[0]
        )
        if n_org_rows == 0:
            return []

        feats = features[:20]
        med_exprs = ", ".join(f'MEDIAN("{f}") AS "org_{f}"' for f in feats)
        org_rows = con.execute(
            f"""
            SELECT "__plate_id", "__well", "__parent_organoid_id",
                   COUNT(*) AS cells_in_organoid,
                   {med_exprs}
            FROM read_parquet('{norm_sql}')
            WHERE "__parent_organoid_id" IS NOT NULL AND TRIM("__parent_organoid_id") <> ''
            GROUP BY 1, 2, 3
            ORDER BY 1, 2, 3
            """
        ).fetchall()

        by_well: dict[tuple[str, str], list[tuple[int, list[Optional[float]]]]] = {}
        for row in org_rows:
            key = (str(row[0]), str(row[1]))
            by_well.setdefault(key, []).append((int(row[3]), [row[4 + i] for i in range(len(feats))]))

        summaries: list[dict[str, Any]] = []
        for (pid, well), orgs in sorted(by_well.items()):
            cell_counts = np.array([o[0] for o in orgs], dtype=np.float64)
            rec: dict[str, Any] = {
                "plate_id": pid,
                "well": well,
                "n_organoids": len(orgs),
                "total_organoid_cells": int(np.sum(cell_counts)),
                "median_cells_per_organoid": float(np.median(cell_counts)),
                "organoid_weighting": weighting,
            }
            for fi, fname in enumerate(feats):
                vals = np.array(
                    [float(o[1][fi]) if o[1][fi] is not None else np.nan for o in orgs],
                    dtype=np.float64,
                )
                valid = np.isfinite(vals)
                if not np.any(valid):
                    rec[f"org_well__{fname}"] = None
                elif weighting == "cell_weighted":
                    w = cell_counts[valid]
                    rec[f"org_well__{fname}"] = float(np.sum(vals[valid] * w) / np.sum(w))
                else:
                    rec[f"org_well__{fname}"] = float(np.median(vals[valid]))
            summaries.append(rec)
        return summaries
    finally:
        con.close()
