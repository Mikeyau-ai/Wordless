# Wordless

A web app for opening, editing and co-editing .docx files, using ONLYOFFICE Docs as the editor.

## What works
- List, create, upload (button or drag and drop), rename, download and delete documents
- Edit in the browser with ONLYOFFICE's Word-style editor
- Live co-editing: share a document's link and everyone edits together
- Saves back to the .docx automatically

## Sign-in
Everyone signs in with Google. Only accounts in `ALLOWED_DOMAIN` (a Google Workspace domain) or listed in `ALLOWED_EMAILS` get in. Everyone signed in shares one document library.

To get the Google keys: Google Cloud Console > APIs & Services > Credentials > Create OAuth client ID > Web application. Add `https://YOUR-DOMAIN/auth/callback` as an authorized redirect URI. On the consent screen, choose "Internal" so only your Workspace users can use it.

## Run on a server
1. Point a DNS record (e.g. `docs.example.com`) at the server.
2. Copy `.env.example` to `.env` and fill it in.
3. `docker compose up -d --build`

## Run locally for development
```
docker run -d --name onlyoffice -p 8080:80 -e JWT_SECRET=dev-secret -e ALLOW_PRIVATE_IP_ADDRESS=true onlyoffice/documentserver
JWT_SECRET=dev-secret SESSION_SECRET=dev-session GOOGLE_CLIENT_ID=... GOOGLE_CLIENT_SECRET=... ALLOWED_DOMAIN=example.com PUBLIC_URL=http://localhost:3000 DOCSERVER_URL=http://localhost:8080 INTERNAL_URL=http://host.docker.internal:3000 npm start
```

## Not done yet
- Guest links for people outside the allowed domain
- Google Drive open and save
- Desktop app
