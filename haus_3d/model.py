import json
import math
import os
import re
import tempfile
from threading import RLock

ENTITY_ID = re.compile(r"[a-z0-9_]+\.[a-z0-9_]+\Z")
OBJECT_ID = re.compile(r"[a-zA-Z0-9_:-]{1,100}\Z")
COLOR = re.compile(r"(?:#[0-9a-fA-F]{6}|[a-z -]{1,40})\Z")
EMPTY_MODEL = {"levels": {"eg": {"floors": [], "boxes": [], "windows": []},
                           "dg": {"floors": [], "boxes": [], "windows": []}}, "bindings": {}, "objects": [], "status_cards": []}
CARD_ATTRIBUTES = {"temperature", "current_temperature", "current_position", "brightness"}


def require(condition, message="Ungültiges Hausmodell."):
    if not condition:
        raise ValueError(message)


def number(value, lower=-200, upper=200):
    return type(value) in (float, int) and lower <= value <= upper and math.isfinite(value)


def coordinates(value, count, lower=-200, upper=200):
    return isinstance(value, list) and len(value) == count and all(number(x, lower, upper) for x in value)


def string_matches(pattern, value):
    return isinstance(value, str) and pattern.fullmatch(value) is not None


def bounded_list(value, limit):
    require(isinstance(value, list) and len(value) <= limit)
    return value


def id_or_empty(value):
    return value is None or string_matches(OBJECT_ID, value)


def canonical_model(data):
    require(isinstance(data, dict))
    levels = data.get("levels")
    require(isinstance(levels, dict) and set(levels) == {"eg", "dg"})
    result = {"levels": {}, "bindings": {}, "objects": [], "status_cards": []}
    for floor, level in levels.items():
        require(isinstance(level, dict))
        target = result["levels"][floor] = {"floors": [], "boxes": [], "windows": [], "walls": []}
        for wall in bounded_list(level.get("walls", []), 80):
            target["walls"].append(canonical_wall(wall))
        for surface in bounded_list(level.get("floors"), 300):
            require(isinstance(surface, dict))
            points = bounded_list(surface.get("points"), 80)
            require(len(points) >= 3 and all(coordinates(point, 2) for point in points))
            require(string_matches(COLOR, surface.get("material")) and id_or_empty(surface.get("binding")))
            cleaned = {k: surface.get(k) for k in ("points", "material", "binding")}
            if surface.get("seamless") is True:
                cleaned["seamless"] = True
            target["floors"].append(cleaned)
        for box in bounded_list(level.get("boxes"), 650):
            require(isinstance(box, dict) and coordinates(box.get("origin"), 3) and coordinates(box.get("size"), 3, 0, 60))
            require(string_matches(COLOR, box.get("material")) and id_or_empty(box.get("binding")))
            target["boxes"].append({k: box.get(k) for k in ("origin", "size", "material", "binding")})
        for window in bounded_list(level.get("windows"), 150):
            target["windows"].append(upright(window))
        if "door" in level:
            target["door"] = upright(level["door"])
        if "tank" in level:
            tank = level["tank"]
            require(isinstance(tank, dict) and coordinates(tank.get("origin"), 2) and id_or_empty(tank.get("binding")))
            target["tank"] = {"origin": tank["origin"], "binding": tank.get("binding")}
        if "pole" in level:
            pole = level["pole"]
            require(isinstance(pole, dict) and coordinates(pole.get("origin"), 2) and number(pole.get("height"), .05, 15))
            target["pole"] = {"origin": pole["origin"], "height": pole["height"]}
        if "gable" in level:
            gable = bounded_list(level["gable"], 20)
            require(len(gable) >= 3 and all(coordinates(point, 2) for point in gable))
            target["gable"] = gable
    bindings = data.get("bindings", {})
    require(isinstance(bindings, dict) and len(bindings) <= 500)
    for key, binding in bindings.items():
        require(string_matches(OBJECT_ID, key) and isinstance(binding, dict))
        name = binding.get("name", "Objekt")
        require(isinstance(name, str) and 0 < len(name.strip()) <= 120)
        legacy = binding.get("entity")
        entities = bounded_list(binding.get("entities", [legacy] if legacy else []), 16)
        require(all(string_matches(ENTITY_ID, entity) for entity in entities))
        result["bindings"][key] = {"name": name.strip(), "entities": list(dict.fromkeys(entities))}
    seen = set()
    for obj in bounded_list(data.get("objects", []), 250):
        require(isinstance(obj, dict) and string_matches(OBJECT_ID, obj.get("id")))
        require(obj["id"] not in seen and obj.get("floor") in levels and obj.get("kind") in ("window", "door", "light"))
        require(coordinates(obj.get("position"), 3) and number(obj.get("angle"), -360, 360))
        require(coordinates(obj.get("size"), 2, .08, 12))
        seen.add(obj["id"])
        result["objects"].append({k: obj[k] for k in ("id", "floor", "kind", "position", "angle", "size")})
    seen_cards = set()
    for card in bounded_list(data.get("status_cards", []), 50):
        cleaned = canonical_card(card)
        require(cleaned["id"] not in seen_cards)
        seen_cards.add(cleaned["id"])
        result["status_cards"].append(cleaned)
    return result


def canonical_wall(wall):
    require(isinstance(wall, dict) and string_matches(OBJECT_ID, wall.get("id")))
    require(coordinates(wall.get("origin"), 2) and wall.get("along") in ("u", "v"))
    require(number(wall.get("length"), .1, 60) and number(wall.get("height"), .1, 12))
    require(wall.get("normal") in (-1, 1))
    return {k: wall[k] for k in ("id", "origin", "along", "length", "height", "normal")}


def canonical_card(card):
    require(isinstance(card, dict) and string_matches(OBJECT_ID, card.get("id")))
    require(isinstance(card.get("title"), str) and len(card["title"]) <= 90 and id_or_empty(card.get("anchor")))
    require(coordinates(card.get("offset"), 2, -300, 300) and card.get("style") in ("strip", "room", "summary"))
    fields = []
    for field in bounded_list(card.get("fields"), 10):
        require(isinstance(field, dict) and string_matches(ENTITY_ID, field.get("entity")))
        require(isinstance(field.get("label"), str) and len(field["label"]) <= 60)
        attribute = field.get("attribute")
        require(attribute is None or (isinstance(attribute, str) and attribute in CARD_ATTRIBUTES))
        fields.append({"entity": field["entity"], "label": field["label"], "attribute": attribute})
    return {"id": card["id"], "title": card["title"], "anchor": card.get("anchor"), "offset": card["offset"],
            "style": card["style"], "fields": fields}


def merge_model_patch(model, patch):
    """Apply an additive administrator import without replacing user-edited objects."""
    require(isinstance(patch, dict))
    additions = canonical_model({**EMPTY_MODEL, **patch})
    current = canonical_model(model)
    for floor, level in additions["levels"].items():
        walls = current["levels"][floor]["walls"]
        existing = {wall["id"] for wall in walls}
        walls.extend(wall for wall in level["walls"] if wall["id"] not in existing)
    existing_objects = {obj["id"] for obj in current["objects"]}
    assigned_entities = {entity for binding in current["bindings"].values() for entity in binding["entities"]}
    blocked = {
        obj["id"] for obj in additions["objects"]
        if obj["id"] in existing_objects or (
            obj["id"] not in current["bindings"]
            and bool(assigned_entities.intersection(additions["bindings"].get(obj["id"], {}).get("entities", [])))
        )
    }
    current["objects"].extend(obj for obj in additions["objects"] if obj["id"] not in blocked)
    for key, binding in additions["bindings"].items():
        if key not in blocked:
            current["bindings"].setdefault(key, binding)
    existing_cards = {card["id"] for card in current["status_cards"]}
    current["status_cards"].extend(card for card in additions["status_cards"] if card["id"] not in existing_cards)
    return canonical_model(current)


def upright(value):
    require(isinstance(value, dict) and coordinates(value.get("origin"), 3) and value.get("along") in ("u", "v"))
    require(number(value.get("width"), .05, 30) and number(value.get("height"), .05, 20) and id_or_empty(value.get("binding")))
    return {k: value.get(k) for k in ("origin", "along", "width", "height", "binding")}


class Conflict(Exception):
    pass


class ModelStore:
    def __init__(self, path):
        self.path = path
        self.lock = RLock()

    def read(self):
        with self.lock:
            if self.path.is_file():
                return json.loads(self.path.read_text())
            return {"revision": 0, "model": canonical_model(EMPTY_MODEL)}

    def write(self, revision, model):
        model = canonical_model(model)
        with self.lock:
            current = self.read()
            if type(revision) is not int or current["revision"] != revision:
                raise Conflict("Das Modell wurde an anderer Stelle geändert. Lade die Seite neu.")
            data = {"revision": revision + 1, "model": model}
            self.path.parent.mkdir(parents=True, exist_ok=True)
            fd, temp = tempfile.mkstemp(dir=self.path.parent)
            try:
                with os.fdopen(fd, "w") as handle:
                    json.dump(data, handle, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
                    handle.flush()
                    os.fsync(handle.fileno())
                os.replace(temp, self.path)
            finally:
                if os.path.exists(temp):
                    os.unlink(temp)
            return data
