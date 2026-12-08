# Wordless

A web app for opening, editing and co-editing .docx files, using ONLYOFFICE Docs as the editor.

## What works
- List, create, upload (button or drag and drop), rename, download and delete documents
- Edit in the browser with ONLYOFFICE's Word-style editor
- Live co-editing: share a document's link and everyone edits together
- Saves back to the .docx automatically

## Run on a server
1. Point a DNS record (e.g. `docs.example.com`) at the server.
2. Copy `.env.example` to `.env` and fill in `DOMAIN` and a long random `JWT_SECRET`.
3. `docker compose up -d --build`

## Run locally for development
```
docker run -d --name onlyoffice -p 8080:80 -e JWT_SECRET=dev-secret -e ALLOW_PRIVATE_IP_ADDRESS=true onlyoffice/documentserver
JWT_SECRET=dev-secret DOCSERVER_URL=http://localhost:8080 INTERNAL_URL=http://host.docker.internal:3000 npm start
```

## Not done yet
- Sign-in (right now anyone with the address can see the document list)
- Google Drive open and save
- Desktop app
