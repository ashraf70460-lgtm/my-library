# My Library — مكتبتي

A bilingual (Arabic / English) personal digital library and e-book reader: import EPUB, PDF, TXT, FB2, HTML and Markdown books, organise them by author, country and genre, read with a distraction-free reader, and keep highlights, notes, a reading journal and daily reading statistics.

Built with React, TypeScript, Tailwind CSS, PDF.js and IndexedDB.

## Develop
```bash
npm install
npm run dev
```

## Deploy
The repository is ready for Vercel: `vercel.json` sets the Vite build (`npm run build`, output `dist`). Every push to `main` deploys automatically once the repo is linked to a Vercel project.

## Where data lives
Books and reading data are stored in the browser (IndexedDB) on each device. Use **Settings → Backup & export** regularly. On your own domain the app can also reach Telegram (with your own bot token), direct book links and Open Library.
Books can also be imported as Word (DOCX) files.

## Cloud shelf and assistant (Vercel)
- **Cloud shelf:** `/api/cloud` keeps your library list and chosen book files in a private Vercel Blob store, shared by every device that enters the library passcode.
- **Assistant:** `/api/ai` sends questions to Claude with your own Anthropic key and streams the answer back.
- **Protection:** both need the library passcode. After 8 wrong tries from one connection within 15 minutes, that connection must wait 30 minutes; after 60 wrong tries in a day from anywhere, everyone waits 30 minutes.
- **Spending limit:** the assistant stops for the rest of the day (Riyadh time) once that day's estimated cost reaches `AI_DAILY_LIMIT_USD` (3 US dollars if not set).

Environment variables on Vercel: `LIBRARY_PASSCODE`, `ANTHROPIC_API_KEY`, `BLOB_READ_WRITE_TOKEN`, and optionally `AI_MODEL`, `AI_MODEL_FAST` and `AI_DAILY_LIMIT_USD`.
