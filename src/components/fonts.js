import { KB_FONTS } from '../contract/fonts.js';

// The contract preview uses the same embedded JetBrains Mono as the PDF.
export async function loadContractFonts() {
  const toBuf = (b64) => Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0)).buffer;
  const faces = [
    new FontFace('KB Mono', toBuf(KB_FONTS.regular), { weight: '400', style: 'normal' }),
    new FontFace('KB Mono', toBuf(KB_FONTS.bold), { weight: '700', style: 'normal' }),
    new FontFace('KB Mono', toBuf(KB_FONTS.italic), { weight: '400', style: 'italic' }),
  ];
  for (const f of faces) { await f.load(); document.fonts.add(f); }
}
