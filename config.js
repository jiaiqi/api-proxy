export default {
  port: 3000,
  proxies: [
    {
      context: '/api',
      target: 'http://61.185.210.204:8101',
      changeOrigin: true,
      pathRewrite: {
        '^/api': ''
      }
    }
  ]
}
