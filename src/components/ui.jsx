import React, { useEffect, useRef, useState, createContext, useContext, useCallback } from 'react';

export const cx = (...a) => a.filter(Boolean).join(' ');

export function Button({ kind, small, className, ...p }) {
  return <button type="button" className={cx('btn', kind && `btn-${kind}`, small && 'btn-small', className)} {...p} />;
}

export function Field({ label, hint, children, wide, className }) {
  return (
    <label className={cx('field', wide && 'field-wide', className)}>
      {label && <span className="field-label">{label}</span>}
      {children}
      {hint && <span className="hint">{hint}</span>}
    </label>
  );
}

// Text input that keeps its own state while typing and commits on blur / Enter.
export function Input({ value, onCommit, onChange, multiline, rows = 2, type = 'text', commitOnChange, ...p }) {
  const [v, setV] = useState(value ?? '');
  const focused = useRef(false);
  useEffect(() => { if (!focused.current) setV(value ?? ''); }, [value]);
  const commit = () => { if ((value ?? '') !== v && onCommit) onCommit(v); };
  const common = {
    value: v,
    onFocus: () => { focused.current = true; },
    onBlur: () => { focused.current = false; commit(); },
    onChange: (e) => {
      setV(e.target.value);
      if (onChange) onChange(e.target.value);
      if (commitOnChange && onCommit) onCommit(e.target.value);
    },
    ...p,
  };
  if (multiline) return <AutoGrow rows={rows} {...common} />;
  return <input type={type} {...common} onKeyDown={(e) => { if (e.key === 'Enter' && type !== 'textarea') { e.currentTarget.blur(); } if (p.onKeyDown) p.onKeyDown(e); }} />;
}

export function AutoGrow(props) {
  const ref = useRef(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = el.scrollHeight + 2 + 'px';
  });
  return <textarea ref={ref} {...props} />;
}

export function Select({ value, onChange, options, placeholder, ...p }) {
  return (
    <select value={value ?? ''} onChange={(e) => onChange(e.target.value || null)} {...p}>
      {placeholder !== undefined && <option value="">{placeholder}</option>}
      {options.map((o) => (Array.isArray(o) ? <option key={o[0]} value={o[0]}>{o[1]}</option> : <option key={o.id ?? o} value={o.id ?? o}>{o.label ?? o.name ?? o}</option>))}
    </select>
  );
}

export function Check({ checked, onChange, children }) {
  return <label className="check"><input type="checkbox" checked={!!checked} onChange={(e) => onChange(e.target.checked)} /> {children}</label>;
}

export function Card({ title, actions, children, className, ...p }) {
  return (
    <section className={cx('card', className)} {...p}>
      {(title || actions) && <header className="card-head"><h3>{title}</h3><div className="card-actions">{actions}</div></header>}
      {children}
    </section>
  );
}

export function Pill({ tone, children, title }) {
  return <span className={cx('pill', tone && `pill-${tone}`)} title={title}>{children}</span>;
}

export function Empty({ children }) {
  return <div className="empty">{children}</div>;
}

export function Tabs({ tabs, value, onChange }) {
  return (
    <div className="tabs" role="tablist">
      {tabs.map(([id, label]) => <button key={id} type="button" role="tab" aria-selected={value === id} className={cx('tab', value === id && 'active')} onClick={() => onChange(id)}>{label}</button>)}
    </div>
  );
}

export function Modal({ title, onClose, children, footer, wide }) {
  useEffect(() => {
    const k = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  return (
    <div className="modal-back" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={cx('modal', wide && 'modal-wide')} role="dialog" aria-label={title}>
        <header className="modal-head"><h2>{title}</h2><button className="icon" aria-label="Close" onClick={onClose}>✕</button></header>
        <div className="modal-body">{children}</div>
        {footer && <footer className="modal-foot">{footer}</footer>}
      </div>
    </div>
  );
}

// ---------- toasts + confirm/prompt dialogs (native ones aren't reliable in every webview) ----------
const UiCtx = createContext(null);
export const useUi = () => useContext(UiCtx);

export function UiProvider({ children }) {
  const [toasts, setToasts] = useState([]);
  const [dialog, setDialog] = useState(null);
  const toast = useCallback((msg, { error = false, ms = 3500 } = {}) => {
    const id = Math.random();
    setToasts((t) => [...t.slice(-2), { id, msg, error }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), error ? ms * 2 : ms);
  }, []);
  const ask = useCallback((message, { title = 'Are you sure?', ok = 'OK', cancel = 'Cancel', danger = false, input, inputType = 'text', placeholder, choices } = {}) =>
    new Promise((resolve) => setDialog({ message, title, ok, cancel, danger, input, inputType, placeholder, choices, resolve })), []);
  const run = useCallback(async (fn, okMsg) => {
    try { const r = await fn(); const m = typeof okMsg === 'function' ? okMsg(r) : okMsg; if (m) toast(m); return r; }
    catch (e) { console.error(e); toast(e.message || String(e), { error: true }); return undefined; }
  }, [toast]);
  return (
    <UiCtx.Provider value={{ toast, ask, run }}>
      {children}
      <div className="toasts" aria-live="polite">{toasts.map((t) => <div key={t.id} className={cx('toast', t.error && 'toast-error')}>{t.msg}</div>)}</div>
      {dialog && <AskDialog d={dialog} done={(v) => { setDialog(null); dialog.resolve(v); }} />}
    </UiCtx.Provider>
  );
}

function AskDialog({ d, done }) {
  const [v, setV] = useState(d.input ?? '');
  const ref = useRef(null);
  useEffect(() => { if (ref.current) ref.current.focus(); }, []);
  const okVal = d.input !== undefined ? v : true;
  return (
    <Modal title={d.title} onClose={() => done(d.input !== undefined ? null : false)}
      footer={d.choices ? (
        <>{d.choices.map(([val, label, kind]) => <Button key={label} kind={kind} onClick={() => done(val)}>{label}</Button>)}</>
      ) : (
        <>
          <Button onClick={() => done(d.input !== undefined ? null : false)}>{d.cancel}</Button>
          <Button kind={d.danger ? 'danger' : 'primary'} onClick={() => done(okVal)} ref={d.input === undefined ? ref : undefined}>{d.ok}</Button>
        </>
      )}>
      {d.message && <p className="dialog-msg">{d.message}</p>}
      {d.input !== undefined && (
        <input ref={ref} type={d.inputType} value={v} placeholder={d.placeholder} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') done(v); }} />
      )}
    </Modal>
  );
}

export function Money({ value, cents }) {
  if (value == null || value === '') return <span className="muted">-</span>;
  const n = Number(value);
  const whole = Math.round(n * 100) % 100 === 0;
  const d = cents ? 2 : whole ? 0 : 2;
  return <span className="money">{(n < 0 ? '-$' : '$') + Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d })}</span>;
}

// Copy text and say so.
export function useCopy() {
  const { toast } = useUi();
  return async (text, msg = 'Copied') => {
    try { await navigator.clipboard.writeText(text); toast(msg); }
    catch {
      const ta = document.createElement('textarea');
      ta.value = text; document.body.append(ta); ta.select();
      try { document.execCommand('copy'); toast(msg); } catch { toast('Could not copy', { error: true }); }
      ta.remove();
    }
  };
}
