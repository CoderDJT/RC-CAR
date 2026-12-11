"""Build Espressif's UVC driver and USB Host for the Arduino/IDF 5.5 target."""
import hashlib
import os
from pathlib import Path
import secrets
import urllib.request
import zipfile

Import("env")

root = Path(env.subst("$PROJECT_DIR"))
cache = root / ".pio"
cache.mkdir(exist_ok=True)
usb = Path(os.getenv("RC_CAR_IDF_PATH", "C:/esp/v5.5.5/esp-idf")) / "components" / "usb"
if not (usb / "enum.c").is_file():
    raise RuntimeError("Set RC_CAR_IDF_PATH to the ESP-IDF 5.5.5 source tree (containing components/usb)")

url = ("https://components.espressif.com/api/downloads/?object_type=component"
       "&object_id=1b9674f8-993d-4f30-b2f3-500835a1c601")
digest = "5ed85ec7c5b155e4c4ca20d3a903259a55d495ffadcb83a4fefdb449abd1343e"
archive = cache / "usb_host_uvc-2.6.1.zip"
if not archive.exists():
    with urllib.request.urlopen(url, timeout=60) as response:
        data = response.read()
    if hashlib.sha256(data).hexdigest() != digest:
        raise RuntimeError("Unexpected UVC driver download")
    archive.write_bytes(data)
if hashlib.sha256(archive.read_bytes()).hexdigest() != digest:
    raise RuntimeError("UVC driver checksum mismatch")
uvc = cache / "usb_host_uvc"
marker = uvc / digest
if not marker.exists():
    with zipfile.ZipFile(archive) as z:
        for name in z.namelist():
            parts = Path(name).parts
            if len(parts) == 2 or parts[1] in ("include", "private_include"):
                z.extract(name, cache)
    marker.touch()

# In 2.6.1, partial transfer allocation failure frees the array, then the
# stream-open unwind calls the same cleanup again. Make cleanup idempotent.
# Derive the local fix from the verified archive, including on cached builds.
with zipfile.ZipFile(archive) as z:
    original = z.read("usb_host_uvc/uvc_host.c")
release = b"    free(uvc_stream->constant.xfers);"
if original.count(release) != 1:
    raise RuntimeError("Review USB transfer cleanup against this driver version")
patched = original.replace(release, release + b"\n    uvc_stream->constant.xfers = NULL;\n    uvc_stream->constant.num_of_xfers = 0;")
driver = uvc / "uvc_host.c"
if driver.read_bytes() != patched:
    driver.write_bytes(patched)

wifi = root / "firmware" / "video_wifi.h"
if not wifi.exists():
    password = secrets.token_hex(6)
    wifi.write_text(f'#define RC_VIDEO_PASSWORD "{password}"\n', encoding="ascii")
    print("Created Wi-Fi password in firmware/video_wifi.h")

# Override the SDK's precompiled USB objects, without changing the installed SDK.
env.Prepend(CPPPATH=[str(usb / "include"), str(usb / "private_include"),
                     str(uvc / "include"), str(uvc / "private_include"),
                     str(uvc / "include" / "esp_private")])
env.Append(CFLAGS=["-include", str(root / "firmware" / "usb_config.h")])
env.BuildSources("$BUILD_DIR/usb_host", str(usb), src_filter=["+<*.c>"])
env.BuildSources("$BUILD_DIR/uvc", str(uvc), src_filter=["+<uvc_*.c>"])
