import React from 'react';
import PropTypes from 'prop-types';

const { ipcRenderer } = require('electron');
const os = require('os');
const path = require('path');
const fs = require('fs');

// Where crashes get persisted so we can read the stack even after a white-screen.
const LOG_PATH = path.join(os.tmpdir(), 'sttm-voicefollow-errors.log');

// Reading .stack/.message off a revoked Proxy (immer/Realm) throws again, so
// pull error text defensively — that is often the crash itself.
const safeText = (err) => {
  try {
    if (err && err.stack) return err.stack;
  } catch (_) {
    /* revoked proxy */
  }
  try {
    if (err && err.message) return err.message;
  } catch (_) {
    /* revoked proxy */
  }
  try {
    return String(err);
  } catch (_) {
    return '<unstringifiable error (revoked proxy?)>';
  }
};

const persist = (label, err, extra) => {
  const stamp = new Date().toISOString();
  const stack = safeText(err);
  const line = `\n==== ${stamp} [${label}] ====\n${stack}\n${extra || ''}\n`;
  try {
    fs.appendFileSync(LOG_PATH, line);
  } catch (_) {
    /* best-effort */
  }
  // eslint-disable-next-line no-console
  console.error(`[sttm ${label}]`, err, extra || '');
};

// Install once per renderer: catch async/callback errors that never reach React.
let globalsInstalled = false;
const installGlobalHandlers = () => {
  if (globalsInstalled || typeof window === 'undefined') return;
  globalsInstalled = true;
  window.addEventListener('error', (e) => persist('window.onerror', e.error || e.message));
  window.addEventListener('unhandledrejection', (e) =>
    persist('unhandledrejection', e.reason || e),
  );
};

class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
    installGlobalHandlers();
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    persist(this.props.label || 'render', error, info && info.componentStack);
    try {
      ipcRenderer.send('autopilot-crash', `[${this.props.label || 'render'}] ${safeText(error)}`);
    } catch (_) {
      /* best-effort */
    }
  }

  // Nothing in its place: the part that failed goes away and the rest of STTM carries on. The cause is
  // in LOG_PATH.
  render() {
    return this.state.error ? null : this.props.children;
  }
}

ErrorBoundary.propTypes = {
  label: PropTypes.string,
  children: PropTypes.node,
};

export default ErrorBoundary;
