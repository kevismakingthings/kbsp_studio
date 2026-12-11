import React from 'react';
import { createRoot } from 'react-dom/client';
import initSqlJs from 'sql.js';
import wasmUrl from 'sql.js/dist/sql-wasm.wasm?url';
import { createHost } from './host/index.js';
import { Session } from './core/session.js';
import { App } from './App.jsx';
import { loadContractFonts } from './components/fonts.js';
import '@fontsource-variable/inter';
import './styles.css';

async function boot() {
  const root = createRoot(document.getElementById('root'));
  try {
    const [host, SQL] = await Promise.all([createHost(), initSqlJs({ locateFile: () => wasmUrl })]);
    loadContractFonts().catch((e) => console.warn('fonts', e));
    const session = new Session(host, SQL);
    window.__kbsp = { host, session }; // for automated checks
    root.render(<App host={host} session={session} />);
  } catch (e) {
    console.error(e);
    root.render(<pre className="fatal">KBSP Studio could not start:\n{String(e && e.stack ? e.stack : e)}</pre>);
  }
}
boot();
