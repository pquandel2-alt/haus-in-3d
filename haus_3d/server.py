import json
import logging
import os
import re
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.error import URLError
from urllib.parse import parse_qs, urlsplit
from urllib.request import Request, urlopen

from websockets.exceptions import WebSocketException
from websockets.sync.client import connect

from model import Conflict, ENTITY_ID, ModelStore, canonical_model, merge_model_patch, number, require, string_matches

TOKEN = os.environ.get("SUPERVISOR_TOKEN", "")
DEMO = os.environ.get("HAUS_3D_LOCAL_PREVIEW") == "1"
DATA = Path(os.environ.get("HAUS_3D_DATA", "/data"))
STATIC = Path(os.environ.get("HAUS_3D_STATIC", Path(__file__).parent / "static"))
STORE = ModelStore(DATA / "model.json")
PORT = int(os.environ.get("HAUS_3D_PORT", "8099"))
MAX_BODY = 2_000_000
ADMIN_LOCK = threading.Lock()
ADMIN_CACHE = (0, set())
SERVICES = {
    "light": {"turn_on", "turn_off"}, "switch": {"turn_on", "turn_off"},
    "cover": {"open_cover", "close_cover", "stop_cover", "set_cover_position"},
    "climate": {"set_temperature"}, "water_heater": {"set_temperature"}, "fan": {"turn_on", "turn_off"},
    "scene": {"turn_on"}, "script": {"turn_on"}, "button": {"press"},
    "input_boolean": {"turn_on", "turn_off"}, "media_player": {"media_play_pause", "turn_on", "turn_off"},
    "select": {"select_option"}, "input_select": {"select_option"},
}
ATTRIBUTES = {"friendly_name", "device_class", "unit_of_measurement", "current_position", "temperature",
              "current_temperature", "min_temp", "max_temp", "target_temp_step", "brightness", "supported_features", "options", "supported_color_modes"}


def ha_request(path, body=None):
    data = json.dumps(body).encode() if body is not None else None
    req = Request(f"http://supervisor/core/api/{path}", data=data,
                  headers={"Authorization": f"Bearer {TOKEN}", "Content-Type": "application/json"})
    with urlopen(req, timeout=9) as response:
        return json.load(response)


def authenticated_admin(user_id):
    global ADMIN_CACHE
    with ADMIN_LOCK:
        now = time.monotonic()
        if now >= ADMIN_CACHE[0]:
            with connect("ws://supervisor/core/websocket", open_timeout=5, close_timeout=1, proxy=None) as ws:
                require(json.loads(ws.recv(timeout=5)).get("type") == "auth_required")
                ws.send(json.dumps({"type": "auth", "access_token": TOKEN}))
                require(json.loads(ws.recv(timeout=5)).get("type") == "auth_ok")
                ws.send('{"type":"config/auth/list","id":1}')
                result = json.loads(ws.recv(timeout=5))
                require(result.get("success") is True)
            admins = {u["id"] for u in result["result"] if u.get("is_active") and not u.get("system_generated")
                      and (u.get("is_owner") or "system-admin" in u.get("group_ids", []))}
            ADMIN_CACHE = (now + 30, admins)
        return user_id in ADMIN_CACHE[1]


ROOM_DOMAINS = {"light", "cover"}
NON_ROOM_LIGHT = re.compile(r"display|bildschirm|speaker|satellite|satellit|alexa|amazon[_-]echo", re.I)


def is_room_device(entity):
    domain = entity.split(".", 1)[0]
    return domain in ROOM_DOMAINS and not (domain == "light" and NON_ROOM_LIGHT.search(entity))

ROOMS_TEMPLATE = """{%- set ns = namespace(items=[]) -%}
{%- for area in areas() -%}
  {%- set ns.items = ns.items + [{"name": area_name(area), "entities": area_entities(area)}] -%}
{%- endfor -%}
{%- set ns.groups = [] -%}
{%- for entity in states.light if entity.attributes.entity_id is defined and entity.attributes.entity_id is not string -%}
  {%- set ns.groups = ns.groups + [{"entity": entity.entity_id, "members": entity.attributes.entity_id}] -%}
{%- endfor -%}
{{ {"areas": ns.items, "groups": ns.groups} | to_json }}"""


def room_devices_map(model):
    room_ids = {surface["binding"] for level in model["levels"].values() for surface in level["floors"]
                if surface["material"] in ("floor", "floor plain") and surface["binding"] in model["bindings"]}
    registry = {"areas": [], "groups": []} if DEMO or not room_ids else ha_request("template", {"template": ROOMS_TEMPLATE})
    areas = registry["areas"]
    result = {}
    for binding_id in room_ids:
        binding = model["bindings"][binding_id]
        label = binding["name"].strip().removeprefix("Fußbodenheizung ").strip()
        name = label.casefold()
        matches = [area for area in areas if area["name"].strip().casefold() == name]
        if not matches and name == "wohnbereich":
            # An open-plan model floor can represent multiple areas in HA.
            matches = [area for area in areas if area["name"].strip().casefold() in {"wohnzimmer", "esszimmer", "küche"}]
        local = [entity for entity in binding["entities"] if is_room_device(entity)]
        mapped = {entity for area in matches for entity in area["entities"] if is_room_device(entity)}
        lights = {entity for entity in mapped | set(local) if entity.startswith("light.")}
        groups = {g["entity"] for g in registry["groups"] if g["members"] and set(g["members"]) <= lights}
        shared_lights = sorted(g["entity"] for g in registry["groups"]
                               if g["entity"] not in groups and lights.intersection(g["members"]))
        result[binding_id] = {"matched": bool(matches), "label": label, "shared_lights": shared_lights,
                              "entities": list(dict.fromkeys(local + sorted(mapped | groups)))}
    return result


def room_devices(model, binding_id):
    if binding_id not in model["bindings"] or not any(
        surface["binding"] == binding_id and surface["material"] in ("floor", "floor plain")
        for level in model["levels"].values() for surface in level["floors"]
    ):
        return None
    return room_devices_map(model).get(binding_id)

def command(payload, model):
    require(isinstance(payload, dict), "Ungültige Geräteaktion.")
    entity, action = payload.get("entity"), payload.get("action")
    obj = payload.get("object")
    require(string_matches(ENTITY_ID, entity) and isinstance(obj, str), "Wähle ein zugeordnetes Gerät.")
    domain = entity.split(".", 1)[0]
    linked = entity in model["bindings"].get(obj, {}).get("entities", [])
    if not linked and domain in ROOM_DOMAINS:
        room = room_devices(model, obj)
        linked = room is not None and entity in room["entities"]
    require(linked, "Das Gerät gehört nicht zu diesem Objekt oder Raum.")
    require(isinstance(action, str) and action in SERVICES.get(domain, ()), "Diese Aktion ist für das Gerät nicht verfügbar.")
    data = {"entity_id": entity}
    if action == "set_cover_position":
        value = payload.get("value")
        require(type(value) is int and 0 <= value <= 100, "Die Position muss zwischen 0 und 100 liegen.")
        data["position"] = value
    elif action == "set_temperature":
        value = payload.get("value")
        state = ha_request(f"states/{entity}")
        attributes = state.get("attributes", {})
        require(number(value, attributes.get("min_temp", 5), attributes.get("max_temp", 35)),
                "Die Solltemperatur liegt außerhalb des Gerätebereichs.")
        data["temperature"] = value
    elif action == "select_option":
        value = payload.get("value")
        state = ha_request(f"states/{entity}")
        require(isinstance(value, str) and value in state.get("attributes", {}).get("options", []),
                "Diese Einstellung ist für das Gerät nicht verfügbar.")
        data["option"] = value
    elif domain == "light" and action == "turn_on" and payload.get("value") is not None:
        value = payload["value"]
        require(type(value) is int and 1 <= value <= 100, "Die Helligkeit muss zwischen 1 und 100 liegen.")
        data["brightness_pct"] = value
    ha_request(f"services/{domain}/{action}", data)


class Handler(BaseHTTPRequestHandler):
    def send(self, code, message, content_type="application/json; charset=utf-8"):
        data = message if isinstance(message, bytes) else json.dumps(message, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Content-Security-Policy", "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'self'; object-src 'none'; base-uri 'none'")
        self.end_headers()
        self.wfile.write(data)

    def authorize(self):
        if DEMO and self.client_address[0] == "127.0.0.1":
            return True
        user = self.headers.get("X-Remote-User-Id", "")
        if self.client_address[0] != "172.30.32.2" or not user or not authenticated_admin(user):
            self.send(403, {"error": "Öffne die App als Administrator über Home Assistant."})
            return False
        return True

    def body(self):
        require(self.headers.get("X-Haus-3D") == "1" and self.headers.get_content_type() == "application/json",
                "Ungültige Anfrage.")
        length = int(self.headers.get("Content-Length", "0"))
        require(0 < length <= MAX_BODY, "Die Datei darf höchstens 2 MB groß sein.")
        data = json.loads(self.rfile.read(length))
        require(isinstance(data, dict))
        return data

    def route(self, method):
        try:
            if not self.authorize():
                return
            path = urlsplit(self.path).path
            if method == "GET" and path in ("/", "/index.html", "/app.js", "/styles.css"):
                name = "index.html" if path == "/" else path[1:]
                mime = {"index.html": "text/html", "app.js": "text/javascript", "styles.css": "text/css"}[name]
                self.send(200, (STATIC / name).read_bytes(), f"{mime}; charset=utf-8")
            elif method == "GET" and path == "/api/model":
                self.send(200, {**STORE.read(), "preview": DEMO})
            elif method == "PUT" and path == "/api/model":
                body = self.body()
                self.send(200, STORE.write(body.get("revision"), body.get("model")))
            elif method == "GET" and path == "/api/entities":
                states = [] if DEMO else ha_request("states")
                self.send(200, [{"entity_id": e["entity_id"], "state": e["state"],
                                 "attributes": {k: v for k, v in e.get("attributes", {}).items() if k in ATTRIBUTES}} for e in states])
            elif method == "GET" and path == "/api/cover-state":
                entity = parse_qs(urlsplit(self.path).query).get("id", [""])[0]
                require(not DEMO and entity.startswith("cover.") and string_matches(ENTITY_ID, entity),
                        "Ungültiger Rollladen.")
                state = ha_request(f"states/{entity}")
                self.send(200, {"entity_id": state["entity_id"], "state": state["state"],
                                "attributes": {k: v for k, v in state.get("attributes", {}).items() if k in ATTRIBUTES}})
            elif method == "GET" and path == "/api/rooms":
                self.send(200, room_devices_map(STORE.read()["model"]))
            elif method == "GET" and path == "/api/room":
                binding_id = parse_qs(urlsplit(self.path).query).get("id", [""])[0]
                room = room_devices(STORE.read()["model"], binding_id)
                self.send(200 if room is not None else 404, room if room is not None else {"error": "Raum nicht gefunden."})
            elif method == "POST" and path == "/api/command":
                require(not DEMO, "In der lokalen Vorschau sind keine Geräte verbunden.")
                command(self.body(), STORE.read()["model"])
                self.send(200, {"success": True})
            else:
                self.send(404, {"error": "Seite nicht gefunden."})
        except Conflict as error:
            self.send(409, {"error": str(error)})
        except (ValueError, RecursionError) as error:
            self.send(400, {"error": str(error)})
        except (URLError, WebSocketException, TimeoutError, OSError):
            logging.exception("Home Assistant or model storage unavailable")
            self.send(503, {"error": "Home Assistant oder der Modellspeicher ist gerade nicht erreichbar."})

    def do_GET(self):
        self.route("GET")

    def do_PUT(self):
        self.route("PUT")

    def do_POST(self):
        self.route("POST")


if __name__ == "__main__":
    if not DEMO and not TOKEN:
        raise SystemExit("SUPERVISOR_TOKEN fehlt.")
    options = DATA / "options.json"
    if options.is_file():
        try:
            settings = json.loads(options.read_text())
            current = STORE.read()
            initial = settings.get("initial_model")
            if initial and current["revision"] == 0:
                saved = STORE.write(0, json.loads(initial))
                print(f"Hausmodell importiert. Revision {saved['revision']}.", flush=True)
                current = saved
            update = settings.get("model_patch")
            if update and current["revision"]:
                merged = merge_model_patch(current["model"], json.loads(update))
                if merged != canonical_model(current["model"]):
                    saved = STORE.write(current["revision"], merged)
                    walls = sum(len(level["walls"]) for level in merged["levels"].values())
                    print(f"Hausmodell ergänzt. Revision {saved['revision']}: {walls} Außenwände, {len(merged['objects'])} ergänzte Objekte und {len(merged['status_cards'])} Live-Anzeigen.", flush=True)
        except (Conflict, ValueError, OSError):
            logging.error("Hausmodell konnte nicht automatisch geladen oder ergänzt werden.")
    ThreadingHTTPServer(("127.0.0.1" if DEMO else "0.0.0.0", PORT), Handler).serve_forever()
