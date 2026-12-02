import { CSV_BOM, safeFileName } from '../shared/exporters';

/**
 * Save text as a file (works in the browser and the desktop app's save dialog).
 * CSV gets a UTF-8 byte order mark so Excel shows accented names correctly.
 */
export function downloadText(fileName: string, text: string, mime = 'text/plain;charset=utf-8') {
  const body = /^text\/csv/i.test(mime) && !text.startsWith(CSV_BOM) ? CSV_BOM + text : text;
  const blob = new Blob([body], { type: mime });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = safeFileName(fileName, `export${/\.[a-z0-9]+$/i.exec(fileName)?.[0] ?? '.txt'}`);
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}
