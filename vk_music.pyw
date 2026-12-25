import json
import time
from http.server import BaseHTTPRequestHandler, HTTPServer
from pypresence import Presence, ActivityType

CLIENT_ID = "ВСТАВЬТЕ_СЮДА_APPLICATION_ID"
TOKEN = "ВСТАВЬТЕ_СЮДА_APPLICATION_ID"
rpc = None

class BridgeHandler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        pass

    def _send(self, code, data):
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(json.dumps(data).encode("utf-8"))

    def do_GET(self):
        self._send(200, {"ok": True})

    def do_POST(self):
        global rpc
        if self.headers.get("X-Bridge-Token") != TOKEN:
            return self._send(401, {"error": "unauthorized"})

        length = int(self.headers.get("Content-Length", 0))
        d = json.loads(self.rfile.read(length).decode("utf-8"))

        if not d.get("playing") or not d.get("title"):
            if rpc:
                try:
                    rpc.clear()
                except Exception:
                    rpc = None
            return self._send(200, {"ok": True})

        try:
            if not rpc:
                rpc = Presence(CLIENT_ID)
                rpc.connect()

            kw = {
                "activity_type": ActivityType.LISTENING,
                "details": str(d["title"])[:128],
                "state": str(d.get("artist") or "VK Музыка")[:128],
                "large_image": d.get("cover") or "vk_music_logo",
                "large_text": "VK Музыка",
            }
            if d.get("duration") and d.get("current") is not None:
                st = int(time.time() - d["current"])
                kw["start"] = st
                kw["end"] = int(st + d["duration"])

            rpc.update(**kw)
            print("Сейчас играет:", d.get("artist"), "-", d.get("title"))
        except Exception as e:
            print("Ошибка Discord:", e)
            rpc = None

        self._send(200, {"ok": True})

print("МОСТ РАБОТАЕТ! Окно не закрывайте, включайте музыку в ВК...")
HTTPServer(("127.0.0.1", 17321), BridgeHandler).serve_forever()
