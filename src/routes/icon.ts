import { FastifyPluginAsync } from 'fastify'
import { readFile } from 'fs/promises'
import { join } from 'path'
import { existsSync } from 'fs'

const icon: FastifyPluginAsync = async (fastify) => {
  // Topic tiles for the bang directory ('/icon/bang/<topic>.svg'), same visual
  // language as the letter tiles below: white glyph on a rounded colored square.
  const BANG_TOPICS: Record<string, { fill: string; glyph: string }> = {
    network: { fill: '#1a73e8', glyph: '<circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="4" ry="9"/><path d="M3 12h18"/>' },
    text: { fill: '#7c4dff', glyph: '<path d="M5 6h14M12 6v13"/>' },
    hash: { fill: '#00897b', glyph: '<path d="M5 9h14M5 15h14M10 4 8 20M16 4l-2 16"/>' },
    color: { fill: '#e91e63', glyph: '<path d="M12 3s5 6 5 10a5 5 0 0 1-10 0c0-4 5-10 5-10z"/>' },
    dev: { fill: '#455a64', glyph: '<path d="m7 8-4 4 4 4M17 8l4 4-4 4M13 5l-3 14"/>' },
    finance: { fill: '#2e7d32', glyph: '<path d="m3 17 6-6 4 4 8-9M15 6h6v6"/>' },
    math: { fill: '#f57c00', glyph: '<circle cx="5" cy="5.5" r="1.3"/><circle cx="5" cy="18.5" r="1.3"/><path d="M11 5h9M11 19h9M11 12h9M4 12h2"/>' },
    date: { fill: '#5c6bc0', glyph: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>' },
    health: { fill: '#d32f2f', glyph: '<path d="M3 12h4l2-5 4 10 2-5h6"/>' },
    travel: { fill: '#00838f', glyph: '<path d="M12 21s7-6.5 7-12A7 7 0 0 0 5 9c0 5.5 7 12 7 12z"/><circle cx="12" cy="9" r="2.5"/>' },
    random: { fill: '#6d4c41', glyph: '<rect x="4" y="4" width="16" height="16" rx="3"/><path d="M9 9h.01M15 9h.01M9 15h.01M15 15h.01"/>' },
    lookup: { fill: '#039be5', glyph: '<circle cx="11" cy="11" r="6"/><path d="m20 20-4.2-4.2"/>' },
    order: { fill: '#ef6c00', glyph: '<path d="M12 3 4 7v10l8 4 8-4V7z"/><path d="M4 7l8 4 8-4M12 11v10"/>' },
    search: { fill: '#de5833', glyph: '<path d="M4 6h2M4 12h2M4 18h2M9 6h11M9 12h11M9 18h11"/><circle cx="17" cy="17" r="3.5"/><path d="m21 21-2.6-2.6"/>' },
  };
  fastify.get('/icon/bang/:topic.svg', async (request: any, reply) => {
    const topic = BANG_TOPICS[String(request.params.topic || '').toLowerCase()];
    if (!topic) return reply.code(404).send();
    return reply.header('Cache-Control', 'public, max-age=86400').type('image/svg+xml')
      .send(`<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 96 96"><rect width="96" height="96" rx="16" fill="${topic.fill}"/><g transform="translate(12 12) scale(3)" fill="none" stroke="#fff" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${topic.glyph}</g></svg>`);
  });
  fastify.get('/icon/chromium/:name.svg', async (request: any, reply) => {
    const allowed = ['equal', 'history', 'search', 'notes_spark', 'search_spark', 'trending_up', 'subdirectory_arrow_right', 'prompt_suggestion', 'public']
    if (!allowed.includes(request.params.name)) return reply.code(404).send()
    const bundled = join(__dirname, '../chromium/icons')
    const root = existsSync(bundled) ? bundled : join(process.cwd(), 'src/chromium/icons')
    return reply.header('Cache-Control', 'public, max-age=86400').type('image/svg+xml').send(await readFile(join(root, `${request.params.name}.svg`)))
  })
  fastify.get('/icon/:name.svg', async (request: any, reply) => {
    const label = request.params.name.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4) || 'EMU'
    const glyphs: Record<string, string> = {
      MDN: '<path d="m5 19 3-14m1 14 3-10 2 10 3-10m1 10 3-14"/>',
      NPM: '<path d="M3 6h18v12h-9v-3H9v3H3z"/><path d="M6 9v6m6-6v3m6-3v6" stroke="#fff"/>',
      TRK: '<path d="m12 3 9 5v9l-9 5-9-5V8zM3 8l9 5 9-5M12 13v9M7 5l10 6v5"/>',
      FL: '<path d="m21 3-6 18-3-8-9-3zM12 13l9-10"/>',
      RDAP: '<circle cx="10" cy="10" r="7"/><ellipse cx="10" cy="10" rx="3" ry="7"/><path d="M3 10h14m-2 5 6 6"/>',
      SSL: '<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3m-4 5v2"/>',
      MX: '<rect x="2" y="4" width="20" height="16" rx="2"/><path d="m2 5 10 8L22 5m-7 12 2 2 4-4"/>',
      DNS: '<circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="4" ry="9"/><path d="M3 12h18M5 6h14M5 18h14"/>',
    }
    const glyph = glyphs[label]
    const fontSize = label.length > 3 ? 16 : 20
    const drawing = glyph
      ? `<g transform="translate(12 12) scale(3)" fill="none" stroke="#fff" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${glyph}</g>`
      : `<text x="48" y="56" text-anchor="middle" font-family="monospace" font-size="${fontSize}" font-weight="600" fill="#fff">${label}</text>`
    return reply
      .header('Cache-Control', 'public, max-age=86400')
      .type('image/svg+xml')
      .send(`<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 96 96"><rect width="96" height="96" rx="16" fill="${label === 'MDN' ? '#111827' : label === 'NPM' ? '#cb3837' : '#1a73e8'}"/>${drawing}</svg>`)
  })
}

export default icon
