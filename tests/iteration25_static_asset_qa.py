import hashlib
import json
from pathlib import Path

from PIL import Image


ROOT = Path("/app")
ASSET_ROOT = ROOT / "marketing" / "google-play"


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def inspect_png(path: Path) -> dict:
    with Image.open(path) as im:
        im.verify()
    with Image.open(path) as im:
        info = {
            "path": str(path),
            "name": path.name,
            "size": list(im.size),
            "mode": im.mode,
            "bands": list(im.getbands()),
            "bytes": path.stat().st_size,
            "sha256": sha256_file(path),
        }
        if "A" in im.getbands():
            alpha = im.getchannel("A")
            a_min, a_max = alpha.getextrema()
            info["alpha_min"] = int(a_min)
            info["alpha_max"] = int(a_max)
        return info


def validate_assets() -> dict:
    icon = ASSET_ROOT / "icon" / "nomnom-google-play-icon-512.png"
    feature = ASSET_ROOT / "feature-graphic" / "nomnom-feature-graphic-1024x500.png"
    shots_dir = ASSET_ROOT / "screenshots"
    preview_dir = ASSET_ROOT / "preview"

    expected_shots = [
        "01-meet-nom.png",
        "02-ai-photo-logging.png",
        "03-describe-meal.png",
        "04-calories-macros.png",
        "05-log-your-way.png",
        "06-nom-reactions.png",
        "07-customize-nom.png",
        "08-progress-report.png",
    ]
    expected_preview_25 = [f"25pct-{n}" for n in expected_shots]

    icon_info = inspect_png(icon)
    feature_info = inspect_png(feature)
    shots_info = [inspect_png(shots_dir / name) for name in expected_shots]
    preview_25_info = [inspect_png(preview_dir / name) for name in expected_preview_25]

    shot_files_actual = sorted([p.name for p in shots_dir.glob("*.png")])
    preview_25_actual = sorted([p.name for p in preview_dir.glob("25pct-*.png")])

    checks = {
        "icon_512": icon_info["size"] == [512, 512],
        "icon_under_1mb": icon_info["bytes"] < 1024 * 1024,
        "icon_rgba": icon_info["mode"] == "RGBA",
        "icon_alpha_fully_opaque": icon_info.get("alpha_min") == 255 and icon_info.get("alpha_max") == 255,
        "feature_1024x500": feature_info["size"] == [1024, 500],
        "feature_rgb": feature_info["mode"] == "RGB",
        "feature_under_15mb": feature_info["bytes"] < 15 * 1024 * 1024,
        "screenshots_count_8_exact_names": shot_files_actual == sorted(expected_shots),
        "screenshots_all_1080x1920": all(i["size"] == [1080, 1920] for i in shots_info),
        "screenshots_all_rgb": all(i["mode"] == "RGB" for i in shots_info),
        "screenshots_ratio_9_16": all(abs((i["size"][0] / i["size"][1]) - (9 / 16)) < 1e-9 for i in shots_info),
        "preview_25_count_exact_names": preview_25_actual == sorted(expected_preview_25),
        "preview_25_all_270x480": all(i["size"] == [270, 480] for i in preview_25_info),
        "preview_25_all_rgb": all(i["mode"] == "RGB" for i in preview_25_info),
    }

    return {
        "icon": icon_info,
        "feature": feature_info,
        "screenshots": shots_info,
        "preview_25pct": preview_25_info,
        "checks": checks,
    }


def verify_baseline_hashes() -> dict:
    baseline_path = ASSET_ROOT / "source" / "production-baseline-sha256.json"
    baseline = json.loads(baseline_path.read_text())

    missing = []
    mismatched = []
    matched = 0

    for rel, expected_hash in baseline.items():
        file_path = ROOT / rel
        if not file_path.exists():
            missing.append(rel)
            continue
        actual_hash = sha256_file(file_path)
        if actual_hash != expected_hash:
            mismatched.append(
                {"file": rel, "expected": expected_hash, "actual": actual_hash}
            )
        else:
            matched += 1

    return {
        "baseline_file": str(baseline_path),
        "baseline_entries": len(baseline),
        "matched": matched,
        "missing": missing,
        "mismatched": mismatched,
    }


def main() -> None:
    asset_validation = validate_assets()
    baseline_validation = verify_baseline_hashes()

    capture_manifest = json.loads((ASSET_ROOT / "source" / "capture-manifest.json").read_text())
    live_api_forwarded = capture_manifest.get("network_counts", {}).get("live_api_forwarded")

    result = {
        "asset_validation": asset_validation,
        "baseline_validation": baseline_validation,
        "capture_manifest_assertions": {
            "isolation_before_first_navigation": capture_manifest.get("isolation_before_first_navigation"),
            "all_api_and_revenuecat_forwarding_disabled": capture_manifest.get("all_api_and_revenuecat_forwarding_disabled"),
            "live_api_forwarded": live_api_forwarded,
        },
    }

    out_path = ASSET_ROOT / "source" / "iteration25-static-qa-validation.json"
    out_path.write_text(json.dumps(result, indent=2))
    print(f"Wrote {out_path}")
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()