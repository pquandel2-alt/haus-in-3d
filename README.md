# 3D House View für Home Assistant

Eine Home-Assistant-App für drehbare Hausmodelle. Fenster, Türen und Leuchten können einzeln ausgewählt und mit mehreren Home-Assistant-Entitäten verbunden werden. Ein Fenster kann zum Beispiel gleichzeitig den Kontaktsensor anzeigen und den Rollladen bedienen.

## Installation und Modell

In Home Assistant unter **Einstellungen → Apps → App-Store → Repositories** `https://github.com/pquandel2-alt/haus-in-3d` hinzufügen. **3D House View** installieren, starten und die Weboberfläche öffnen. Die App verwendet Home Assistant Ingress und steht Administratoren zur Verfügung.

Über **Modell importieren** eine `*.model.json` laden. Unter **Bearbeiten** kannst du Entitäten an ein Objekt hängen, eine neue Leuchte, Tür oder ein neues Fenster auf einer Fläche platzieren und anschließend Position, Höhe, Breite und Drehung anpassen. Unter **Modell exportieren** kannst du die Szene gemeinsam mit ihren Zuordnungen sichern.

Beim Drehen passen sich die Außenwände an den Blickwinkel an. Verknüpfte Fenster und Türen sind direkt im Modell auswählbar. **Live-Anzeigen** blendet die Temperatur- und Gerätekarten ein. Über **Bearbeiten → Wert anzeigen** kannst du eine zugeordnete Entität zusätzlich im Modell anzeigen. Im Rollladen-Bedienfeld lässt sich die Zielöffnung auswählen, sofern das Gerät Positionsfahrten unterstützt.

Das Modell und die Entitätszuordnungen werden in der lokalen App-Datenbankdatei unter `/data` gespeichert. Der Home-Assistant-Token bleibt auf dem Server. Der Quellcode enthält keine realen Hausmodelle.

## Entwicklung

Im Verzeichnis `haus_3d/frontend` bauen `npm ci` und `npm run build` die Oberfläche. Im Verzeichnis `haus_3d` die Python-Abhängigkeiten mit `pip install -r requirements.txt` installieren und `python -m unittest discover -s tests` ausführen. Für lokale Browsertests kann die Anwendung mit `HAUS_3D_LOCAL_PREVIEW=1 HAUS_3D_STATIC=frontend/dist HAUS_3D_DATA=/tmp/haus-3d-dev python server.py` gestartet werden. Der Vorschaumodus bindet an Loopback und simuliert keine Geräteaktionen.
