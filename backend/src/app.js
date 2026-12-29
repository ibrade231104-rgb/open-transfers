const express = require('express');
const cors = require('cors');
const authRoutes = require('./routes/auth');
const transferRoutes = require('./routes/transfers');
const { sendSuccess, sendError, errorHandler } = require('./errors');

const app = express();

app.use(
  cors({
    exposedHeaders: ['Idempotent-Replayed'],
  })
);
app.use(express.json());

app.get('/health', (_req, res) => {
  return sendSuccess(res, { status: 'ok' });
});

app.use('/auth', authRoutes);
app.use('/transfers', transferRoutes);

app.use((_req, res) => {
  return sendError(res, 404, 'NOT_FOUND', 'Endpoint not found.');
});

app.use(errorHandler);

module.exports = app;
