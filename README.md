# FolioScan — Doc & Book Scanner

A mobile-first **Document & Book Scanner** built as an installable Android Progressive Web App (PWA) ready for **GitHub** and **Firebase Hosting**.

## Features

1. **Single Pages Mode (Stack)**
   - Snap page after page sequentially with live rear-camera capture (`getUserMedia` + native phone camera fallback).
   - Instant post-shot review: **Retake**, **Rotate 90°**, **Filters** (`Original`, `Magic Color`, `B&W Scan`, `Grayscale`), **Keep & Next**, or **Keep & Finish**.
   - Multi-select Gallery import, quick Move Up/Down, margin trim cropper, and page labels.

2. **Book Mode (Left / Right Spread System)**
   - Real open-book facing spreads: **`[ Left Page | Spine | Right Page ]`**.
   - Optional **Cover on right** so Page 1 sits alone on Spread 1 Right (just like a real book).
   - **Arrange any page relative to any other page number**:
     - Place on the **LEFT side** facing Page #X
     - Place on the **RIGHT side** facing Page #X
     - **Swap** exact positions with Page #X
     - Move directly to **Spread #N → Left or Right**
   - One-tap **Swap L ↔ R** on any spread's header.
   - **Tap-to-swap** mode across pages and empty slots.
   - Insert intentional **Blank** pages so chapters start on the right side.

3. **Offline PDF Export & Share**
   - Zero-dependency pure JavaScript PDF 1.4 generator (`public/js/pdf-export.js`) — works 100% offline.
   - Export as **Single Pages (1 per sheet)** or **Book Spreads (2-up Landscape Left + Right)**.
   - Supports **A4**, **US Letter**, **Fit to Image**, quality control, outer-corner page numbers, and Android Web Share (`Share PDF`).

4. **Installable on Android**
   - Open your Firebase Hosting URL in Chrome on Android and tap **Install** / **Add to Home screen** to run it like a native app.
   - All scans stay stored privately offline on your device via **IndexedDB**.

## Project Structure

```
folio-scan/
├── firebase.json                       # Firebase Hosting config
├── .firebaserc.example                 # Copy to .firebaserc with your project ID
├── .github/workflows/firebase-hosting.yml  # Auto-deploy on push to main
└── public/
    ├── index.html
    ├── styles.css
    ├── manifest.json
    ├── sw.js
    ├── assets/                         # App icons + sample book pages
    └── js/
        ├── book-model.js               # Spread & Left/Right placement logic
        ├── storage.js                  # IndexedDB persistence
        ├── image-processor.js          # Filters, rotate, margin trim
        ├── pdf-export.js               # Pure JS offline PDF generator
        └── app.js                      # UI controller
```

## Deploy to GitHub + Firebase Hosting

1. Copy `.firebaserc.example` to `.firebaserc` and replace `YOUR_FIREBASE_PROJECT_ID` with your Firebase project ID.
2. Push this folder to your GitHub repository.
3. For automatic deploys on every push to `main`:
   - In GitHub **Settings → Secrets and variables → Actions**:
     - Add Secret `FIREBASE_SERVICE_ACCOUNT` (Firebase service account JSON key).
     - Add Variable `FIREBASE_PROJECT_ID` (your Firebase project ID).
4. Or deploy directly from CLI:
   ```bash
   npx -y firebase-tools@latest deploy --only hosting --project YOUR_FIREBASE_PROJECT_ID --non-interactive
   ```

## Local Preview

```bash
python3 -m http.server 8080 --directory public
```

Open `http://localhost:8080`.
