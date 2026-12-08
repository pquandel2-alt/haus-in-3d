import pathlib
import tempfile
import unittest
from copy import deepcopy
from unittest.mock import patch

from model import Conflict, EMPTY_MODEL, ModelStore, canonical_model
from server import command


class ModelTests(unittest.TestCase):
    def setUp(self):
        self.data = deepcopy(EMPTY_MODEL)
        self.data["bindings"]["kitchen-window"] = {
            "name": "Küchenfenster", "entities": ["cover.kitchen", "binary_sensor.kitchen_window"],
        }

    def test_roundtrip_preserves_multiple_entity_assignments_and_revision(self):
        with tempfile.TemporaryDirectory() as path:
            store = ModelStore(pathlib.Path(path) / "model.json")
            expected = canonical_model(self.data)
            saved = store.write(0, self.data)
            self.assertEqual(saved, {"revision": 1, "model": expected})
            self.assertEqual(store.read(), saved)
            with self.assertRaises(Conflict):
                store.write(0, self.data)
            self.assertEqual(store.read(), saved)

    def test_geometry_and_legacy_binding(self):
        self.data["bindings"]["other"] = {"name": "Licht", "entity": "light.living"}
        self.data["objects"] = [{"id": "other", "kind": "light", "floor": "eg", "position": [0, 2.4, 1], "angle": 0, "size": [.4, .14]}]
        model = canonical_model(self.data)
        self.assertEqual(model["bindings"]["other"]["entities"], ["light.living"])
        self.assertEqual(model["objects"], self.data["objects"])
        self.data["objects"][0]["size"][0] = -1
        with self.assertRaises(ValueError):
            canonical_model(self.data)

    @patch("server.ha_request")
    def test_only_a_supported_action_on_a_linked_entity_reaches_core(self, home_assistant):
        request = {"object": "kitchen-window", "entity": "cover.kitchen", "action": "set_cover_position", "value": 60}
        command(request, self.data)
        home_assistant.assert_called_once_with("services/cover/set_cover_position", {"entity_id": "cover.kitchen", "position": 60})
        for update in ({"entity": "cover.other"}, {"action": "toggle"}, {"value": 101},
                       {"entity": "binary_sensor.kitchen_window", "action": "open_cover"}):
            with self.assertRaises(ValueError):
                command({**request, **update}, self.data)
        self.assertEqual(home_assistant.call_count, 1)


if __name__ == "__main__":
    unittest.main()
