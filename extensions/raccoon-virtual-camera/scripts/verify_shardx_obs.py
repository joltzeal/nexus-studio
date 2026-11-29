#!/usr/bin/env python3
"""End-to-end local verification of the macOS OBS AVFoundation camera bridge in ShardX."""

from __future__ import annotations

import argparse
import http.server
import json
import os
import shutil
import socket
import struct
import subprocess
import tempfile
import threading
import time
import urllib.request


class _TestPageHandler(http.server.BaseHTTPRequestHandler):
    def do_GET(self) -> None:
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.end_headers()
        self.wfile.write(
            b"<!doctype html><html><body>"
            b"<video id='v' autoplay playsinline muted></video>"
            b"<canvas id='c' width='32' height='32'></canvas>"
            b"</body></html>"
        )

    def log_message(self, *_args: object) -> None:
        pass


def _cdp_eval(ws_url: str, page_url: str, expression: str) -> dict:
    rest = ws_url.removeprefix("ws://")
    host_port, path = rest.split("/", 1)
    host, port = host_port.split(":")
    sock = socket.create_connection((host, int(port)), timeout=10)
    handshake = (
        f"GET /{path} HTTP/1.1\r\n"
        f"Host: {host_port}\r\n"
        "Upgrade: websocket\r\n"
        "Connection: Upgrade\r\n"
        "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n"
        "Sec-WebSocket-Version: 13\r\n\r\n"
    )
    sock.sendall(handshake.encode())
    buf = b""
    while b"\r\n\r\n" not in buf:
        buf += sock.recv(4096)

    def send_msg(payload_obj: dict) -> None:
        raw = json.dumps(payload_obj).encode()
        mask = b"\x12\x34\x56\x78"
        header = bytearray([0x81])
        length = len(raw)
        if length < 126:
            header.append(0x80 | length)
        elif length < 65536:
            header.append(0x80 | 126)
            header.extend(struct.pack("!H", length))
        else:
            header.append(0x80 | 127)
            header.extend(struct.pack("!Q", length))
        header.extend(mask)
        masked = bytes(b ^ mask[i % 4] for i, b in enumerate(raw))
        sock.sendall(bytes(header) + masked)

    def recv_msg() -> dict:
        def recvn(count: int) -> bytes:
            data = b""
            while len(data) < count:
                chunk = sock.recv(count - len(data))
                if not chunk:
                    raise RuntimeError("Unexpected WebSocket EOF")
                data += chunk
            return data

        while True:
            b0, b1 = recvn(2)
            length = b1 & 0x7F
            if length == 126:
                length = struct.unpack("!H", recvn(2))[0]
            elif length == 127:
                length = struct.unpack("!Q", recvn(8))[0]
            if b1 & 0x80:
                recvn(4)
            body = recvn(length)
            if (b0 & 0x0F) == 1:
                return json.loads(body.decode())

    try:
        send_msg({"id": 1, "method": "Page.enable"})
        send_msg({"id": 2, "method": "Page.navigate", "params": {"url": page_url}})
        while True:
            msg = recv_msg()
            if msg.get("method") == "Page.loadEventFired":
                break
        send_msg(
            {
                "id": 3,
                "method": "Runtime.evaluate",
                "params": {
                    "expression": expression,
                    "awaitPromise": True,
                    "returnByValue": True,
                },
            }
        )
        while True:
            msg = recv_msg()
            if msg.get("id") == 3:
                return msg["result"]["result"]["value"]
    finally:
        sock.close()


def _find_shardx_kernel() -> str:
    kernels_root = os.path.expanduser(
        "~/Library/Application Support/com.raccoon.desktop/v2/shardbrowser-kernels"
    )
    versions = sorted(
        d
        for d in os.listdir(kernels_root)
        if os.path.isdir(os.path.join(kernels_root, d))
    )
    if not versions:
        raise FileNotFoundError(f"No ShardX kernels found in {kernels_root}")
    return os.path.join(kernels_root, versions[-1])


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--dylib", required=True, help="Path to libraccoon_obs_camera_bridge.dylib")
    args = parser.parse_args()

    dylib_path = os.path.abspath(args.dylib)
    if not os.path.isfile(dylib_path):
        raise FileNotFoundError(dylib_path)

    kernel_root = _find_shardx_kernel()
    shardx_bin = os.path.join(
        kernel_root, "ShardX-Mac-arm64", "ShardX.app", "Contents", "MacOS", "ShardX"
    )
    fp_dir = os.path.join(kernel_root, "fingerprints")

    server = http.server.HTTPServer(("127.0.0.1", 0), _TestPageHandler)
    page_url = f"http://127.0.0.1:{server.server_port}/"
    threading.Thread(target=server.serve_forever, daemon=True).start()

    workdir = tempfile.mkdtemp(prefix="raccoon_obs_verify_")
    cases = [
        ("windows", "win-amd-00001114.json", "USB2.0 HD UVC WebCam (0bda:58f4)", ""),
        ("macos", "mac-m1-air13.json", "FaceTime HD Camera", ""),
        ("android", "android-motorola-edge-40-neo.json", "camera 0, facing back", "back"),
    ]
    procs: list[tuple[str, str, str, subprocess.Popen[bytes]]] = []
    try:
        for name, fp_file, expected_label, position in cases:
            udd = os.path.join(workdir, name)
            os.makedirs(udd, exist_ok=True)
            with open(os.path.join(fp_dir, fp_file), encoding="utf-8") as fh:
                fp = json.load(fh)
            fp.pop("_meta", None)
            fp.setdefault("media_devices", {})["video_input_count"] = 1
            fp["media_devices"]["video_input_labels"] = [expected_label]
            fp_path = os.path.join(udd, "fingerprint.json")
            with open(fp_path, "w", encoding="utf-8") as fh:
                json.dump(fp, fh)

            env = dict(os.environ)
            env["DYLD_INSERT_LIBRARIES"] = dylib_path
            env["RACCOON_OBS_CAMERA_NAME"] = expected_label
            env["RACCOON_OBS_CAMERA_MODEL"] = expected_label
            if position:
                env["RACCOON_OBS_CAMERA_POSITION"] = position

            proc = subprocess.Popen(
                [
                    shardx_bin,
                    f"--fingerprint-profile={fp_path}",
                    f"--user-data-dir={udd}",
                    "--no-first-run",
                    "--no-proxy-server",
                    "--use-fake-ui-for-media-stream",
                    "--headless=new",
                    "--remote-debugging-port=0",
                    "--remote-debugging-address=127.0.0.1",
                    "--remote-allow-origins=*",
                ],
                env=env,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
            procs.append((name, expected_label, udd, proc))

        js_probe = """(async () => {
            window.__activeStream = await navigator.mediaDevices.getUserMedia({ video: true });
            const video = document.getElementById("v");
            video.srcObject = window.__activeStream;
            await video.play();
            await new Promise((resolve) => setTimeout(resolve, 350));
            const canvas = document.getElementById("c");
            const ctx = canvas.getContext("2d");
            ctx.drawImage(video, 0, 0, 32, 32);
            const pixel = Array.from(ctx.getImageData(16, 16, 1, 1).data);
            const track = window.__activeStream.getVideoTracks()[0];
            const videoInputs = (await navigator.mediaDevices.enumerateDevices())
                .filter((d) => d.kind === "videoinput");
            return {
                videoWidth: video.videoWidth,
                videoHeight: video.videoHeight,
                pixelRGBA: pixel,
                videoInputCount: videoInputs.length,
                enumeratedLabel: videoInputs[0]?.label ?? null,
                enumeratedDeviceId: videoInputs[0]?.deviceId ?? null,
                trackLabel: track.label,
                trackDeviceId: track.getSettings().deviceId ?? null,
                facingMode: track.getSettings().facingMode ?? null,
            };
        })()"""

        for name, expected_label, udd, _proc in procs:
            port_file = os.path.join(udd, "DevToolsActivePort")
            for _ in range(60):
                if os.path.exists(port_file):
                    break
                time.sleep(0.1)
            with open(port_file, encoding="utf-8") as fh:
                cdp_port = fh.read().splitlines()[0].strip()

            page_ws = None
            for _ in range(30):
                targets = json.loads(
                    urllib.request.urlopen(f"http://127.0.0.1:{cdp_port}/json/list").read()
                )
                pages = [t["webSocketDebuggerUrl"] for t in targets if t.get("type") == "page"]
                if pages:
                    page_ws = pages[0]
                    break
                time.sleep(0.1)
            if not page_ws:
                raise RuntimeError(f"No page target for {name}")

            result = _cdp_eval(page_ws, page_url, js_probe)
            print(f"[{name}] {json.dumps(result, ensure_ascii=False)}")
            assert result["videoInputCount"] == 1, f"{name}: expected 1 camera, got {result}"
            assert result["enumeratedLabel"] == expected_label, f"{name}: enum mismatch {result}"
            assert result["trackLabel"] == expected_label, f"{name}: track mismatch {result}"
            assert result["enumeratedDeviceId"] == result["trackDeviceId"], f"{name}: id mismatch"
            assert result["videoWidth"] > 0 and result["videoHeight"] > 0, f"{name}: empty video"
            assert result["pixelRGBA"][3] == 255, f"{name}: invalid alpha pixel {result}"

        print("ALL CONCURRENT PROFILES VERIFIED SUCCESSFULLY.")
    finally:
        for _name, _label, _udd, proc in procs:
            proc.terminate()
            try:
                proc.wait(timeout=3)
            except subprocess.TimeoutExpired:
                proc.kill()
        shutil.rmtree(workdir, ignore_errors=True)
        server.shutdown()


if __name__ == "__main__":
    main()
