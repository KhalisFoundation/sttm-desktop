// A local stand-in for the sync server and the phone page host, for testing "Phone (scan a code)"
// without reaching the real ones.   node test/phone-mic/relay.js [port]
//   app  : NODE_ENV=development STTM_SYNC_API=http://localhost:<port> STTM_PHONE_MIC_PAGE=http://localhost:<port>/mic/
//   phone: open the address in the QR code in a browser on this computer.
// It does what the app relies on from the sync server: /sync/begin gives a room code, and a 'data'
// message from one member of a room reaches the others.
const path = require('path');
const express = require('express');

const port = Number(process.argv[2]) || 9471;
const app = express();
const server = require('http').createServer(app);
const io = require('socket.io')(server, { cors: { origin: '*' } });

const rooms = new Map();
app.use((req, res, next) => {
  res.set('Access-Control-Allow-Origin', '*');
  next();
});
app.get('/sync/begin/:host', (req, res) => {
  if (!rooms.has(req.params.host)) {
    rooms.set(req.params.host, `T${Math.random().toString(36).slice(2, 8).toUpperCase()}`);
  }
  res.json({ data: { namespaceString: rooms.get(req.params.host) } });
});
app.use('/mic', express.static(path.join(__dirname, '..', '..', 'www', 'phone-mic')));

io.of(/^\/T[A-Z0-9]+$/).on('connection', (socket) => {
  socket.on('data', (msg) => socket.broadcast.emit('data', msg));
});

server.listen(port, '127.0.0.1', () => console.log(`relay on http://localhost:${port}`));
