# FolioScan — Doc & Book Scanner

A mobile-first **Document & Book Scanner** built as both an **Android APK** (`com.thebrokenenglishguy.folioscan`) and an installable **Progressive Web App (PWA)** connected to **GitHub** and **Firebase**.

## Features

1. **Single Pages Mode (Stack)**
   - Snap page after page sequentially with live rear-camera capture (`getUserMedia` + native Android camera fallback).
   - Instant post-shot review: **Retake**, **Rotate 90°**, **Filters** (`Original`, `Magic Color`, `B&W Scan`, `Grayscale`), **Keep & Next**, or **Keep & Finish**.
   - **In-Camera Captured Photos Cross-Check:** Live last-shot thumbnail badge, **"Last: P.X · Tap to check"** pill, full-screen reviewer (filmstrip + grid view + **Next page** indicator), and in-session **Retake / Delete** without closing the camera.
   - Multi-select Gallery import, quick Move Up/Down, margin trim cropper, and page labels.

2. **Book Mode (Left / Right Spread System)**
   - Real open-book facing spreads: **`[ Left Page | Spine | Right Page ]`**.
   - Optional **Cover on right** so Page 1 sits alone on Spread 1 Right (just like a real printed book).
   - **Arrange any page relative to any other page number**:
     - Place on the **LEFT side** facing Page #X
     - Place on the **RIGHT side** facing Page #X
     - **Swap** exact positions with Page #X
     - Move directly to **Spread #N → Left or Right**
   - One-tap **Swap L ↔ R** on each spread header, **Tap-to-Swap** mode, and intentional **Blank** pages.

3. **Offline PDF Export & Share**
   - Zero-dependency pure JS PDF 1.4 generator (`public/js/pdf-export.js`) — works 100% offline.
   - Export as **Single Pages (1 per sheet)** or **Book Spreads (2-up Landscape Left + Right)** with A4 / US Letter / Fit sizing, quality control, and outer-corner page numbers.
   - In the Android APK, PDFs save straight to **`Downloads/FolioScan/`** and open the native Android **Share** sheet (WhatsApp, Drive, Gmail, Print).

4. **PDF Book Reader (Offline — 1-Page & 2-Page Horizontal Spreads)**
   - Open any PDF from your device or via Android **Open with FolioScan** (`ACTION_VIEW`) using offline vendored PDF.js (`public/vendor/`).
   - Automatically detects **2-page-in-1 horizontal book PDFs** and opens them intact as facing spreads.
   - Toggle directly in the View / Reader section between **Single Page** (with optional **Split 2-up** Left → Right reading) and **Double Page** view, plus **Horizontal** flip or **Vertical** continuous scroll, zoom (`75%–250%`), and page scrubber.

## Configuration

- **GitHub Repository:** `thebrokenenglishguy-dotcom/folio-scan`
- **Firebase Project ID:** `folio-scan-9f6b0`
- **Android Package Name:** `com.thebrokenenglishguy.folioscan`

## Android APK & Firebase Deployment

- **APK Build:** `.github/workflows/build-apk.yml` automatically syncs `public/` into `android/app/src/main/assets/www/` and compiles `app-debug.apk` on every push to `main`. Download the latest ready-to-install APK from **GitHub Releases**.
- **Firebase Hosting:** `.github/workflows/firebase-hosting.yml` deploys `public/` to `folio-scan-9f6b0` on every push to `main` once the GitHub Actions secret `FIREBASE_SERVICE_ACCOUNT` is added.
