"""High-contrast scientific desktop theme stylesheet for PySide6."""

APP_STYLESHEET = """
QMainWindow {
    background-color: #F4F6F9;
}
QWidget {
    font-family: "Segoe UI", "Inter", "DejaVu Sans", sans-serif;
    font-size: 12px;
    color: #1F2937;
}
QListWidget#workflowNav {
    background-color: #111827;
    color: #E5E7EB;
    border: none;
    padding: 8px 4px;
    font-size: 13px;
}
QListWidget#workflowNav::item {
    padding: 10px 14px;
    border-radius: 6px;
    margin: 2px 6px;
}
QListWidget#workflowNav::item:selected {
    background-color: #2563EB;
    color: #FFFFFF;
    font-weight: 600;
}
QListWidget#workflowNav::item:hover:!selected {
    background-color: #1F2937;
}
QGroupBox {
    background-color: #FFFFFF;
    border: 1px solid #D1D5DB;
    border-radius: 6px;
    margin-top: 10px;
    padding: 10px 10px 10px 10px;
    font-weight: 600;
}
QGroupBox::title {
    subcontrol-origin: margin;
    left: 10px;
    padding: 0 4px;
    color: #1E3A8A;
}
QPushButton {
    background-color: #FFFFFF;
    border: 1px solid #9CA3AF;
    border-radius: 5px;
    padding: 6px 12px;
    font-weight: 500;
}
QPushButton:hover {
    background-color: #EFF6FF;
    border-color: #2563EB;
}
QPushButton[primary="true"] {
    background-color: #2563EB;
    color: #FFFFFF;
    border: 1px solid #1D4ED8;
    font-weight: 600;
}
QPushButton[primary="true"]:hover {
    background-color: #1D4ED8;
}
QPushButton[danger="true"] {
    background-color: #DC2626;
    color: #FFFFFF;
    border: 1px solid #B91C1C;
    font-weight: 600;
}
QTableWidget, QTableView {
    background-color: #FFFFFF;
    alternate-background-color: #F9FAFB;
    gridline-color: #E5E7EB;
    border: 1px solid #D1D5DB;
    selection-background-color: #DBEAFE;
    selection-color: #111827;
}
QHeaderView::section {
    background-color: #F3F4F6;
    color: #111827;
    font-weight: 600;
    padding: 4px 6px;
    border: none;
    border-right: 1px solid #D1D5DB;
    border-bottom: 1px solid #D1D5DB;
}
QLineEdit, QComboBox, QSpinBox, QDoubleSpinBox {
    background-color: #FFFFFF;
    border: 1px solid #9CA3AF;
    border-radius: 4px;
    padding: 4px 6px;
}
QLabel[banner="warning"] {
    background-color: #FEF3C7;
    color: #92400E;
    border: 1px solid #F59E0B;
    border-radius: 5px;
    padding: 6px 10px;
}
QLabel[banner="error"] {
    background-color: #FEE2E2;
    color: #991B1B;
    border: 1px solid #EF4444;
    border-radius: 5px;
    padding: 6px 10px;
}
QLabel[banner="ok"] {
    background-color: #D1FAE5;
    color: #065F46;
    border: 1px solid #10B981;
    border-radius: 5px;
    padding: 6px 10px;
}
"""
