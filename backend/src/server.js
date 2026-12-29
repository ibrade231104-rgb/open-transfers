const app = require('./app');
const config = require('./config');

app.listen(config.port, () => {
  console.log(`Transfer backend listening on http://localhost:${config.port}`);
});
