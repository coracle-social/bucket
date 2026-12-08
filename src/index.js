const http = require('http')
const {matchFilters, validateEvent} = require('nostr-tools')
const {setNostrWasm, verifyEvent} = require('nostr-tools/wasm')
const {initNostrWasm} = require('nostr-wasm')
const {WebSocketServer} = require('ws')

// The WASM verifier reads only as many bytes as the id and sig provide, so check they're complete first
const isValid = event =>
  validateEvent(event) && /^[0-9a-f]{64}$/.test(event.id) && /^[0-9a-f]{128}$/.test(event.sig) && verifyEvent(event)

const server = http.createServer((req, res) => {
  if (req.url === '/' && req.headers.accept === 'application/nostr+json') {
    res.writeHead(200, {
      'Content-Type': 'application/nostr+json',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': '*',
      'Access-Control-Allow-Methods': '*'
    });

    res.end(JSON.stringify({
      name: process.env.RELAY_NAME,
      icon: process.env.RELAY_ICON,
      pubkey: process.env.RELAY_PUBKEY,
      description: process.env.RELAY_DESCRIPTION,
      software: "https://github.com/coracle-social/bucket",
      supported_nips: [1, 11],
    }))
  } else {
    res.writeHead(404)
    res.end('Not Found')
  }
})

const MAX_SUBS = 10
const MAX_CONNECTIONS_PER_IP = 10
const MAX_MESSAGES_PER_MINUTE = 120
const MAX_BUFFERED_BYTES = 1_000_000

// NIP-44 allows 64KB of plaintext, which NIP-46 requests carry as ~88KB of base64
const MAX_PAYLOAD_BYTES = 128 * 1024

const gsubs = new Map()
const events = new Map()
const connectionCounts = new Map()
const messageCounts = new Map()

setInterval(() => events.clear(), 30_000)
setInterval(() => messageCounts.clear(), 60_000)

// Caddy replaces X-Forwarded-For with the address of the client it proxies for
const getIp = req => req.headers['x-forwarded-for']?.split(',').at(-1).trim() ?? req.socket.remoteAddress

const wss = new WebSocketServer({
  server,
  maxPayload: MAX_PAYLOAD_BYTES,
  verifyClient: ({req}, accept) => {
    const isOverLimit = (connectionCounts.get(getIp(req)) ?? 0) >= MAX_CONNECTIONS_PER_IP

    accept(!isOverLimit, 429, 'Too Many Requests')
  },
})

wss.on('connection', (socket, req) => {
  const ip = getIp(req)
  const conid = Math.random().toString().slice(2)
  const lsubs = new Map()

  connectionCounts.set(ip, (connectionCounts.get(ip) ?? 0) + 1)

  // Drop messages for clients that aren't keeping up rather than buffering them
  const send = msg => {
    if (socket.bufferedAmount < MAX_BUFFERED_BYTES) {
      socket.send(JSON.stringify(msg))
    }
  }

  const makecb = (lsubid, filters) => event => {
    if (matchFilters(filters, event)) {
      send(['EVENT', lsubid, event])
    }
  }

  // Counted per IP, since a client could reset a per-connection count by reconnecting
  socket.on('message', msg => {
    const messageCount = (messageCounts.get(ip) ?? 0) + 1

    messageCounts.set(ip, messageCount)

    if (messageCount > MAX_MESSAGES_PER_MINUTE) {
      return socket.close(1008, 'rate-limited')
    }

    try {
      const message = JSON.parse(msg)

      if (message[0] === 'EVENT') {
        const event = message[1]

        if (!isValid(event)) {
          return send(['OK', event?.id, false, 'invalid: bad signature'])
        }

        events.set(event.id, event)

        for (const cb of gsubs.values()) {
          cb(event)
        }

        send(['OK', event.id, true, ""])
      }

      if (message[0] === 'REQ') {
        const lsubid = message[1]
        const gsubid = `${conid}:${lsubid}`
        const filters = message.slice(2)

        if (!lsubs.has(lsubid) && lsubs.size >= MAX_SUBS) {
          return send(['CLOSED', lsubid, 'rate-limited: too many subscriptions'])
        }

        lsubs.set(lsubid, gsubid)
        gsubs.set(gsubid, makecb(lsubid, filters))

        for (const event of events.values()) {
          if (matchFilters(filters, event)) {
            send(['EVENT', lsubid, event])
          }
        }

        send(['EOSE', lsubid])
      }

      if (message[0] === 'CLOSE') {
        const lsubid = message[1]
        const gsubid = `${conid}:${lsubid}`

        lsubs.delete(lsubid)
        gsubs.delete(gsubid)
      }
    } catch (e) {
      console.error(e)
    }
  })

  // ws closes the socket itself after errors like oversized payloads; without
  // a listener the error is unhandled and takes down the whole process
  socket.on('error', e => {
    console.error(e.message)
  })

  socket.on('close', () => {
    const connectionCount = connectionCounts.get(ip) - 1

    if (connectionCount > 0) {
      connectionCounts.set(ip, connectionCount)
    } else {
      connectionCounts.delete(ip)
    }

    for (const gsubid of lsubs.values()) {
      gsubs.delete(gsubid)
    }

    lsubs.clear()
  })
})

initNostrWasm().then(nostrWasm => {
  setNostrWasm(nostrWasm)

  server.listen(process.env.PORT, () => {
    console.log('Running on port', process.env.PORT)
  })
})

// Node ignores these signals when running as PID 1, as it does in a container
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => process.exit())
}
