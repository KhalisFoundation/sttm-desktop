// Loads the app's real store files as one of its windows does, with the folder its settings are
// kept in. Only Electron and the desktop scripts (database, downloads) are stand-ins.
/* eslint-disable no-underscore-dangle, global-require, import/no-dynamic-require */
const fs = require('fs');
const Module = require('module');
const path = require('path');
const babel = require('@babel/core');

const APP = path.resolve(__dirname, '../../www/main') + path.sep;
const compile = (module, file) =>
  module._compile(
    file.startsWith(APP) ? babel.transformFileSync(file).code : fs.readFileSync(file, 'utf8'),
    file,
  );

function openWindow(userData) {
  const sent = [];
  const handlers = {};
  const ipc = {
    on: (channel, fn) => {
      handlers[channel] = fn;
    },
    send: (channel, data) => sent.push({ channel, data }),
  };
  const standIns = {
    electron: { ipcRenderer: ipc },
    '@electron/remote': { app: { getPath: () => userData }, getGlobal: () => null },
  };
  Object.assign(global, {
    window: { location: { search: '' } },
    document: undefined,
    getUserSettings: {},
    controller: {},
  });

  const open = (file) => {
    Object.keys(require.cache)
      .filter((f) => f.startsWith(APP))
      .forEach((f) => delete require.cache[f]);
    const load = Module._load;
    const extensions = { ...Module._extensions };
    Module._load = (request, ...rest) => {
      if (request in standIns) return standIns[request];
      if (request.endsWith('/desktop_scripts')) return { ipc };
      return load(request, ...rest);
    };
    Module._extensions['.js'] = compile;
    Module._extensions['.jsx'] = compile;
    try {
      return require(APP + file).default;
    } finally {
      Module._load = load;
      delete Module._extensions['.jsx'];
      Object.assign(Module._extensions, extensions);
    }
  };
  return {
    // the messages this window sent to the main process, and one coming from it
    sent,
    receive: (channel, message) => handlers[channel]({}, JSON.stringify(message)),
    // the store of the main window, and of a window that shows the slide
    controller: () => open('common/store/GlobalState.js'),
    slide: () => open('viewer/store/ViewerState.js'),
  };
}

module.exports = { openWindow };
