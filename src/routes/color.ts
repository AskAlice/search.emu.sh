import { FastifyPluginAsync } from 'fastify'
import { deflateSync } from 'zlib'
import { hexToRgbHsl } from '../rich'

const CRC_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()

function pngChunk(type: string, data: Buffer): Buffer {
  const head = Buffer.from(type, 'ascii')
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length, 0)
  const body = Buffer.concat([head, data])
  let crc = 0xffffffff
  for (const byte of body) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8)
  const tail = Buffer.alloc(4)
  tail.writeUInt32BE((crc ^ 0xffffffff) >>> 0, 0)
  return Buffer.concat([len, body, tail])
}

function solidColorPng(r: number, g: number, b: number, size = 32): Buffer {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(size, 0)
  ihdr.writeUInt32BE(size, 4)
  ihdr[8] = 8; ihdr[9] = 2 // 8-bit RGB
  const row = Buffer.alloc(1 + size * 3)
  for (let x = 0; x < size; x++) { row[1 + x * 3] = r; row[2 + x * 3] = g; row[3 + x * 3] = b }
  const raw = Buffer.concat(Array.from({ length: size }, () => row))
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ])
}

const color: FastifyPluginAsync = async (fastify) => {
  fastify.get('/color/:hex.svg', async (request: any, reply) => {
    const hex = request.params.hex.toUpperCase()
    const parsed = hexToRgbHsl(`#${hex}`)
    if (!parsed) return reply.code(400).send({ error: 'Expected a 3 or 6 digit hex color' })
    return reply
      .header('Cache-Control', 'public, max-age=31536000, immutable')
      .type('image/svg+xml')
      .send(`<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 96 96"><rect width="96" height="96" rx="16" fill="#${hex}"/></svg>`)
  })
  fastify.get('/color/:hex.png', async (request: any, reply) => {
    const hex = request.params.hex.toUpperCase()
    const parsed = hexToRgbHsl(`#${hex}`)
    if (!parsed) return reply.code(400).send({ error: 'Expected a 3 or 6 digit hex color' })
    return reply
      .header('Cache-Control', 'public, max-age=31536000, immutable')
      .type('image/png')
      .send(solidColorPng(parsed.rgb[0], parsed.rgb[1], parsed.rgb[2]))
  })
}

export default color
