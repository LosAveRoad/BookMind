import argparse
import csv
import json
import shutil
from pathlib import Path


MODULES = ("book-spi", "book-rag", "book-server", "book-plugin-pdf")
ROOT = Path(__file__).resolve().parents[2]


def collect_reports(output: Path) -> None:
    covered = 0
    total = 0
    for module in MODULES:
        report = ROOT / module / "target" / "site" / "jacoco"
        with (report / "jacoco.csv").open(encoding="utf-8", newline="") as source:
            for row in csv.DictReader(source):
                line_covered = int(row["LINE_COVERED"])
                covered += line_covered
                total += line_covered + int(row["LINE_MISSED"])
        shutil.copytree(report, output / module, dirs_exist_ok=True)

    if total == 0:
        raise ValueError("JaCoCo reports contain no executable lines")

    percent = 100 * covered // total
    if percent >= 80:
        color = "brightgreen"
    elif percent >= 60:
        color = "yellow"
    else:
        color = "red"

    badge = {"schemaVersion": 1, "label": "coverage", "message": f"{percent}%", "color": color}
    (output / "coverage.json").write_text(json.dumps(badge) + "\n", encoding="utf-8")
    print(f"Java line coverage: {covered}/{total} ({percent}%)")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Collect BookMind's Java unit-test coverage reports.")
    parser.add_argument("output", type=Path)
    collect_reports(parser.parse_args().output)
