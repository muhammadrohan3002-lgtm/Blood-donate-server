require('dotenv').config();
const { app, ensureReady } = require('./src/app');

const port = process.env.PORT || 5001;

if (require.main === module && !process.env.VERCEL && !process.env.NOW_REGION) {
  ensureReady()
    .then(() => {
      app.listen(port, () => {
        const serverUrl = (process.env.SERVER_URL || `http://localhost:${port}`).trim().replace(/\/+$/, '');
        console.log(`RedPulse Blood Donation server listening on ${serverUrl}`);
      });
    })
    .catch((err) => {
      console.error('Failed to start RedPulse server:', err);
      process.exit(1);
    });
}

module.exports = app;
