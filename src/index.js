import express from 'express'
import { createProxyMiddleware } from 'http-proxy-middleware'
import { readFileSync, writeFileSync } from 'fs'
import { fileURLToPath } from 'url'
import { dirname, join } from 'path'
import { createServer } from 'net'

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)

const configPath = join(__dirname, '../config.js')
const frontendPath = join(__dirname, '../frontend')

let config = {
  port: 3000,
  proxies: []
}

function checkPortAvailable(port) {
  return new Promise((resolve) => {
    const server = createServer()
    server.once('error', () => resolve(false))
    server.once('listening', () => {
      server.close()
      resolve(true)
    })
    server.listen(port)
  })
}

async function findAvailablePort(startPort, maxAttempts = 100) {
  for (let port = startPort; port < startPort + maxAttempts; port++) {
    if (await checkPortAvailable(port)) {
      return port
    }
    console.log(`⚠️  Port ${port} is in use, trying next...`)
  }
  throw new Error('No available port found')
}

try {
  const configModule = await import('../config.js')
  config = configModule.default
} catch (e) {
  console.log('Using default config')
}

const app = express()

const requestLogs = []
const maxLogs = 100

function saveConfig() {
  const content = `export default ${JSON.stringify(config, null, 2)}`
  writeFileSync(configPath, content)
}

app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*')
  res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, PATCH, OPTIONS')
  res.header('Access-Control-Allow-Headers', '*')
  res.header('Access-Control-Allow-Credentials', 'true')
  
  if (req.method === 'OPTIONS') {
    return res.sendStatus(200)
  }
  next()
})

const proxyMiddlewares = new Map()

function setupProxies() {
  proxyMiddlewares.clear()
  
  config.proxies.forEach(proxyConfig => {
    const { context, ...options } = proxyConfig
    
    const middleware = createProxyMiddleware({
      ...options,
      onProxyReq: (proxyReq, req) => {
        const log = {
          id: Date.now() + Math.random(),
          time: new Date().toISOString(),
          method: req.method,
          url: req.url,
          target: options.target,
          status: 'pending'
        }
        req.logId = log.id
        requestLogs.unshift(log)
        if (requestLogs.length > maxLogs) requestLogs.pop()
        console.log(`[Proxy] ${req.method} ${req.url} -> ${options.target}`)
      },
      onProxyRes: (proxyRes, req) => {
        const log = requestLogs.find(l => l.id === req.logId)
        if (log) {
          log.status = proxyRes.statusCode
          log.statusText = proxyRes.statusMessage
        }
        proxyRes.headers['access-control-allow-origin'] = '*'
        proxyRes.headers['access-control-allow-credentials'] = 'true'
      },
      onError: (err, req, res) => {
        const log = requestLogs.find(l => l.id === req.logId)
        if (log) {
          log.status = 500
          log.error = err.message
        }
        console.error(`[Error] ${err.message}`)
        if (!res.headersSent) {
          res.status(502).json({ error: 'Proxy Error', message: err.message })
        }
      }
    })
    
    proxyMiddlewares.set(context, middleware)
  })
}

setupProxies()

const apiRouter = express.Router()
apiRouter.use(express.json())

apiRouter.get('/status', (req, res) => {
  res.json({
    running: true,
    port: config.port,
    proxyCount: config.proxies.length,
    uptime: process.uptime()
  })
})

apiRouter.get('/proxies', (req, res) => {
  res.json(config.proxies)
})

apiRouter.post('/proxies', (req, res) => {
  const { context, target, changeOrigin = true, pathRewrite } = req.body
  
  if (!context || !target) {
    return res.status(400).json({ error: 'context and target are required' })
  }
  
  if (config.proxies.some(p => p.context === context)) {
    return res.status(400).json({ error: 'Proxy rule already exists' })
  }
  
  config.proxies.push({ context, target, changeOrigin, pathRewrite })
  saveConfig()
  setupProxies()
  res.json({ success: true, proxies: config.proxies })
})

apiRouter.put('/proxies/:context', (req, res) => {
  const { context } = req.params
  const { target, changeOrigin, pathRewrite } = req.body
  
  const index = config.proxies.findIndex(p => p.context === decodeURIComponent(context))
  if (index === -1) {
    return res.status(404).json({ error: 'Proxy rule not found' })
  }
  
  config.proxies[index] = {
    ...config.proxies[index],
    target: target || config.proxies[index].target,
    changeOrigin: changeOrigin ?? config.proxies[index].changeOrigin,
    pathRewrite: pathRewrite ?? config.proxies[index].pathRewrite
  }
  
  saveConfig()
  setupProxies()
  res.json({ success: true, proxies: config.proxies })
})

apiRouter.delete('/proxies/:context', (req, res) => {
  const { context } = req.params
  const index = config.proxies.findIndex(p => p.context === decodeURIComponent(context))
  
  if (index === -1) {
    return res.status(404).json({ error: 'Proxy rule not found' })
  }
  
  config.proxies.splice(index, 1)
  saveConfig()
  setupProxies()
  res.json({ success: true, proxies: config.proxies })
})

apiRouter.get('/logs', (req, res) => {
  res.json(requestLogs.slice(0, 50))
})

apiRouter.delete('/logs', (req, res) => {
  requestLogs.length = 0
  res.json({ success: true })
})

app.use('/_api', apiRouter)

app.use(express.static(frontendPath))

app.use((req, res, next) => {
  for (const [context, middleware] of proxyMiddlewares) {
    if (req.url.startsWith(context)) {
      return middleware(req, res, next)
    }
  }
  
  if (req.path === '/' || req.path === '/index.html') {
    return res.sendFile(join(frontendPath, 'index.html'))
  }
  
  res.status(404).json({ error: 'Not found' })
})

async function startServer() {
  const port = await findAvailablePort(config.port)
  config.port = port
  
  app.listen(port, () => {
    console.log(`\n🚀 API Proxy Server is running!`)
    console.log(`📍 Local:   http://localhost:${port}`)
    console.log(`🎛️  Dashboard: http://localhost:${port}/`)
    console.log(`\n📋 Proxy Rules:`)
    config.proxies.forEach(p => {
      console.log(`   ${p.context} -> ${p.target}`)
    })
    console.log(``)
  })
}

startServer().catch(err => {
  console.error('Failed to start server:', err.message)
  process.exit(1)
})
