# Tandem

Menu-bar app that keeps a folder in sync between your Macs.

- **LAN peer-to-peer**: devices with the same pairing key find each other over Wi-Fi (Bonjour) and sync directly.
- **Internet, no server**: press *Connect over internet* in the app; devices find each other via a public DHT and hole-punch a direct, encrypted connection.
- **Optional server**: run `server.js` on an always-on machine; devices sync through it from anywhere.
- Two-way sync of adds / edits / deletes, large files streamed, SHA-256 verified.
- **Conflicts** (both sides edited): both versions are kept, one as `name (conflict from <device> <date>).ext`. Edit beats delete.
- **Trash & versions**: anything sync deletes or overwrites is kept 30 days; restore from the app's "Trash & versions" tab.

## Run
    npm install
    npm start            # first launch asks for a folder; Mac #1 creates a key, Mac #2 pastes it
    npm run dist         # optional: builds Tandem.app into dist/

## Server (for syncing outside your LAN)
    node server.js --key <pairing key> --dir ./data --port 8384
Then add `http://<server-host>:8384` under Devices > Add server on each Mac.
NOTE: traffic is plain HTTP authenticated by the key. For the internet, put it behind HTTPS (Caddy / Tailscale / VPN).

## Test
    npm test

## Build installers
    npm run dmg:all   # dist/Tandem-arm64.dmg and dist/Tandem-x64.dmg

See PUBLISHING.md for putting it on GitHub with a download website.
