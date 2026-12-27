import tls from 'node:tls';
import { createConnection } from 'mysql2/promise';

// Workers reject two options mysql2 sends. Dropping them is safe:
// the runtime verifies the certificate against the host we connect to.
const tlsConnect = tls.connect;
tls.connect = ({ checkServerIdentity, servername, ...options }, onConnect) => tlsConnect(options, onConnect);

// One connection, kept open for as long as the Durable Object lives.
export class Database {
  constructor(databaseUrl) {
    this.url = new URL(databaseUrl);
    this.connection = null;
  }

  async connect() {
    const { hostname, port, username, password, pathname } = this.url;
    const local = hostname === 'localhost' || hostname === '127.0.0.1';
    this.connection = await createConnection({
      host: hostname,
      port: Number(port || 3306),
      user: decodeURIComponent(username),
      password: decodeURIComponent(password),
      database: pathname.slice(1),
      ssl: local ? undefined : {},
      charset: 'utf8mb4',
      disableEval: true, // Workers do not allow eval
      connectTimeout: 10000,
      rowsAsArray: true,
      // WordPress expects every value as a string, as mysqli returns them.
      typeCast: (field) => field.string('utf8'),
    });
    this.connection.on('error', () => { this.connection = null; });
    // TiDB needs this for SQL_CALC_FOUND_ROWS. Other servers do not know it.
    await this.connection.query('SET SESSION tidb_enable_noop_functions = 1').catch(() => {});
  }

  // Called once per request, so a connection the server dropped gets replaced.
  async ready() {
    if (this.connection) {
      await this.connection.ping().catch(() => { this.connection = null; });
    }
    if (!this.connection) await this.connect();
  }

  async query(sql) {
    try {
      if (!this.connection) await this.connect();
      const [result, fields] = await this.connection.query(sql);
      if (Array.isArray(result)) return { rows: result, fields: fields.map((f) => f.name) };
      return { affected: result.affectedRows, insertId: result.insertId };
    } catch (e) {
      if (e.fatal) this.connection = null;
      return { errno: e.errno || 2006, error: e.message };
    }
  }
}
