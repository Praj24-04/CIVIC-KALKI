/**
 * CIVIC-KALKI — where uploaded files go, and what is accepted.
 * Used by the file routes (routes/file.js) and by workflow steps that take
 * photos (POST /entities/:id/transition), so both keep the same folder,
 * size limit and allowed types.
 */

const multer = require('multer');
const path = require('path');
const fs = require('fs');

// ── Ensure uploads directory exists ──────────────────────────────────────────
const UPLOAD_DIR = path.join(__dirname, '..', 'uploads');
if (!fs.existsSync(UPLOAD_DIR)) {
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
}

// ── Multer configuration ─────────────────────────────────────────────────────
const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, UPLOAD_DIR),
  filename: (_req, file, cb) => {
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1e6);
    const ext = path.extname(file.originalname);
    const safeName = file.originalname
      .replace(ext, '')
      .replace(/[^a-zA-Z0-9_-]/g, '_')
      .substring(0, 60);
    cb(null, `${safeName}-${uniqueSuffix}${ext}`);
  },
});

const ALLOWED_MIME_TYPES = [
  'image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/svg+xml',
  'application/pdf',
  'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'text/plain', 'text/csv',
  'application/zip', 'application/x-zip-compressed',
];

const upload = multer({
  storage,
  limits: { fileSize: 10 * 1024 * 1024 }, // 10 MB max
  fileFilter: (_req, file, cb) => {
    if (ALLOWED_MIME_TYPES.includes(file.mimetype)) {
      cb(null, true);
    } else {
      const err = new Error(`File type "${file.mimetype}" is not allowed. Accepted: images, PDF, Word, Excel, CSV, text, ZIP.`);
      err.statusCode = 400;
      cb(err);
    }
  },
});

// Remove files multer already wrote when the request is then refused.
function discardUploadedFiles(files) {
  for (const file of files || []) {
    if (file && file.path) fs.unlink(file.path, () => {});
  }
}

module.exports = { UPLOAD_DIR, ALLOWED_MIME_TYPES, upload, discardUploadedFiles };
