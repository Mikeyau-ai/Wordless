# Wordless

Open, edit and co-edit Word (.docx) files in the browser, like Google Docs. Part of sixthdaystudios.com:
people sign in there, and their files stay in their own Google Drive or OneDrive. Wordless keeps no documents.

## How it fits together

- **Sign-in:** "Open the app" on sixthdaystudios.com goes to `/api/launch/wordless` (site repo, `src/launch.js`).
  The site checks the account may open Wordless and sends them here with a one-minute pass signed with
  `LAUNCH_KEY` (the site's `LAUNCH_KEY_WORDLESS`). Wordless accepts each pass once and keeps its own 7-day session.
- **Storage:** each person connects Google Drive (`drive.file` scope: only files they pick or create with
  Wordless) and/or OneDrive (`Files.ReadWrite`). Refresh tokens are stored encrypted with `TOKEN_KEY`.
- **Editing:** ONLYOFFICE Docs. The editor reads the file from the owner's cloud and Wordless saves it back
  there on every save. Anyone signed in with a document's share link co-edits it live.
- **Sleeping editor:** ONLYOFFICE uses ~2-3 GB of RAM, so Wordless starts it when someone opens a
  document (about 3 seconds) and stops it after `EDITOR_IDLE_MINUTES` (default 15) with nothing open.
  When Docker restarts, Wordless warms it up once (the slow ~35-second first start), then lets it sleep.
  `editor-switch` is the only thing with Docker access, and it can only inspect/start/stop that one container.
- **Desktop app** (`desktop/`): an Electron window onto Wordless that opens `.docx` files from the computer
  (double-click, or File > Open). It sends Wordless a copy (`/api/device/open`, kept in `DATA_DIR/device`
  only while open), and writes each save back over the file: every Save in the editor, and once more
  after the window closes. It signs in through the person's own browser (Google won't sign in inside
  apps): `/desktop/link` hands a one-use pass back through a `wordless://` link. Needs the internet.

## Setting it up on a Windows PC (Docker Desktop + Cloudflare Tunnel)

You need Docker Desktop (set to start when you sign in) and about 4 GB of free RAM while editing.

### 1. Cloudflare Tunnel
1. Cloudflare dashboard > Zero Trust > Networks > Tunnels > **Create a tunnel** > Cloudflared. Name it `wordless`.
2. On the install step, copy the long token at the end of the command (after `--token`). That's `TUNNEL_TOKEN`.
3. **Public hostname:** subdomain `docs`, domain `sixthdaystudios.com`, service type `HTTP`, URL `caddy:80`.

### 2. Google Drive (Google Cloud Console)
1. Create a project (e.g. "Wordless"). Note its **project number** (Dashboard): that's `GOOGLE_APP_ID`.
2. APIs & Services > Library: enable **Google Drive API** and **Google Picker API**.
3. OAuth consent screen: External; app name Wordless; add the scope `.../auth/drive.file`. It's a
   non-sensitive scope, so publishing needs only Google's brand check, not a paid security review.
4. Credentials > Create OAuth client ID > Web application:
   - Authorized JavaScript origin: `https://docs.sixthdaystudios.com`
   - Authorized redirect URI: `https://docs.sixthdaystudios.com/connect/google/callback`
   That gives `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`.
5. Credentials > Create API key; restrict it to the Google Picker API and the website
   `https://docs.sixthdaystudios.com/*`. That's `GOOGLE_API_KEY`.

### 3. OneDrive (Microsoft Entra admin center)
1. App registrations > New registration. Name Wordless; account types: **any organizational directory and
   personal Microsoft accounts**; redirect URI (Web): `https://docs.sixthdaystudios.com/connect/microsoft/callback`.
2. Its Application (client) ID is `MS_CLIENT_ID`. Certificates & secrets > New client secret: `MS_CLIENT_SECRET`
   (it expires: note the date).
3. API permissions > Microsoft Graph > Delegated: `Files.ReadWrite`, `User.Read`, `offline_access`.

### 4. Start Wordless (PowerShell)
```powershell
cd "Y:\wordless"
Copy-Item .env.example .env
notepad .env          # fill in everything from steps 1-3 and four random strings
docker compose up -d --build
docker compose logs -f app     # Ctrl+C to stop watching
```

### 5. Turn it on at sixthdaystudios.com (site repo)
```powershell
cd "Y:\SixthDayStudios\site"
python wr.py secret put LAUNCH_KEY_WORDLESS      # paste the same value as LAUNCH_KEY in Wordless's .env
python wr.py d1 migrations apply sds --remote     # adds Wordless to the app list, hidden
python wr.py deploy
```
Wordless starts hidden: admins see it, and you can tick it for other accounts on the dev page.

## Updating
```powershell
cd "Y:\wordless"
git pull
docker compose up -d --build
```

## Desktop app
The installer is built by GitHub Actions ("Desktop app" workflow) whenever `desktop/` changes: open the
run on GitHub and download `Wordless-Setup` from its Artifacts. It isn't code-signed yet, so Windows
SmartScreen asks "Run anyway" the first time. To run it from source: `cd desktop`, `npm install`, `npm start`
(`WORDLESS_URL` points it at another server).

## Development
`DEV_LOCAL_STORAGE=1` adds a pretend "Test folder" cloud in the data folder, so you can try everything
without Google or Microsoft keys.

## Licence
ONLYOFFICE Docs is AGPL-3.0, and so is Wordless. The free ONLYOFFICE edition allows 20 open editors at
once across the whole server.
