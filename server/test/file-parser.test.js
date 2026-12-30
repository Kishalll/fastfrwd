import './temp-data.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { join } from 'node:path';
import { parseFile } from '../services/fileParser.js';

// Two pages without any text, like a scan
function writeScan(path) {
  const page = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>';
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>', page, page];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((body, i) => {
    const at = pdf.length;
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return `${String(at).padStart(10, '0')} 00000 n \n`;
  });
  const start = pdf.length;
  pdf += `xref\n0 5\n0000000000 65535 f \n${offsets.join('')}trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n${start}\n%%EOF`;
  fs.writeFileSync(path, pdf);
}

test('a scanned PDF gives advice in plain text', async () => {
  const path = join(process.env.FASTFRWD_DATA_DIR, 'scan.pdf');
  writeScan(path);
  await assert.rejects(parseFile(path, 'scan.pdf'), (err) => {
    assert.match(err.message, /scan/i);
    assert.match(err.message, /ilovepdf\.com\/ocr-pdf/);
    assert.doesNotMatch(err.message, /[<>]/);
    return true;
  });
});
