"""Serializable data models for project settings, mappings, QC, phenotyping, and pharmacology."""

from __future__ import annotations

from dataclasses import asdict, dataclass, field
from typing import Any, Optional


@dataclass
class CsvSettings:
    delimiter: str = ","
    encoding: str = "utf-8"
    header_row: int = 0  # 0-based line index of header row
    quotechar: str = '"'

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "CsvSettings":
        return cls(**{k: v for k, v in data.items() if k in cls.__dataclass_fields__})


@dataclass
class MeasurementFileEntry:
    file_id: str
    path: str
    csv_settings: CsvSettings = field(default_factory=CsvSettings)
    assigned_plate_id: Optional[str] = None  # Required when file has no plate_id column
    file_size_bytes: int = 0
    mtime_ns: int = 0
    sha256_prefix: str = ""  # Fast fingerprint (first/last 1MB + size)

    def to_dict(self) -> dict[str, Any]:
        d = asdict(self)
        d["csv_settings"] = self.csv_settings.to_dict()
        return d

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "MeasurementFileEntry":
        d = dict(data)
        d["csv_settings"] = CsvSettings.from_dict(d.get("csv_settings", {}))
        return cls(**{k: v for k, v in d.items() if k in cls.__dataclass_fields__})


@dataclass
class ColumnMapping:
    """Maps vendor CSV columns to standardized internal identifiers and metadata."""

    preset_name: str = "Custom"
    provisional: bool = True
    object_entity_label: str = "Detected Object (unconfirmed)"
    object_entity_confirmed: bool = False

    # Required / core provenance identifiers
    plate_id: Optional[str] = None
    well: Optional[str] = None
    row: Optional[str] = None  # Alternative to well when exported as Row + Column
    column: Optional[str] = None
    field_id: Optional[str] = None
    object_id: Optional[str] = None

    # Optional experimental & 3D hierarchy identifiers
    time_point: Optional[str] = None
    population: Optional[str] = None
    parent_organoid_id: Optional[str] = None

    # Explicit metadata columns (excluded from numeric feature matrix)
    metadata_columns: list[str] = field(default_factory=list)
    # Explicit numeric feature columns (empty => auto-detect all remaining numeric columns)
    feature_columns: list[str] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "ColumnMapping":
        return cls(**{k: v for k, v in data.items() if k in cls.__dataclass_fields__})


@dataclass
class FeatureMetadata:
    original_header: str
    sanitized_name: str
    channel: Optional[str] = None
    unit: Optional[str] = None
    compartment: Optional[str] = None
    biological_role: Optional[str] = None  # e.g. 'edu', 'ki67', 'ph3', 'yh2ax', '53bp1'
    dtype: str = "DOUBLE"

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "FeatureMetadata":
        return cls(**{k: v for k, v in data.items() if k in cls.__dataclass_fields__})


@dataclass
class PlateMapMapping:
    """Mapping for either a long-format plate map or a row-by-column grid plate map."""

    format_type: str = "long"  # "long" or "grid"
    plate_id: Optional[str] = None
    default_plate_id: Optional[str] = None
    well: Optional[str] = None
    row: Optional[str] = None
    column: Optional[str] = None
    compound: Optional[str] = None
    concentration: Optional[str] = None
    unit: Optional[str] = None
    default_unit: str = "uM"
    control_type: Optional[str] = None
    cell_model: Optional[str] = None
    time_point: Optional[str] = None
    replicate: Optional[str] = None
    batch: Optional[str] = None
    extra_join_keys: list[str] = field(default_factory=list)
    optional_fields: list[str] = field(default_factory=list)
    # For grid format: maps grid layer name -> field name (e.g. "compound", "concentration", "control_type")
    grid_field_name: str = "compound"
    grid_plate_id: Optional[str] = None
    grid_unit: str = "uM"

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "PlateMapMapping":
        return cls(**{k: v for k, v in data.items() if k in cls.__dataclass_fields__})


@dataclass
class JoinReport:
    valid: bool
    blocked_reason: Optional[str] = None
    join_keys: list[str] = field(default_factory=lambda: ["plate_id", "well"])
    total_map_rows: int = 0
    unique_map_keys: int = 0
    duplicate_map_keys: list[dict[str, Any]] = field(default_factory=list)
    invalid_wells: list[dict[str, Any]] = field(default_factory=list)
    invalid_concentrations: list[dict[str, Any]] = field(default_factory=list)
    ambiguous_plate_ids: list[str] = field(default_factory=list)
    missing_plate_assignments: list[str] = field(default_factory=list)
    measurement_plate_wells: int = 0
    matched_plate_wells: int = 0
    unmatched_measurement_wells: list[dict[str, Any]] = field(default_factory=list)
    missing_measurement_wells: list[dict[str, Any]] = field(default_factory=list)
    unmatched_object_count: int = 0
    matched_object_count: int = 0
    vehicle_wells_preserved: int = 0
    warnings: list[str] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass
class QCRules:
    min_cells_per_well: int = 50
    min_cells_per_field: int = 1
    max_missing_fraction_per_feature: float = 0.20
    min_feature_variance: float = 1e-8
    high_correlation_threshold: float = 0.95
    flag_edge_effects: bool = True
    excluded_wells: list[dict[str, str]] = field(default_factory=list)  # [{plate_id, well, reason}]
    excluded_features: list[dict[str, str]] = field(default_factory=list)  # [{feature, reason}]
    excluded_object_filters: list[dict[str, Any]] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "QCRules":
        return cls(**{k: v for k, v in data.items() if k in cls.__dataclass_fields__})


@dataclass
class NormalizationConfig:
    transform: str = "log1p"  # "none", "log1p", "asinh", "log10"
    asinh_cofactor: float = 5.0
    method: str = "robust_zscore"  # "none", "robust_zscore", "zscore", "percent_of_control", "fold_change"
    control_type: str = "vehicle"
    plate_matched: bool = True
    batch_correction: str = "none"  # "none", "median_center", "location_scale"
    batch_column: str = "batch"

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "NormalizationConfig":
        return cls(**{k: v for k, v in data.items() if k in cls.__dataclass_fields__})


@dataclass
class EmbeddingConfig:
    pca_components: int = 15
    pca_batch_size: int = 20000
    max_features: int = 200
    sampling_method: str = "stratified_well"  # "stratified_well", "stratified_condition", "uniform_random"
    max_sample_objects: int = 15000
    umap_n_neighbors: int = 15
    umap_min_dist: float = 0.1
    run_phate: bool = False
    phate_max_objects: int = 5000
    clustering_method: str = "kmeans"  # "none", "kmeans", "agglomerative"
    clustering_space: str = "pca"  # "pca" or "features"
    n_clusters: int = 6
    assign_full_data: bool = True
    random_seed: int = 42

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "EmbeddingConfig":
        return cls(**{k: v for k, v in data.items() if k in cls.__dataclass_fields__})


@dataclass
class GateRule:
    name: str
    feature: str
    operator: str = ">="  # ">=", ">", "<=", "<"
    threshold: float = 0.0
    use_normalized: bool = False
    description: str = ""

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "GateRule":
        return cls(**{k: v for k, v in data.items() if k in cls.__dataclass_fields__})


@dataclass
class CurveRequest:
    endpoint: str
    compound: str
    cell_model: Optional[str] = None
    time_point: Optional[str] = None
    concentration_unit: str = "uM"
    control_baseline: str = "vehicle"
    direction: str = "decreasing"  # "decreasing" (IC50) or "increasing" (EC50)
    normalization: str = "none"  # "none", "percent_of_control", "percent_inhibition"
    constrain_bottom: Optional[tuple[float, float]] = None
    constrain_top: Optional[tuple[float, float]] = None
    bootstrap_n: int = 200
    random_seed: int = 42
    common_auc_log10_m_range: Optional[tuple[float, float]] = None

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass
class ProjectConfig:
    project_name: str = "Untitled HCI Project"
    workspace_dir: str = ""
    measurement_files: list[MeasurementFileEntry] = field(default_factory=list)
    plate_map_files: list[str] = field(default_factory=list)
    plate_map_csv_settings: CsvSettings = field(default_factory=CsvSettings)
    column_mapping: ColumnMapping = field(default_factory=ColumnMapping)
    plate_map_mapping: PlateMapMapping = field(default_factory=PlateMapMapping)
    qc_rules: QCRules = field(default_factory=QCRules)
    normalization: NormalizationConfig = field(default_factory=NormalizationConfig)
    embedding: EmbeddingConfig = field(default_factory=EmbeddingConfig)
    gates: list[GateRule] = field(default_factory=list)
    organoid_weighting: str = "equal_organoid"  # "equal_organoid" or "cell_weighted"
    random_seed: int = 42
    created_at: str = ""
    updated_at: str = ""

    def to_dict(self) -> dict[str, Any]:
        return {
            "project_name": self.project_name,
            "workspace_dir": self.workspace_dir,
            "measurement_files": [f.to_dict() for f in self.measurement_files],
            "plate_map_files": list(self.plate_map_files),
            "plate_map_csv_settings": self.plate_map_csv_settings.to_dict(),
            "column_mapping": self.column_mapping.to_dict(),
            "plate_map_mapping": self.plate_map_mapping.to_dict(),
            "qc_rules": self.qc_rules.to_dict(),
            "normalization": self.normalization.to_dict(),
            "embedding": self.embedding.to_dict(),
            "gates": [g.to_dict() for g in self.gates],
            "organoid_weighting": self.organoid_weighting,
            "random_seed": self.random_seed,
            "created_at": self.created_at,
            "updated_at": self.updated_at,
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "ProjectConfig":
        return cls(
            project_name=data.get("project_name", "Untitled HCI Project"),
            workspace_dir=data.get("workspace_dir", ""),
            measurement_files=[MeasurementFileEntry.from_dict(x) for x in data.get("measurement_files", [])],
            plate_map_files=list(data.get("plate_map_files", [])),
            plate_map_csv_settings=CsvSettings.from_dict(data.get("plate_map_csv_settings", {})),
            column_mapping=ColumnMapping.from_dict(data.get("column_mapping", {})),
            plate_map_mapping=PlateMapMapping.from_dict(data.get("plate_map_mapping", {})),
            qc_rules=QCRules.from_dict(data.get("qc_rules", {})),
            normalization=NormalizationConfig.from_dict(data.get("normalization", {})),
            embedding=EmbeddingConfig.from_dict(data.get("embedding", {})),
            gates=[GateRule.from_dict(g) for g in data.get("gates", [])],
            organoid_weighting=data.get("organoid_weighting", "equal_organoid"),
            random_seed=int(data.get("random_seed", 42)),
            created_at=data.get("created_at", ""),
            updated_at=data.get("updated_at", ""),
        )
