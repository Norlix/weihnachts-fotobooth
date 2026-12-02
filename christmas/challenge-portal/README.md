# Foto Challenge Portal

Öffentlich erreichbarer Dienst für die fünf Fotochallenges der Weihnachtsfeier. Gäste laden per QR-Code Fotos hoch, sehen alle Bilder, stimmen pro Challenge mit drei Stimmen ab und finden ein Ranking. Der Dienst läuft als Cloudflare Worker getrennt von der Fotobooth, damit vom Internet aus weder der Booth-PC noch dessen Admin-Bereich erreichbar sind.

## Aufbau

| Teil | Aufgabe |
|---|---|
| `src/index.js` | API für Upload, Galerie, Abstimmung, Ranking, Manifest für die Diashow und Admin |
| `src/s3.js` | Signatur für Backblaze B2, gleiche Methode wie `src/Service/Cloud/S3Client.php` |
| `src/jpeg.js` | Entfernt EXIF, XMP, IPTC und Kommentare, damit keine Standortdaten im Bucket landen |
| `public/` | Oberfläche (eine Seite mit Hash-Routen), Schriften und Sicherheits-Header |
| `schema.sql` | Tabellen für Bilder, Stimmen und Einstellungen in Cloudflare D1 |

Fotos liegen im privaten Bucket `muccenter-seasonparty-fotochallenge` unter `i/` (groß) und `t/` (Vorschau). Die Bilder erreichen die Gäste über `/img/f/<id>` und `/img/t/<id>`, die auf eine signierte Bucket-Adresse weiterleiten. Der Bucket braucht deshalb weder CORS noch öffentlichen Zugriff.

## Regeln

- Drei Stimmen pro Gerät und Challenge, höchstens eine pro Foto, keine Stimme für das eigene Foto.
- Das Gerät wird über ein Cookie erkannt. Wer das Cookie löscht, bekommt neue Stimmen. Das ist für eine Feier vertretbar, vor der Preisvergabe sollte das Orga-Team die Spitzenreiter ansehen.
- Höchstens 5 Fotos pro Gerät und Challenge und 600 Fotos insgesamt. Die Werte stehen in `wrangler.toml`.
- Bei "KI trifft Weihnachten" ist eine kurze Story Pflicht.
- Mit dem Upload bestätigen die Gäste, dass alle erkennbaren Personen mit Galerie und Diashow einverstanden sind.

## Lokal ausprobieren

```
npm install
cp .dev.vars.example .dev.vars   # Schlüssel und Admin-Token eintragen
npm run db:local
npm run dev                      # http://localhost:8787
npm test
```

## Veröffentlichen

Alle Befehle im Ordner `christmas/challenge-portal` ausführen.

1. `npx wrangler login` öffnet den Browser. Mit dem Cloudflare-Konto anmelden und "Allow" wählen.
2. `npx wrangler d1 create fotochallenge --jurisdiction eu` legt die Datenbank an, die Daten bleiben in der EU. Bei der Frage, ob Wrangler die Konfiguration ergänzen soll, mit "n" antworten. Die ausgegebene `database_id` in `wrangler.toml` eintragen.
3. `npm run db:remote` legt die Tabellen an.
4. `npm run deploy` veröffentlicht den Dienst. Die Adresse lautet `https://muccenter-fotochallenge.<konto>.workers.dev`. Der Dienst läuft bereits, kann aber erst nach Schritt 5 speichern.
5. Secrets setzen. Die Zugangsdaten werden direkt aus der `.env` übergeben, sie erscheinen weder auf dem Bildschirm noch in der Befehlshistorie.
   ```
   grep '^PHOTOBOOTH_S3_CHALLENGE_ACCESS_KEY=' ../../.env | cut -d= -f2- | npx wrangler secret put S3_ACCESS_KEY
   grep '^PHOTOBOOTH_S3_CHALLENGE_SECRET_KEY=' ../../.env | cut -d= -f2- | npx wrangler secret put S3_SECRET_KEY
   TOKEN=$(openssl rand -hex 24); echo "Admin-Token (jetzt notieren) $TOKEN"; printf %s "$TOKEN" | npx wrangler secret put ADMIN_TOKEN
   ```
6. Adresse im Browser öffnen, ein Testfoto hochladen, abstimmen und danach im Admin-Bereich unter `<adresse>/#/admin` mit dem Token löschen.

Eine Ratenbegrenzung im Cloudflare-Dashboard ist für `workers.dev`-Adressen nicht möglich, sie setzt eine eigene Domain voraus. Ohne Domain begrenzen das Gerät-Cookie und die Obergrenzen aus `wrangler.toml` den Schaden. Ein Skript kann das Cookie beliebig neu erzeugen und sich damit neue Stimmen holen. Das Orga-Team sollte die Spitzenreiter deshalb vor der Preisvergabe ansehen.

## Betrieb

- Admin-Bereich unter `<adresse>/#/admin`. Dort lassen sich Fotos aus- und einblenden oder löschen, Upload und Abstimmung schließen und die Gewinner je Challenge sehen. Bei Gleichstand wird das markiert.
- Vor der Preisvergabe die Abstimmung schließen, damit sich das Ergebnis nicht mehr ändert.
- Nach der Feier die Fotos im Admin-Bereich löschen oder im Bucket eine Lebenszeitregel setzen.

## Druckbare QR-Blätter

Unter `<adresse>/print` liegen sechs A4-Blätter, je eines für die fünf Challenges mit dem Code zum Hochladen und eines mit den Codes für die Übersicht und das Ranking. Die Seite nimmt die eigene Adresse und die Challenges automatisch, es gibt nichts einzutragen. Über "Drucken" lässt sich ein PDF speichern oder direkt drucken. Im Druckdialog "Hintergrundgrafiken" einschalten und die Ränder auf "Keine" stellen. Auch der Admin-Bereich verlinkt die Blätter. Nach jeder Änderung an Adresse oder Challenges die Blätter neu erzeugen.

## Diashow

Die Diashow der Fotobooth liest das Manifest des Portals mit, wenn ihr die Adresse übergeben wird. Mit `cloud.portal_url` in `config\my.config.inc.php` hängt `slideshow/index.php` den Parameter `c` automatisch an, und `php bin/cloud-info.php` gibt die vollständige Adresse für das separate Anzeigegerät aus.

- Alle Fotos der Challenges laufen in der Diashow mit, solange sie nicht im Admin-Bereich ausgeblendet sind.
- Neben jedem Challenge-Foto stehen die Kategorie, die Story und ein QR-Code zur Abstimmung für genau dieses Foto.
- Neben den Fotos der Fotobooth steht ein QR-Code zur Übersicht des Portals, damit Gäste mitmachen.
- Fällt eine der beiden Quellen aus, laufen die Bilder der anderen weiter.

## Einstiegsadressen für QR-Codes

| Ziel | Adresse |
|---|---|
| Übersicht | `<adresse>/` |
| Upload je Challenge | `<adresse>/#/upload/team`, `sweater`, `oneibm`, `food`, `ai` |
| Galerie je Challenge | `<adresse>/#/c/team`, `sweater`, `oneibm`, `food`, `ai` |
| Ranking | `<adresse>/#/ranking` |
| Einzelnes Foto zum Abstimmen | `<adresse>/#/i/<id>`, steht als `voteUrl` im Manifest unter `/api/manifest` |
